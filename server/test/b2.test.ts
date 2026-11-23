import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import pg from "pg";
import { buildApp } from "../src/app.ts";
import { fixture, miniTextbook } from "../src/fixtures.ts";
import { workOnce } from "../src/jobs.ts";
import type { Ref, StudyGraph, StudyNode, StudyRoute } from "../src/model.ts";
import type { TextbookPlan } from "../src/plan-validation.ts";
import { migrate, seed } from "../src/setup.ts";
import { mockResume, mockTextbook } from "../src/workflows.ts";
import type { TextbookProvider } from "../src/workflows.ts";

const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString) throw new Error("Set TEST_DATABASE_URL to a PostgreSQL test database");
const learner = "b2_demo";
const sectionIds = ["DNS 查询和记录", "缓存与 TTL", "HTTP 请求与响应"];

interface Job {
  id: string;
  status: string;
  stage: string;
  result?: {
    kind: string;
    route_refs?: Ref[];
    suggestion_id?: string;
    decision?: string;
    base_route_ref?: Ref;
    preview?: { nodes: { action: string; existing_node_ref?: Ref }[] };
    basis?: string;
    assessment_refs?: Ref[];
    note_md?: string;
    items?: { node_ref: Ref; source_refs: Ref[] }[];
  };
  error?: { code: string; details?: { issues?: { code: string; section_id?: string }[] } };
}

interface Workspace {
  graph: StudyGraph;
  node?: StudyNode;
  routes: (StudyRoute & { edges: { kind: string; from_node_id: string; to_node_id: string }[] })[];
  focus: { node_id: string; revision: number };
  route_progress: { route_id: string; completed_count: number; counted_count: number }[];
}

function tinyPdf(withText = true): Buffer {
  const text = withText ? "BT /F1 12 Tf 40 100 Td (DNS records have a TTL.) Tj ET" : "";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /PageLabels << /Nums [0 << /P (I) >>] >> >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
  ];
  let output = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const offset = output.length;
    output += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = output.length;
  output += "xref\n0 6\n0000000000 65535 f \n";
  for (const offset of offsets) output += String(offset).padStart(10, "0") + " 00000 n \n";
  output += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(output, "ascii");
}

test("B2 textbook ingestion over HTTP and PostgreSQL", { timeout: 45_000 }, async (t) => {
  const admin = new pg.Pool({ connectionString });
  const schema = "b2_test_" + randomUUID().replaceAll("-", "");
  const pool = new pg.Pool({ connectionString, options: "-c search_path=" + schema });
  await admin.query("CREATE SCHEMA " + schema);
  t.after(async () => {
    await pool.end();
    await admin.query("DROP SCHEMA " + schema + " CASCADE");
    await admin.end();
  });

  // Start at the deployed B1 schema and carry its study data through the B2 migration.
  await pool.query("CREATE TABLE schema_migrations (version text PRIMARY KEY)");
  await pool.query(await readFile(new URL("../migrations/001-b1.sql", import.meta.url), "utf8"));
  await pool.query("INSERT INTO schema_migrations VALUES ('001-b1')");
  await seed(pool, learner);
  await migrate(pool);
  await migrate(pool);

  let app = buildApp(pool, learner);
  let base = await app.listen({ host: "127.0.0.1", port: 0 });
  t.after(async () => { await app.close(); });

  async function api<T>(
    method: "GET" | "POST" | "PUT", path: string, status: number, body?: object | FormData, key: string = randomUUID(),
  ): Promise<T> {
    const json = body !== undefined && !(body instanceof FormData);
    const response = await fetch(base + "/api/v1" + path, {
      method,
      headers: method === "GET" ? undefined : {
        "idempotency-key": key, ...(json ? { "content-type": "application/json" } : {}),
      },
      body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json();
    assert.equal(response.status, status, JSON.stringify(payload));
    return (payload.data ?? payload.error) as T;
  }

  async function createGraph(title: string) {
    const { graph } = await api<{ graph: StudyGraph }>("POST", "/graphs", 201, {
      mode: "textbook", title, goal: "理解 DNS 查询、TTL 与 HTTP 消息。",
    });
    return graph;
  }

  async function upload(
    graph: StudyGraph, content: string | Buffer, filename = "network-mini-textbook.md",
    media = "text/markdown", key: string = randomUUID(), purpose = "textbook",
  ) {
    const form = new FormData();
    form.append("purpose", purpose);
    form.append("file", new Blob([typeof content === "string" ? content : new Uint8Array(content)], { type: media }), filename);
    return api<{ source_ref: Ref; parse_status: string }>("POST", `/graphs/${graph.id}/sources`, 201, form, key);
  }

  function enqueue(graph: StudyGraph, source: Ref, sections?: string[]) {
    return api<Job>("POST", `/graphs/${graph.id}/plans`, 202, {
      intent: "full", source_refs: [source], ...(sections ? { scope: { kind: "all", section_ids: sections } } : {}),
    });
  }

  const job = (id: string) => api<Job>("GET", "/jobs/" + id, 200);
  const workspace = (graph: StudyGraph) => api<Workspace>("GET", "/workspace?graph_id=" + graph.id, 200);

  await t.test("durable import publishes both routes, remaps IDs, and preserves exact source attachment", async () => {
    const state = await api<Workspace>("GET", "/workspace", 200);
    assert.equal(state.focus.node_id, "node_a");
    const graph = await createGraph("网络课程");
    const key = randomUUID();
    const [first, repeated] = await Promise.all([
      upload(graph, miniTextbook, undefined, undefined, key),
      upload(graph, miniTextbook, undefined, undefined, key),
    ]);
    assert.deepEqual(first, repeated);
    assert.equal(first.parse_status, "queued");
    const plan = await enqueue(graph, first.source_ref);
    assert.equal(plan.status, "queued");
    assert.deepEqual((await workspace(graph)).routes, []);

    await app.close();
    assert.equal(await workOnce(pool, mockResume), true);
    app = buildApp(pool, learner);
    base = await app.listen({ host: "127.0.0.1", port: 0 });

    const completed = await job(plan.id);
    assert.equal(completed.status, "succeeded", JSON.stringify(completed.error));
    assert.equal(completed.result?.kind, "published_routes");
    assert.equal(completed.result?.route_refs?.length, 2);
    const published = await workspace(graph);
    assert.equal(published.graph.status, "ready");
    assert.equal(published.focus.node_id, "node_a");
    const full = published.routes.find((route) => route.kind === "full")!;
    assert.equal(full.node_ids.length, 3);
    assert.equal(full.edges[0].kind, "prerequisite");
    assert.deepEqual([full.edges[0].from_node_id, full.edges[0].to_node_id], full.node_ids.slice(0, 2));
    const nodeId = full.node_ids[2];
    await api("POST", "/focus/start", 200, { node_id: nodeId, expected_focus_revision: published.focus.revision });
    const node = await api<StudyNode>("GET", `/refs?kind=node&id=${nodeId}&revision=1`, 200);
    assert.equal(node.title, "HTTP 消息");
    assert.ok(!Object.hasOwn(node.activities[0], "solution_md"));
    const ref = node.source_refs[0];
    assert.equal(ref.id, first.source_ref.id);
    const query = new URLSearchParams({ kind: "source", id: ref.id, revision: String(ref.revision) });
    for (const [key, value] of Object.entries(ref.locator!)) query.set(key, String(value));
    const readback = await api<{ excerpt_md: string; attachment_path: string }>("GET", "/refs?" + query, 200);
    assert.match(readback.excerpt_md, /GET/);
    const attachment = await fetch(base + readback.attachment_path);
    assert.equal(attachment.status, 200);
    assert.deepEqual(Buffer.from(await attachment.arrayBuffer()), Buffer.from(miniTextbook));
  });

  await t.test("missing explicit section remains unpublished and resumes from replacement material", async () => {
    const graph = await createGraph("短教材缺节");
    const incomplete = miniTextbook.replace(/^## 缓存与 TTL[\s\S]*?(?=^## HTTP 请求与响应)/m, "");
    const source = await upload(graph, incomplete);
    const original = await enqueue(graph, source.source_ref, sectionIds);
    let calls = 0;
    await workOnce(pool, mockResume, async (request) => { calls++; return mockTextbook(request); });
    const missing = await job(original.id);
    assert.equal(calls, 0);
    assert.equal(missing.status, "needs_source");
    assert.equal(missing.error?.details?.issues?.[0].section_id, "缓存与 TTL");
    assert.deepEqual((await workspace(graph)).routes, []);

    const complete = await upload(graph, miniTextbook);
    const replacement = await api<Job>("POST", `/jobs/${original.id}/retry`, 202, { source_refs: [complete.source_ref] });
    assert.notEqual(replacement.id, original.id);
    await workOnce(pool, mockResume);
    assert.equal((await job(replacement.id)).status, "succeeded");
    assert.equal((await job(original.id)).status, "needs_source");
  });

  await t.test("unreadable material can be replaced without inventing a required section", async () => {
    const graph = await createGraph("不可读取的原件");
    const invalid = await upload(graph, Buffer.from([0xff, 0xfe, 0x00]));
    const queued = await enqueue(graph, invalid.source_ref);
    await workOnce(pool, mockResume);
    const bad = await job(queued.id);
    assert.equal(bad.status, "needs_source");
    assert.equal(bad.error?.details?.issues?.[0].code, "UNREADABLE_SOURCE");
    const replacement = await upload(graph, miniTextbook);
    const retried = await api<Job>("POST", `/jobs/${queued.id}/retry`, 202, { source_refs: [replacement.source_ref] });
    await workOnce(pool, mockResume);
    assert.equal((await job(retried.id)).status, "succeeded");
  });

  await t.test("bad coverage, source revisions, prerequisites and exercise targets block publication", async () => {
    const graph = await createGraph("教材验收反例");
    const { source_ref } = await upload(graph, miniTextbook);
    const corrections: ((plan: TextbookPlan) => void)[] = [
      (plan) => { plan.coverage.pop(); },
      (plan) => { plan.nodes[0].source_refs[0].revision++; },
      (plan) => {
        plan.routes.find(({ kind }) => kind === "full")!.edges.push({
          kind: "prerequisite", from_node_id: "unit_2", to_node_id: "unit_1",
          target_objective_id: "obj_roles", reason_md: "测试必要前置是否成环",
        });
      },
      (plan) => { plan.nodes[0].activities[0].objective_ids = ["obj_unknown"]; },
    ];
    for (const corrupt of corrections) {
      const queued = await enqueue(graph, source_ref);
      await workOnce(pool, mockResume, async (request) => {
        const output = await mockTextbook(request) as { result: TextbookPlan };
        corrupt(output.result);
        return output;
      });
      const failed = await job(queued.id);
      assert.equal(failed.status, "failed");
      assert.equal(failed.error?.code, "PLAN_VALIDATION_FAILED");
      assert.equal((await workspace(graph)).graph.status, "preparing");
      assert.deepEqual((await workspace(graph)).routes, []);
    }
    const { rows } = await pool.query("SELECT id FROM object_revisions WHERE kind = 'node' AND graph_id = $1", [graph.id]);
    assert.deepEqual(rows, []);
  });

  await t.test("concurrent plans publish only one pair of routes", async () => {
    const graph = await createGraph("并行编排");
    const { source_ref } = await upload(graph, "UTF-8 教材正文。", "source.txt", "text/plain");
    const inputs = [await enqueue(graph, source_ref), await enqueue(graph, source_ref)];
    const bothStarted = Promise.withResolvers<void>();
    let arrived = 0;
    const provider: TextbookProvider = async (request) => {
      if (++arrived === 2) bothStarted.resolve();
      await bothStarted.promise;
      return mockTextbook(request);
    };
    await Promise.all([workOnce(pool, mockResume, provider), workOnce(pool, mockResume, provider)]);
    const results = await Promise.all(inputs.map(({ id }) => job(id)));
    assert.deepEqual(results.map(({ status }) => status).sort(), ["failed", "succeeded"]);
    assert.equal(results.find(({ status }) => status === "failed")?.error?.code, "REVISION_CONFLICT");
    assert.equal((await workspace(graph)).routes.length, 2);
  });

  await t.test("PDF physical page, printed label and missing text layer round-trip", async () => {
    const graph = await createGraph("PDF 导入");
    const readable = await upload(graph, tinyPdf(), "readable.pdf", "application/pdf");
    const queued = await enqueue(graph, readable.source_ref);
    await workOnce(pool, mockResume);
    const result = await job(queued.id);
    assert.equal(result.status, "succeeded", JSON.stringify(result.error));
    const extracted = await api<{ excerpt_md: string }>(
      "GET", `/refs?kind=source&id=${readable.source_ref.id}&revision=1&page=1&label=I`, 200,
    );
    assert.match(extracted.excerpt_md, /DNS records/);

    const scanGraph = await createGraph("PDF 空页");
    const blank = await upload(scanGraph, tinyPdf(false), "scan.pdf", "application/pdf");
    const scan = await enqueue(scanGraph, blank.source_ref);
    await workOnce(pool, mockResume);
    const needs = await job(scan.id);
    assert.equal(needs.status, "needs_source");
    assert.equal(needs.error?.details?.issues?.[0].code, "NO_TEXT_LAYER");
    assert.deepEqual((await workspace(scanGraph)).routes, []);
  });

  await t.test("goal graph proposal preserves old state until adoption and reuses only equivalent nodes", async () => {
    const graph = fixture.goal_flow.graph;
    const before = await workspace(graph);
    assert.equal(before.graph.status, "sparse");
    const { source_ref } = await upload(graph, miniTextbook);
    const routePath = `/graphs/${graph.id}/plans`;
    const improper = await api<Job>("POST", routePath, 202, { intent: "add_textbook", source_refs: [source_ref] });
    await workOnce(pool, mockResume, async (request) => {
      const output = await mockTextbook(request) as { result: TextbookPlan };
      output.result.reuse.find((entry) => !entry.equivalent)!.equivalent = true;
      return output;
    });
    assert.equal((await job(improper.id)).error?.code, "PLAN_VALIDATION_FAILED");
    assert.deepEqual((await workspace(graph)).routes, []);

    const queued = await api<Job>("POST", routePath, 202, { intent: "add_textbook", source_refs: [source_ref] });
    await workOnce(pool, mockResume);
    const proposal = (await job(queued.id)).result;
    assert.equal(proposal?.kind, "route_proposal");
    assert.deepEqual(proposal.preview?.nodes.map(({ action }) => action), ["reuse", "extend", "new"]);

    const readDns = () => api<Workspace>("GET", `/workspace?graph_id=${graph.id}&node_id=node_goal_dns`, 200);
    const oldDns = await api<StudyNode>("GET", "/refs?kind=node&id=node_goal_dns&revision=1", 200);
    assert.equal((await workspace(graph)).graph.status, "sparse");
    assert.equal((await readDns()).node?.revision, 1);
    const path = `/suggestions/${proposal.suggestion_id}/decisions`;
    const accepted = await Promise.all([
      api<{ decision: string; route_refs: Ref[] }>("POST", path, 200, { decision: "adopt" }),
      api<{ decision: string; route_refs: Ref[] }>("POST", path, 200, { decision: "adopt" }),
    ]);
    assert.deepEqual(accepted[0], accepted[1]);
    assert.equal(accepted[0].route_refs.length, 2);
    assert.equal((await job(queued.id)).result?.decision, "adopt");
    await api("POST", path, 409, { decision: "dismiss" });

    const after = await workspace(graph);
    assert.equal(after.graph.mode, "goal");
    assert.equal(after.graph.status, "ready");
    assert.deepEqual(after.focus, before.focus);
    const full = after.routes.find(({ kind }) => kind === "full")!;
    assert.equal(full.node_ids[0], "node_goal_dns");
    assert.notEqual(full.node_ids[1], "node_goal_ttl");
    assert.equal(after.route_progress.find(({ route_id }) => route_id === full.id)?.completed_count, 1);
    const revised = await api<StudyNode>("GET", "/refs?kind=node&id=node_goal_dns&revision=2", 200);
    assert.equal(revised.kind, "predicted");
    assert.deepEqual(revised.objectives, oldDns.objectives);
    assert.ok(revised.source_refs.some(({ id }) => id === source_ref.id));
    assert.ok(revised.source_refs.some(({ id }) => id === "src_rfc1035"));
    assert.deepEqual(await api("GET", "/refs?kind=node&id=node_goal_dns&revision=1", 200), oldDns);
    await api("GET", "/refs?kind=record&id=rec_goal_dns&revision=1", 200);
    await api("GET", "/refs?kind=record&id=rec_goal_ttl&revision=1", 200);
    await api("GET", "/refs?kind=node&id=node_goal_ttl&revision=1", 200);
  });

  await t.test("route revision can be dismissed or adopted with its version and rejects a stale sibling", async () => {
    const graph = fixture.goal_flow.graph;
    const { source_ref } = await upload(graph, miniTextbook);
    const previous = await workspace(graph);
    const full = previous.routes.find(({ kind }) => kind === "full")!;
    const base = { kind: "route", id: full.id, revision: full.revision };
    const routePath = `/graphs/${graph.id}/plans`;
    const first = await api<Job>("POST", routePath, 202, {
      intent: "revise", source_refs: [source_ref], base_route_ref: base,
    });
    const second = await api<Job>("POST", routePath, 202, {
      intent: "revise", source_refs: [source_ref], base_route_ref: base,
    });
    const third = await api<Job>("POST", routePath, 202, {
      intent: "revise", source_refs: [source_ref], base_route_ref: base,
    });
    for (const queued of [first, second, third]) {
      await workOnce(pool, mockResume);
      assert.deepEqual((await job(queued.id)).result?.base_route_ref, base);
    }
    const decide = (id: string, status: number, decision: string, base_revision?: number) =>
      api<{ code?: string }>("POST", `/suggestions/${id}/decisions`, status, { decision, base_revision });
    await decide(third.id, 200, "dismiss");
    assert.equal((await job(third.id)).result?.decision, "dismiss");
    assert.deepEqual((await workspace(graph)).routes, previous.routes);
    assert.equal((await decide(first.id, 409, "adopt", full.revision + 1)).code, "REVISION_CONFLICT");
    await decide(first.id, 200, "adopt", full.revision);
    assert.equal((await decide(second.id, 409, "adopt", full.revision)).code, "REVISION_CONFLICT");
    const current = (await workspace(graph)).routes.find(({ kind }) => kind === "full");
    assert.equal(current?.id, full.id);
    assert.equal(current?.revision, full.revision + 1);
    assert.deepEqual(await api("GET", `/refs?kind=route&id=${full.id}&revision=${full.revision}`, 200), full);
  });

  await t.test("seven days publish shared-node routes, three days return a checklist, and both indicate the basis", async () => {
    const graph = fixture.textbook_flow.graph;
    const assessment = await upload(graph, "本次考试考查 TTL 缓存到期。", "exam.txt", "text/plain", randomUUID(), "assessment");
    const plan = async (days_available: number, source_refs: Ref[], assessment_md?: string) => {
      const queued = await api<Job>("POST", `/graphs/${graph.id}/plans`, 202, {
        intent: "limited", days_available, source_refs, assessment_md,
      });
      await workOnce(pool, mockResume, () => Promise.reject(new Error("Limited routes use the stored textbook basis")));
      const completed = await job(queued.id);
      assert.equal(completed.status, "succeeded", JSON.stringify(completed.error));
      return completed.result!;
    };
    const scoped7 = await plan(7, [assessment.source_ref]);
    const based7 = await plan(7, []);
    assert.equal(scoped7.kind, "published_routes");
    assert.equal(scoped7.basis, "assessment");
    assert.deepEqual(scoped7.assessment_refs, [assessment.source_ref]);
    assert.equal(based7.kind, "published_routes");
    assert.equal(based7.basis, "textbook");
    assert.match(based7.note_md!, /教材基础/);

    const readRoute = (ref: Ref) => api<StudyRoute>("GET", `/refs?kind=route&id=${ref.id}&revision=${ref.revision}`, 200);
    assert.deepEqual((await readRoute(scoped7.route_refs![0])).node_ids, ["node_a", "node_b"]);
    assert.deepEqual((await readRoute(based7.route_refs![0])).node_ids, ["node_a", "node_c"]);
    const scoped3 = await plan(3, [], "考查 HTTP 消息。");
    const based3 = await plan(3, []);
    assert.equal(scoped3.kind, "study_checklist");
    assert.equal(scoped3.basis, "assessment");
    assert.deepEqual(scoped3.items?.map(({ node_ref }) => node_ref.id), ["node_c"]);
    assert.ok(scoped3.items?.[0].source_refs.length);
    assert.equal(based3.kind, "study_checklist");
    assert.equal(based3.basis, "textbook");
    assert.match(based3.note_md!, /Teacher 提问/);
    assert.equal((await workspace(graph)).routes.filter(({ kind }) => kind === "limited").length, 2);

    const done = await api<{ route_progress: Workspace["route_progress"] }>(
      "PUT", "/nodes/node_a/completion", 200, { completed: true },
    );
    assert.equal(done.route_progress.length, 4);
    assert.ok(done.route_progress.every(({ completed_count }) => completed_count === 1));
    const undone = await api<{ route_progress: Workspace["route_progress"] }>(
      "PUT", "/nodes/node_a/completion", 200, { completed: false },
    );
    assert.ok(undone.route_progress.every(({ completed_count }) => completed_count === 0));
  });
});
