import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import pg from "pg";
import { buildApp } from "../src/app.ts";
import { putVersion, transaction } from "../src/db.ts";
import { fixture } from "../src/fixtures.ts";
import { enqueue, workOnce } from "../src/jobs.ts";
import { mockKeeper } from "../src/keeper.ts";
import { versionRef } from "../src/model.ts";
import type { EvidenceDraft, FeedbackDraft, Focus, Ref, RelatedSuggestion, StudyRecord } from "../src/model.ts";
import { migrate, seed } from "../src/setup.ts";
import { mockTeacher } from "../src/teacher-provider.ts";
import type { TeacherProvider } from "../src/teacher-provider.ts";
import { mockResume, mockTextbook } from "../src/workflows.ts";
import { mockGoal } from "../src/goal-provider.ts";

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error("Set TEST_DATABASE_URL to a PostgreSQL test database");
const sample = fixture.feedback_case;

interface ReviewedJob {
  status: string;
  result?: {
    record_ref: Ref;
    feedback_refs: Ref[];
    evidence_ids: string[];
    resolved_feedback_refs: Ref[];
    retracted_related_ids: string[];
    suggestion_ids: string[];
  };
  error?: { code: string; message: string };
}

interface NodeHistory {
  records: StudyRecord[];
  feedback_resolutions: { feedback_ref: Ref; corrected_record_ref: Ref; status: string }[];
  evidence: (EvidenceDraft & { id: string })[];
}

test("versioned feedback and exercise evidence over HTTP and PostgreSQL", { timeout: 45_000 }, async (t) => {
  const admin = new pg.Pool({ connectionString });
  const schema = "feedback_test_" + randomUUID().replaceAll("-", "");
  const pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema });
  const learner = "feedback_learner";
  await admin.query("CREATE SCHEMA " + schema);
  const app = buildApp(pool, learner);
  t.after(async () => {
    await app.close();
    await pool.end();
    await admin.query("DROP SCHEMA " + schema + " CASCADE");
    await admin.end();
  });
  await migrate(pool);
  await seed(pool, learner);
  const base = (await app.listen({ host: "127.0.0.1", port: 0 })) + "/api/v1";

  async function api<T = unknown>(method: string, path: string, status: number, body?: object): Promise<T> {
    const response = await fetch(base + path, {
      method,
      headers: method === "GET" ? undefined : {
        "idempotency-key": randomUUID(), ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const payload = await response.json();
    assert.equal(response.status, status, JSON.stringify(payload));
    return (payload.data ?? payload.error) as T;
  }
  let focus = fixture.textbook_flow.initial_focus;
  async function enter(node: string) {
    focus = (await api<{ focus: Focus }>("POST", "/focus/start", 200, {
      node_id: node, expected_focus_revision: focus.revision,
    })).focus;
  }
  const input = (record: Pick<StudyRecord, "kind" | "body_md" | "refs">, action: string) => ({
    kind: record.kind, body_md: record.body_md, refs: record.refs, action, expected_focus_revision: focus.revision,
  });
  const postRecord = (record: Pick<StudyRecord, "kind" | "body_md" | "refs">, action: string) =>
    api<{ record_ref: Ref; job_id?: string }>("POST", "/nodes/" + focus.node_id + "/records", 201, input(record, action));
  const updateRecord = (ref: Ref, record: Pick<StudyRecord, "kind" | "body_md" | "refs">, action: string) =>
    api<{ record_ref: Ref; job_id?: string }>("PATCH", "/records/" + ref.id, 200, {
      ...input(record, action), base_revision: ref.revision,
    });
  const question = (ref: Ref) => api<{ job_id: string }>("POST", "/teacher/messages", 202, {
    intent: "check", message_md: "请重新核查所引用的保存版本。", expected_focus_revision: focus.revision, refs: [ref],
  });
  const work = (provider: TeacherProvider = mockTeacher, options?: Parameters<typeof workOnce>[5]) =>
    workOnce(pool, mockResume, mockTextbook, mockGoal, provider, options);
  const job = (id: string) => api<ReviewedJob>("GET", "/jobs/" + id, 200);
  const history = (node: string) => api<NodeHistory>("GET", "/nodes/" + node + "/records", 200);
  const read = <T = StudyRecord>(ref: Ref) =>
    api<T>("GET", `/refs?kind=${ref.kind}&id=${ref.id}&revision=${ref.revision}`, 200);

  let hint: Ref;
  await t.test("A6 keeps drafts, original feedback, corrections and independent evidence separate", async () => {
    await enter("node_b");
    const first = await postRecord({ ...sample.submitted, body_md: "草稿一" }, "save_draft");
    const second = await updateRecord(first.record_ref, { ...sample.submitted, body_md: "草稿二" }, "save_draft");
    assert.equal(first.job_id, undefined);
    assert.equal(second.job_id, undefined);
    assert.equal(await work(), false);

    const submitted = await updateRecord(second.record_ref, sample.submitted, "finish_expression");
    assert.equal(submitted.record_ref.revision, 3);
    const duplicate = await Promise.all([
      updateRecord(submitted.record_ref, sample.submitted, "finish_expression"),
      updateRecord(submitted.record_ref, sample.submitted, "finish_expression"),
    ]);
    assert.deepEqual(duplicate, [submitted, submitted]);
    const revised = { ...sample.revised_after_hint, refs: [submitted.record_ref] };
    const next = await updateRecord(submitted.record_ref, revised, "save_draft");
    assert.equal(next.job_id, undefined);

    await work();
    const checked = (await job(submitted.job_id!)).result!;
    assert.equal(checked.feedback_refs.length, 2);
    assert.deepEqual(checked.evidence_ids, []);
    const originals = await Promise.all(checked.feedback_refs.map((ref) => read<StudyRecord & FeedbackDraft>(ref)));
    assert.deepEqual(originals.map(({ category }) => category), ["error", "misunderstanding"]);
    assert.ok(originals.every(({ target_record_ref }) => target_record_ref.revision === 3));
    assert.equal((await read(submitted.record_ref)).body_md, sample.submitted.body_md);
    assert.equal(await work(mockTeacher, { lane: "learning" }), false);
    // Medium/high corrections trigger two quiet Keeper follow-ups; drain them before the next scenario.
    assert.equal(await work(mockTeacher, { lane: "keeper" }), true);
    assert.equal(await work(mockTeacher, { lane: "keeper" }), true);
    assert.equal(await work(mockTeacher, { lane: "keeper" }), false);
    hint = checked.feedback_refs[0];

    await enter("node_a");
    const explicit = await question(submitted.record_ref);
    await work();
    const rechecked = (await job(explicit.job_id)).result!;
    assert.equal(rechecked.feedback_refs.length, 2);
    assert.notEqual(rechecked.feedback_refs[0].id, hint.id);
    assert.equal((await read(rechecked.record_ref)).node_id, "node_a");
    assert.equal((await read(rechecked.feedback_refs[0])).node_id, "node_b");

    await enter("node_b");
    const correction = await updateRecord(next.record_ref, revised, "finish_expression");
    await work();
    const corrected = (await job(correction.job_id!)).result!;
    assert.deepEqual(new Set(corrected.resolved_feedback_refs.map(({ id }) => id)),
      new Set([...checked.feedback_refs, ...rechecked.feedback_refs].map(({ id }) => id)));
    assert.deepEqual(corrected.evidence_ids, []);
    const revisedHistory = await history("node_b");
    assert.equal(revisedHistory.feedback_resolutions.length, 4);
    assert.ok(revisedHistory.feedback_resolutions.every(({ corrected_record_ref }) =>
      corrected_record_ref.id === correction.record_ref.id && corrected_record_ref.revision === 5));
    assert.deepEqual(await read(hint), originals[0]);
    assert.deepEqual(revisedHistory.evidence, []);

    const exercise = await postRecord(sample.independent_attempt, "finish_expression");
    await work();
    const scored = (await job(exercise.job_id!)).result!;
    assert.equal(scored.evidence_ids.length, 1);
    const state = await history("node_b");
    assert.equal(state.evidence[0].objective_id, sample.evidence.objective_id);
    assert.equal(state.evidence[0].independence, "unaided");
    assert.deepEqual(state.evidence[0].record_ref, exercise.record_ref);
    const explicitEvidence = await question(exercise.record_ref);
    await work();
    assert.deepEqual((await job(explicitEvidence.job_id)).result!.evidence_ids, scored.evidence_ids);
    assert.equal((await history("node_b")).evidence.length, 1);
  });

  await t.test("A7 records a B attempt against A, guards target and assistance, and never derives evidence from completion", async () => {
    await api("PUT", "/nodes/node_a/completion", 200, { completed: true });
    assert.deepEqual((await history("node_a")).evidence, []);
    const practice = {
      kind: "exercise", body_md: "递归解析器替客户端查询，权威服务器提供实际的数据。",
      refs: [{ kind: "node", id: "node_a", revision: 1, locator: { activity_id: "act_dns" } }] as Ref[],
    };
    const grade = (objective: string, independence: string): TeacherProvider => async (request) => {
      const review = request.review!;
      assert.equal(review.target.node_id, "node_b");
      assert.deepEqual(review.assessment_targets[0].target_node_ref, { kind: "node", id: "node_a", revision: 1 });
      return {
        reply_md: "已核查本次练习。",
        used_refs: [versionRef("record", review.target)],
        evidence: [{
          target_node_ref: review.assessment_targets[0].target_node_ref,
          objective_id: objective, record_ref: versionRef("record", review.target), independence,
          demonstrated: "区分两个 DNS 角色。", assessment_md: "作答明确写出了两个角色的职责。",
        }],
      };
    };

    const independent = await postRecord(practice, "finish_expression");
    await work(grade("obj_missing", "unaided"));
    assert.equal((await job(independent.job_id!)).error?.code, "WORKFLOW_INVALID");
    assert.deepEqual((await history("node_a")).evidence, []);
    await api("POST", `/jobs/${independent.job_id}/retry`, 202);
    await work(grade("obj_roles", "unaided"));
    assert.equal((await job(independent.job_id!)).status, "succeeded");
    const evidence = (await history("node_a")).evidence[0];
    assert.deepEqual(evidence.record_ref, independent.record_ref);
    assert.equal((await read(evidence.record_ref)).node_id, "node_b");
    assert.ok((await history("node_b")).evidence.some(({ id }) => id === evidence.id));

    const helped = await postRecord({ ...practice, refs: [...practice.refs, hint] }, "finish_expression");
    await work(grade("obj_roles", "unaided"));
    assert.equal((await job(helped.job_id!)).error?.code, "WORKFLOW_INVALID");
    await api("POST", `/jobs/${helped.job_id}/retry`, 202);
    await work(grade("obj_roles", "with_hint"));
    const aided = (await history("node_a")).evidence.find(({ record_ref }) => record_ref.id === helped.record_ref.id);
    assert.equal(aided?.independence, "with_hint");
  });

  await t.test("invalid feedback anchors are rejected without saving feedback or proof", async () => {
    const prior = await history("node_b");
    const queued = await postRecord(sample.submitted, "finish_expression");
    await work(async (input) => {
      const output = await mockTeacher(input) as { feedback: FeedbackDraft[] };
      output.feedback[0].anchor_quote = "原文不存在的句子";
      return output;
    });
    assert.equal((await job(queued.job_id!)).error?.code, "WORKFLOW_INVALID");
    const after = await history("node_b");
    assert.deepEqual(after.evidence, prior.evidence);
    assert.deepEqual(after.feedback_resolutions, prior.feedback_resolutions);
    assert.equal(after.records.filter(({ kind }) => kind === "feedback").length,
      prior.records.filter(({ kind }) => kind === "feedback").length);
  });

  await t.test("A9 keeps the Keeper independent, on its original node, deduplicated and retractable", async () => {
    const related = (node = "node_b", after?: string) =>
      api<{ related: (RelatedSuggestion & { updated_at: string })[] }>("GET",
        `/nodes/${node}/related${after ? "?after=" + encodeURIComponent(after) : ""}`, 200);
    const ask = (refs: Ref[] = []) => api<{ job_id: string; related_job_id: string }>("POST", "/teacher/messages", 202, {
      message_md: "能用半开区间解释 TTL 恰好到期的时点吗？", expected_focus_revision: focus.revision, refs,
    });
    await enter("node_b");
    const incoming = await ask();
    assert.ok(incoming.related_job_id);
    const acquired = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const pending = work(mockTeacher, { lane: "keeper", keeper: async (request) => {
      acquired.resolve();
      await release.promise;
      return mockKeeper(request);
    } });
    try {
      await acquired.promise;
      await work(mockTeacher, { lane: "learning" });
      assert.equal((await job(incoming.job_id)).status, "succeeded");
      assert.equal((await job(incoming.related_job_id)).status, "running");
      assert.deepEqual((await related()).related, []);
      await enter("node_c");
    } finally {
      release.resolve();
      await pending;
    }
    const [first] = (await related()).related;
    assert.equal(first.relation_kind, "analogy");
    assert.deepEqual(first.source_ref, fixture.keeper_case.related.source_ref);
    assert.equal((await read(first.source_ref)).body_md, fixture.keeper_case.prior_record.body_md);
    assert.deepEqual((await related("node_c")).related, []);
    assert.deepEqual((await related("node_b", first.updated_at)).related, []);

    await enter("node_b");
    const explicit = await ask([first.source_ref]);
    await work(mockTeacher, { lane: "learning" });
    await work(mockTeacher, { lane: "keeper" });
    const duplicate = (await job(explicit.related_job_id)).result!.suggestion_ids[0];
    assert.notEqual(duplicate, first.id);
    assert.deepEqual((await related()).related.map(({ id }) => id), [first.id]);

    const inappropriate = await ask();
    await work(mockTeacher, { lane: "learning" });
    await work(mockTeacher, { lane: "keeper", keeper: async (request) => ({
      related: [{
        target_node_ref: request.target_node_ref,
        source_ref: versionRef("record", request.matches[0]),
        relation_kind: "prerequisite", reason_md: fixture.keeper_case.incorrect_variant.reason_md,
      }],
    }) });
    const wrongId = (await job(inappropriate.related_job_id)).result!.suggestion_ids[0];
    await enter("node_c");
    const review = await api<{ job_id: string }>("POST", "/teacher/messages", 202, {
      intent: "check", related_suggestion_id: wrongId,
      expected_focus_revision: focus.revision, refs: [], message_md: "这条前置关系是否准确？",
    });
    await work(mockTeacher, { lane: "learning" });
    assert.deepEqual((await job(review.job_id)).result?.retracted_related_ids, [wrongId]);
    const retracted = (await related()).related.find(({ id }) => id === wrongId)!;
    assert.equal(retracted.status, "retracted");
    assert.equal(retracted.correction_md, fixture.keeper_case.incorrect_variant.correction_md);
    assert.equal((await read(retracted.review_record_ref!)).node_id, "node_c");
    assert.equal((await read(retracted.source_ref)).revision, first.source_ref.revision);

    await api("POST", `/suggestions/${first.id}/decisions`, 200, { decision: "dismiss" });
    assert.equal((await related()).related.find(({ id }) => id === first.id)?.status, "dismissed");
  });
});

test("the migration retains the automatic check identity for saved legacy submissions", async (t) => {
  const admin = new pg.Pool({ connectionString });
  const schema = "feedback_upgrade_" + randomUUID().replaceAll("-", "");
  const pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema });
  await admin.query("CREATE SCHEMA " + schema);
  t.after(async () => {
    await pool.end();
    await admin.query("DROP SCHEMA " + schema + " CASCADE");
    await admin.end();
  });
  const versions = ["001-b1", "002-textbook-import", "003-route-proposals", "004-goal-learning"];
  await pool.query("CREATE TABLE schema_migrations (version text PRIMARY KEY)");
  for (const version of versions) {
    await pool.query(await readFile(new URL(`../migrations/${version}.sql`, import.meta.url), "utf8"));
    await pool.query("INSERT INTO schema_migrations VALUES ($1)", [version]);
  }
  await seed(pool, "legacy_actor");
  const submission = sample.submitted;
  const scope = { ...fixture.textbook_flow.initial_focus, node_id: "node_b" };
  const pending = await transaction(pool, async (client) => {
    await putVersion(client, "legacy_actor", submission.graph_id, "record", submission, submission.node_id);
    return enqueue(client, "legacy_actor", "teacher_message", scope, {
      focus: scope, focus_node: fixture.textbook_flow.nodes.find(({ id }) => id === "node_b")!,
      record: submission, intent: "check",
    });
  });
  await migrate(pool);
  await migrate(pool);
  const { rows } = await pool.query(
    "SELECT job_id FROM expression_checks WHERE learner_id = $1 AND record_id = $2 AND record_revision = $3",
    ["legacy_actor", submission.id, submission.revision],
  );
  assert.deepEqual(rows, [{ job_id: pending }]);
});
