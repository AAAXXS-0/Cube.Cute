import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import pg from "pg";
import { buildApp } from "../src/app.ts";
import { fixture, miniTextbook } from "../src/fixtures.ts";
import { createGoalProvider, mockGoal, parseGoalPlan } from "../src/goal-provider.ts";
import type { GoalPlan } from "../src/goal-provider.ts";
import { workOnce } from "../src/jobs.ts";
import type { GoalRequest, Ref, StudyGraph, StudyNode, StudyRecord, StudyRoute, TeacherInput } from "../src/model.ts";
import { migrate, seed } from "../src/setup.ts";
import { createTeacherProvider, parseTeacherAnswer } from "../src/teacher-provider.ts";
import { mockResume, mockTextbook } from "../src/workflows.ts";

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error("Set TEST_DATABASE_URL to a PostgreSQL test database");

function markdownFiles(archive: Uint8Array): { names: string[]; markdown: string } {
  const files = unzipSync(archive);
  const names = Object.keys(files);
  return {
    names,
    markdown: names.filter((name) => name.endsWith(".md")).map((name) => strFromU8(files[name])).join("\n"),
  };
}

interface Job {
  id: string;
  status: string;
  error?: { code: string };
  result?: {
    kind: string; candidate_ids?: string[]; milestone_id?: string; node_id?: string;
    summary_ref?: Ref; record_ref?: Ref; used_refs?: Ref[];
    suggestion_id?: string; preview?: { nodes: { action: string }[] };
  };
}

interface Candidate {
  id: string; parent_candidate_id?: string; status: string; reason_md: string; recommended: boolean;
  preparation: { title: string; activities: object[] };
  source_refs: Ref[];
  node_id?: string;
}

interface Milestone {
  id: string; revision: number; outcome: string; status: string; evidence_refs: Ref[];
}

interface Workspace {
  graph: StudyGraph;
  focus: { node_id: string; revision: number };
  nodes: { id: string; kind: string; revision: number }[];
  routes: StudyRoute[];
  candidates: Candidate[];
  milestones: Milestone[];
}

test("goal preparation, learner decisions and manual merges over HTTP and PostgreSQL", { timeout: 45_000 }, async (t) => {
  const admin = new pg.Pool({ connectionString });
  const schema = "goal_test_" + randomUUID().replaceAll("-", "");
  const pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema });
  await admin.query("CREATE SCHEMA " + schema);
  const app = buildApp(pool, "goal_learner");
  t.after(async () => {
    await app.close();
    await pool.end();
    await admin.query("DROP SCHEMA " + schema + " CASCADE");
    await admin.end();
  });
  await migrate(pool);
  await seed(pool, "goal_learner");
  const host = await app.listen({ host: "127.0.0.1", port: 0 });

  async function api<T = unknown>(
    method: "GET" | "POST" | "PATCH", path: string, status: number, body?: object | FormData,
  ): Promise<T> {
    const form = body instanceof FormData;
    const response = await fetch(host + "/api/v1" + path, {
      method,
      headers: method === "GET" ? undefined : {
        "idempotency-key": randomUUID(), ...(!form && body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: form ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json();
    assert.equal(response.status, status, JSON.stringify(payload));
    return (payload.data ?? payload.error) as T;
  }

  async function newGoal(goal = fixture.goal_flow.graph.goal) {
    return (await api<{ graph: StudyGraph }>("POST", "/graphs", 201, { mode: "goal", title: "新学习目标", goal })).graph;
  }
  const workspace = (id: string) => api<Workspace>("GET", "/workspace?graph_id=" + id, 200);
  const job = (id: string) => api<Job>("GET", "/jobs/" + id, 200);
  const work = (provider = mockGoal) => workOnce(pool, mockResume, mockTextbook, provider, undefined, { lane: "learning" });
  const goal = (graph: StudyGraph) => api<Job>("POST", `/graphs/${graph.id}/plans`, 202, { intent: "goal", source_refs: [] });
  const decide = (id: string, decision: "adopt" | "dismiss", status = 200) =>
    api<{ node_id: string; status: string }>("POST", `/suggestions/${id}/decisions`, status, { decision });
  const read = <T>(ref: Ref) => {
    const query = new URLSearchParams({ kind: ref.kind, id: ref.id, revision: String(ref.revision) });
    for (const [key, value] of Object.entries(ref.locator ?? {})) query.set(key, String(value));
    return api<T>("GET", "/refs?" + query, 200);
  };

  async function upload(graph: StudyGraph, text: string) {
    const form = new FormData();
    form.append("file", new Blob([text], { type: "text/markdown" }), "material.md");
    return (await api<{ source_ref: Ref }>("POST", `/graphs/${graph.id}/sources`, 201, form)).source_ref;
  }

  await t.test("a fresh goal can adopt either candidate, merge exact notes, then add a textbook", async () => {
    const graph = await newGoal();
    const queued = await goal(graph);
    const duplicate = await goal(graph);
    assert.equal(duplicate.id, queued.id);
    assert.deepEqual((await workspace(graph.id)).nodes, []);
    await work();
    const prepared = await job(queued.id);
    assert.equal(prepared.status, "succeeded", JSON.stringify(prepared.error));
    assert.equal(prepared.result?.kind, "goal_prepared");
    assert.equal((await goal(graph)).id, queued.id);
    const ready = await workspace(graph.id);
    assert.equal(ready.graph.status, "sparse");
    assert.deepEqual(ready.nodes, []);
    assert.equal(ready.milestones[0].id, prepared.result.milestone_id);
    assert.deepEqual(ready.candidates.map(({ id }) => id), prepared.result.candidate_ids);
    const [dns, ttl, http] = ready.candidates;
    assert.ok(dns.recommended && dns.reason_md);
    assert.equal(ttl.parent_candidate_id, dns.id);
    assert.ok(!Object.hasOwn(ttl.preparation.activities[0], "solution_md"));
    const quote = await read<{ url: string; excerpt_md: string }>(dns.source_refs[0]);
    assert.match(quote.url, /rfc1035/);
    assert.match(quote.excerpt_md, /解析器/);

    const first = await decide(ttl.id, "adopt");
    const [second, repeated] = await Promise.all([decide(dns.id, "adopt"), decide(dns.id, "adopt")]);
    assert.deepEqual(second, repeated);
    await decide(http.id, "dismiss");
    await decide(http.id, "adopt", 409);
    assert.deepEqual((await workspace(graph.id)).nodes.map(({ id }) => id).sort(), [first.node_id, second.node_id].sort());

    let focus = ready.focus;
    const notes: Ref[] = [];
    for (const [nodeId, body_md] of [[second.node_id, "权威服务器提供原始区域数据。"], [first.node_id, "缓存取得时间加 TTL 得到到期时间。"]]) {
      const entered = await api<{ focus: Workspace["focus"] }>("POST", "/focus/start", 200, {
        node_id: nodeId, expected_focus_revision: focus.revision,
      });
      focus = entered.focus;
      const written = await api<{ record_ref: Ref }>("POST", `/nodes/${nodeId}/records`, 201, {
        kind: "note", action: "save", expected_focus_revision: focus.revision, body_md,
        refs: nodeId === second.node_id ? dns.source_refs : ttl.source_refs,
      });
      notes.push(written.record_ref);
    }
    await api("PATCH", "/records/" + notes[1].id, 200, {
      base_revision: 1, expected_focus_revision: focus.revision,
      kind: "note", action: "save", refs: [], body_md: "这是之后的修订。TTL 到期后要重新查询。",
    });
    await api("PATCH", "/records/" + notes[1].id, 200, {
      base_revision: 2, expected_focus_revision: focus.revision,
      kind: "note", action: "save_draft", refs: [], body_md: "未提交的私人草稿",
    });

    const update = await api<{ milestone: Milestone }>("PATCH", "/milestones/" + prepared.result.milestone_id, 200, {
      base_revision: 1, status: "achieved", evidence_refs: notes,
    });
    assert.equal(update.milestone.revision, 2);
    assert.deepEqual(update.milestone.evidence_refs, notes);
    await api("PATCH", "/milestones/" + prepared.result.milestone_id, 409, { base_revision: 1, status: "active" });

    const merges = `/graphs/${graph.id}/merges`;
    await api("POST", merges, 422, { record_refs: notes, target_node_id: first.node_id, new_title: "矛盾输入" });
    for (const target of [{ target_node_id: second.node_id }, { new_title: "DNS 与 TTL 练习整理" }]) {
      const queued = await api<Job>("POST", merges, 202, { record_refs: notes, ...target });
      await work();
      const result = (await job(queued.id)).result!;
      const summary = await read<StudyRecord>(result.summary_ref!);
      assert.equal(summary.kind, "merge_summary");
      assert.deepEqual(summary.refs, notes);
      assert.match(summary.body_md, /得到到期时间/);
      assert.doesNotMatch(summary.body_md, /之后的修订/);
      if ("target_node_id" in target) assert.equal(summary.node_id, target.target_node_id);
      else assert.equal((await workspace(graph.id)).nodes.find(({ id }) => id === summary.node_id)?.kind, "summary");
    }
    assert.deepEqual((await workspace(graph.id)).focus, focus);

    const source = await upload(graph, miniTextbook);
    const plan = await api<Job>("POST", `/graphs/${graph.id}/plans`, 202, { intent: "add_textbook", source_refs: [source] });
    await work();
    const preview = (await job(plan.id)).result!;
    assert.deepEqual(preview.preview?.nodes.map(({ action }) => action), ["reuse", "extend", "new"]);
    await decide(preview.suggestion_id!, "adopt");
    const published = await workspace(graph.id);
    assert.equal(published.graph.status, "ready");
    const full = published.routes.find(({ kind }) => kind === "full")!;
    assert.equal(full.node_ids[0], second.node_id);
    assert.ok(published.nodes.some(({ kind }) => kind === "summary"));
    assert.equal((await read<StudyRecord>(notes[0])).node_id, second.node_id);
    assert.equal(published.milestones[0].status, "achieved");

    const entered = await api<{ focus: Workspace["focus"] }>("POST", "/focus/start", 200, {
      node_id: full.node_ids[1], expected_focus_revision: focus.revision,
    });
    focus = entered.focus;
    const related = await api<{ job_id: string }>("POST", "/teacher/messages", 202, {
      expected_focus_revision: focus.revision, message_md: "权威服务器如何影响 TTL 到期后的答案？", refs: [],
    });
    const editing = await api<{ focus: Workspace["focus"] }>("POST", "/focus/start", 200, {
      node_id: second.node_id, expected_focus_revision: focus.revision,
    });
    focus = editing.focus;
    await api("PATCH", "/records/" + notes[0].id, 200, {
      base_revision: 1, expected_focus_revision: focus.revision,
      kind: "note", action: "save", refs: dns.source_refs, body_md: "这条新版笔记保留了出处。",
    });
    await work();
    const contextual = (await job(related.job_id)).result!;
    assert.ok(contextual.used_refs?.some(({ id, revision }) => id === notes[0].id && revision === 1));
    const answer = await read<StudyRecord>(contextual.record_ref!);
    assert.equal(answer.node_id, full.node_ids[1]);
    assert.match(answer.body_md, /权威服务器提供原始区域数据/);
    assert.doesNotMatch(answer.body_md, /新版笔记/);

    const unrelated = await api<{ record_ref: Ref; job_id: string }>("POST", "/teacher/messages", 202, {
      expected_focus_revision: focus.revision, message_md: "怎样使用卷积层分类图片？", refs: [],
    });
    await work();
    assert.deepEqual((await job(unrelated.job_id)).result?.used_refs, [unrelated.record_ref]);

    const download = await fetch(host + "/api/v1/exports/markdown?graph_id=" + graph.id);
    assert.equal(download.status, 200);
    assert.match(download.headers.get("content-type")!, /application\/zip/i);
    assert.match(download.headers.get("content-disposition")!, /cube-cute-vault\.zip/);
    const exported = markdownFiles(new Uint8Array(await download.arrayBuffer()));
    assert.ok(exported.names.some((name) => name.endsWith("/MOC.md")));
    assert.ok(exported.names.some((name) => name.includes(notes[0].id)));
    assert.ok(!exported.names.some((name) => name.includes("/candidates/")));
    for (const text of ["新学习目标", "这条新版笔记保留了出处", "这是之后的修订", "rfc1035", notes[0].id, "revision: 1"]) {
      assert.ok(exported.markdown.includes(text), text);
    }
    assert.doesNotMatch(exported.markdown, /未提交的私人草稿/);
    const singleDownload = await fetch(host + "/api/v1/exports/markdown?graph_id=" + graph.id + "&node_id=" + first.node_id);
    assert.equal(singleDownload.status, 200);
    const single = markdownFiles(new Uint8Array(await singleDownload.arrayBuffer()));
    assert.match(single.markdown, /这是之后的修订/);
    assert.doesNotMatch(single.markdown, /这条新版笔记保留了出处/);
  });

  await t.test("an unsupported goal requests material and retries with the supplied versions", async () => {
    const graph = await newGoal("理解我自编的统计讲义中的反例");
    const queued = await goal(graph);
    await work();
    assert.equal((await job(queued.id)).status, "needs_source");
    assert.deepEqual((await workspace(graph.id)).candidates, []);
    const source = await upload(graph, "# 统计讲义\n\n## 反例\n说明一次观察不能支持总体结论。\n\n## 样本\n区分抽样方法与结论。");
    const retry = await api<Job>("POST", `/jobs/${queued.id}/retry`, 202, { source_refs: [source] });
    assert.notEqual(retry.id, queued.id);
    await work();
    const result = await job(retry.id);
    assert.equal(result.status, "succeeded", JSON.stringify(result.error));
    const ready = await workspace(graph.id);
    assert.equal(ready.candidates.length, 2);
    const cited = ready.candidates[0].source_refs[0];
    assert.equal(cited.id, source.id);
    assert.match((await read<{ excerpt_md: string }>(cited)).excerpt_md, /一次观察/);
    assert.equal((await job(queued.id)).status, "needs_source");
    await api("POST", `/graphs/${graph.id}/plans`, 409, { intent: "goal", source_refs: [] });
  });

  await t.test("unregistered references and invalid parent relations cannot publish candidates", async () => {
    const graph = await newGoal();
    const corrections: ((plan: GoalPlan) => void)[] = [
      (plan) => { plan.candidates[0].source_refs[0].revision++; },
      (plan) => { plan.candidates[0].parent_candidate_id = plan.candidates[1].id; },
    ];
    for (const invalidate of corrections) {
      const queued = await goal(graph);
      await work(async (request) => {
        const payload = structuredClone(await mockGoal(request)) as GoalPlan;
        invalidate(payload);
        return payload;
      });
      assert.equal((await job(queued.id)).error?.code, "GOAL_PLAN_INVALID");
      const state = await workspace(graph.id);
      assert.deepEqual(state.nodes, []);
      assert.deepEqual(state.candidates, []);
      assert.deepEqual(state.milestones, []);
    }
  });
});

test("configured goal service receives the frozen input and its result follows the same contract", async (t) => {
  const goal: GoalRequest = { request_id: "goal-test", goal: fixture.goal_flow.graph.goal, materials: [] };
  const url = "https://example.test/goal-prepare";
  const provider = createGoalProvider({ GOAL_PROVIDER_URL: url, GOAL_PROVIDER_AUTH_VALUE: "Bearer local-test" });
  const output = await mockGoal(goal);
  const fetchMock = t.mock.method(globalThis, "fetch", async (...[input, init]: Parameters<typeof fetch>) => {
    assert.equal(input, url);
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer local-test");
    assert.ok(typeof init?.body === "string");
    assert.deepEqual(JSON.parse(init.body), goal);
    return Response.json(output);
  });
  assert.equal(parseGoalPlan(goal, await provider(goal)).outcome, "ok");
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("configured Teacher answers against the supplied snapshot and unknown references are rejected", async (t) => {
  const sample = fixture.textbook_flow;
  const input: TeacherInput = {
    focus: sample.initial_focus, focus_node: sample.nodes[0],
    record: sample.records.find(({ kind }) => kind === "question")!, intent: "ask",
  };
  const url = "https://example.test/teacher";
  const provider = createTeacherProvider({ TEACHER_PROVIDER_URL: url });
  const fetchMock = t.mock.method(globalThis, "fetch", async (...[endpoint, init]: Parameters<typeof fetch>) => {
    assert.equal(endpoint, url);
    assert.ok(typeof init?.body === "string");
    assert.deepEqual(JSON.parse(init.body), input);
    return Response.json({ reply_md: "答复", used_refs: [{ kind: "record", id: input.record.id, revision: 2 }] });
  });
  const response = await provider(input);
  assert.throws(() => parseTeacherAnswer(input, response), /任务范围之外/);
  assert.equal(fetchMock.mock.callCount(), 1);
});
