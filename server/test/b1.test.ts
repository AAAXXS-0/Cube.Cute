import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { fixture } from "../src/fixtures.ts";
import { workOnce } from "../src/jobs.ts";
import type { Checkpoint, Focus, Ref, ResumeRequest, StudyRecord } from "../src/model.ts";
import { migrate, seed } from "../src/setup.ts";
import { createResumeProvider, mockResume, parseResumeResponse } from "../src/workflows.ts";

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error("Set TEST_DATABASE_URL to a PostgreSQL test database");

const [browse, ask, branch, write, back] = fixture.textbook_flow.api;
const source = fixture.workflows.resume_branch;

async function send<T>(
  app: FastifyInstance, method: "GET" | "POST" | "PATCH" | "PUT", url: string,
  status: number, body?: object, key = randomUUID() as string,
): Promise<T> {
  const response = await app.inject({
    method, url, payload: body,
    headers: method === "GET" ? undefined : { "idempotency-key": key },
  });
  assert.equal(response.statusCode, status, response.body);
  return response.json().data as T;
}

interface Returned {
  focus: Focus;
  return_event_id: string;
  job_id: string;
}

interface Job {
  status: string;
  result?: { record_ref: Ref; used_refs: Ref[] };
  error?: { code: string };
}

function recordUrl(ref: Ref): string {
  return `/api/v1/refs?kind=record&id=${ref.id}&revision=${ref.revision}`;
}

async function openFixtureBranch(app: FastifyInstance, alternative = false) {
  const { node, focus } = await send<{ node: { id: string }; focus: Focus }>(app, "GET", browse.path, 200);
  assert.equal(node.id, "node_b");
  assert.deepEqual(focus, fixture.textbook_flow.initial_focus);
  const question = await send<{ record_ref: Ref; job_id: string }>(app, "POST", ask.path, 202, ask.body);
  const origin = await send<StudyRecord>(app, "GET", recordUrl(question.record_ref), 200);
  assert.equal(origin.node_id, "node_a");
  assert.ok(origin.refs.some((ref) => ref.id === "node_b"));

  const checkpoint: Checkpoint = { section_id: "example_update", record_ref: question.record_ref };
  const opened = await send<{ branch: { id: string }; focus: Focus }>(
    app, "POST", branch.path, 201,
    { ...branch.body, origin_refs: [question.record_ref], checkpoint },
  );
  assert.equal(opened.focus.node_id, opened.branch.id);
  assert.equal(opened.focus.revision, 2);

  const recordPath = write.path.replace("node_s", opened.branch.id);
  const input = {
    ...write.body,
    ...(alternative ? { body_md: source.alternate.request.input.branch_records[0].body_md } : {}),
  };
  const { record_ref: recordRef } = await send<{ record_ref: Ref; job_id: string }>(
    app, "POST", recordPath, 201, input,
  );

  return {
    opened, checkpoint, input, recordRef, question,
    returnPath: back.path.replace("node_s", opened.branch.id),
  };
}

async function drain(pool: pg.Pool): Promise<void> {
  while (await workOnce(pool, mockResume)) { /* process all queued jobs */ }
}

test("B1 A/B/S over PostgreSQL", { timeout: 30_000 }, async (t) => {
  const admin = new pg.Pool({ connectionString });
  const schema = "b1_test_" + randomUUID().replaceAll("-", "");
  const pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema });
  await admin.query("CREATE SCHEMA " + schema);
  t.after(async () => {
    await pool.end();
    await admin.query("DROP SCHEMA " + schema + " CASCADE");
    await admin.end();
  });
  await migrate(pool);
  await migrate(pool);

  await t.test("A/B/S persists the return checkpoint, replays once, and keeps the first saved S version", async () => {
    await seed(pool, "learner_a");
    const app = buildApp(pool, "learner_a");
    try {
      const { opened, checkpoint, input, recordRef, returnPath, question } = await openFixtureBranch(app);
      const editPath = "/api/v1/records/" + recordRef.id;
      const draft = await send<{ record_ref: Ref }>(app, "PATCH", editPath, 200, {
        ...input, base_revision: 1, body_md: "这段是尚未完成的草稿", action: "save_draft",
      });
      assert.equal(draft.record_ref.revision, 2);
      await send(app, "PATCH", editPath, 409, { ...input, base_revision: 1 });
      await send(app, "GET", recordUrl(draft.record_ref), 404);

      const returnKey = randomUUID();
      const [restored, repeated] = await Promise.all([
        send<Returned>(app, "POST", returnPath, 202, back.body, returnKey),
        send<Returned>(app, "POST", returnPath, 202, back.body, returnKey),
      ]);
      assert.deepEqual(restored, repeated);
      assert.deepEqual(restored.focus.checkpoint, checkpoint);
      assert.equal(restored.focus.node_id, "node_a");
      assert.equal(restored.focus.revision, 3);
      const conflict = await app.inject({
        method: "POST", url: returnPath, payload: { expected_focus_revision: 99 },
        headers: { "idempotency-key": returnKey },
      });
      assert.equal(conflict.statusCode, 409);
      assert.equal(conflict.json().error.code, "IDEMPOTENCY_CONFLICT");
      const stale = await app.inject({
        method: "PATCH", url: "/api/v1/focus/checkpoint",
        payload: { expected_focus_revision: 2, checkpoint: {} },
        headers: { "idempotency-key": randomUUID() },
      });
      assert.equal(stale.json().error.code, "FOCUS_CHANGED");

      const next = await send<{ focus: Focus }>(app, "POST", "/api/v1/focus/start", 200, {
        node_id: "node_b", expected_focus_revision: 3,
      });
      assert.equal(next.focus.node_id, "node_b");
      await app.close();

      const restartedPool = new pg.Pool({ connectionString, options: "-c search_path=" + schema });
      const restarted = buildApp(restartedPool, "learner_a");
      try {
        await drain(restartedPool);
        const answerJob = await send<Job>(restarted, "GET", "/api/v1/jobs/" + question.job_id, 200);
        assert.equal((await send<StudyRecord>(restarted, "GET", recordUrl(answerJob.result!.record_ref), 200)).node_id, "node_a");
        const job = await send<Job>(restarted, "GET", "/api/v1/jobs/" + restored.job_id, 200);
        assert.equal(job.status, "succeeded");
        assert.deepEqual(job.result!.used_refs, [recordRef]);
        const reply = await send<StudyRecord>(restarted, "GET", recordUrl(job.result!.record_ref), 200);
        assert.equal(reply.node_id, "node_a");
        assert.equal(reply.body_md, source.expected.result.reply_md);
        const record = await send<StudyRecord>(restarted, "GET", recordUrl(recordRef), 200);
        assert.equal(record.body_md, source.request.input.branch_records[0].body_md);
        const state = await send<{ focus: Focus }>(restarted, "GET", "/api/v1/workspace", 200);
        assert.equal(state.focus.node_id, "node_b");
        const events = await send<{ return_events: { id: string }[] }>(
          restarted, "GET", "/api/v1/nodes/" + opened.branch.id + "/records", 200,
        );
        assert.deepEqual(events.return_events.map((event) => event.id), [restored.return_event_id]);

        await seed(pool, "learner_b");
        const otherLearner = buildApp(pool, "learner_b");
        try {
          await send(otherLearner, "GET", recordUrl(recordRef), 404);
          await send(otherLearner, "GET", "/api/v1/jobs/" + restored.job_id, 404);
        } finally {
          await otherLearner.close();
        }
      } finally {
        await restarted.close();
        await restartedPool.end();
      }
    } finally {
      await app.close();
    }
  });

  await t.test("alternate outcome retries the same captured request after invalid provider output", async () => {
    await seed(pool, "learner_c");
    const app = buildApp(pool, "learner_c");
    try {
      const { recordRef, returnPath } = await openFixtureBranch(app, true);
      await drain(pool);
      const returned = await send<Returned>(app, "POST", returnPath, 202, back.body);
      let captured: ResumeRequest | undefined;
      await workOnce(pool, async (request) => {
        captured = request;
        return {
          ...request, outcome: "ok", issues: [],
          result: { reply_md: "引用范围错误", next_step_md: "继续", used_refs: [{ ...recordRef, revision: 40 }] },
        };
      });
      const path = "/api/v1/jobs/" + returned.job_id;
      const failed = await send<Job>(app, "GET", path, 200);
      assert.equal(failed.status, "failed");
      assert.equal(failed.error?.code, "WORKFLOW_INVALID");
      await send(app, "POST", path + "/retry", 202);
      await workOnce(pool, (request) => {
        assert.deepEqual(request, captured);
        return mockResume(request);
      });
      const success = await send<Job>(app, "GET", path, 200);
      assert.equal(success.status, "succeeded");
      assert.deepEqual(success.result?.used_refs, [recordRef]);
      const answer = await send<StudyRecord>(app, "GET", recordUrl(success.result!.record_ref), 200);
      assert.equal(answer.body_md, source.alternate.expected.result.reply_md);
    } finally {
      await app.close();
    }
  });

  await t.test("expired worker lease can be recovered and its late result cannot write a second answer", async () => {
    await seed(pool, "learner_d");
    const app = buildApp(pool, "learner_d");
    try {
      const { returnPath } = await openFixtureBranch(app);
      await drain(pool);
      const returned = await send<Returned>(app, "POST", returnPath, 202, back.body);
      const acquired = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const delayed = workOnce(pool, async (request) => {
        acquired.resolve();
        await release.promise;
        return mockResume(request);
      });
      try {
        await acquired.promise;
        await pool.query("UPDATE jobs SET lease_until = now() - interval '1 second' WHERE id = $1", [returned.job_id]);
        assert.equal(await workOnce(pool, mockResume), true);
      } finally {
        release.resolve();
        await delayed;
      }
      const { rows } = await pool.query<{ count: number }>(
        `SELECT count(*)::integer AS count FROM object_revisions
         WHERE learner_id = 'learner_d' AND node_id = 'node_a' AND kind = 'record'
           AND document->>'kind' = 'answer'`,
      );
      assert.equal(rows[0].count, 2); // The independent teacher question plus one resume answer.
    } finally {
      await app.close();
    }
  });
});

test("AgentArts adapter sends the captured request and extracts the configured result", async (t) => {
  const url = "https://example.test/runtimes/b1-resume/invocations";
  const provider = createResumeProvider({
    WORKFLOW_MODE: "agentarts", AGENTARTS_RESUME_URL: url,
    AGENTARTS_RESUME_AUTH_VALUE: "Bearer local-test",
    AGENTARTS_RESUME_RESULT_PATH: "data.result_json",
  });
  const request = source.request;
  const output = await mockResume(request);
  const mock = t.mock.method(globalThis, "fetch", async (...[input, init]: Parameters<typeof fetch>) => {
    assert.equal(input, url);
    assert.equal(init?.method, "POST");
    const headers = new Headers(init?.headers);
    assert.equal(headers.get("authorization"), "Bearer local-test");
    assert.equal(headers.get("x-hw-agentarts-session-id"), request.request_id);
    assert.ok(typeof init?.body === "string");
    assert.deepEqual(JSON.parse(JSON.parse(init.body).inputs.payload_json), request);
    return Response.json({ data: { result_json: JSON.stringify(output) } });
  });

  const result = parseResumeResponse(request, await provider(request));
  assert.equal(mock.mock.callCount(), 1);
  assert.equal(result.outcome, "ok");
  assert.equal(result.result.reply_md, source.expected.result.reply_md);
});
