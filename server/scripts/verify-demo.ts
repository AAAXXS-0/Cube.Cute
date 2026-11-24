import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import pg from "pg";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/app.ts";
import { fixture, miniTextbook } from "../src/fixtures.ts";
import { textSections } from "../src/materials.ts";
import { isObject, versionRef } from "../src/model.ts";
import type { Checkpoint, Focus, Ref, StudyNode, StudyRecord, StudyRoute } from "../src/model.ts";
import { migrate, seed } from "../src/setup.ts";
import { configureWorkers, runServices } from "../src/worker-service.ts";

type Mode = "mock" | "agentarts";
type Workflow = "textbook_plan" | "resume_branch";
type Trace = { elapsed_ms: number; status: "response" | "error" };
interface Job {
  id: string;
  status: string;
  result?: { kind?: string; route_refs?: Ref[]; record_ref?: Ref; used_refs?: Ref[] };
  error?: { code?: string; details?: { issues?: { section_id?: string }[] } };
}
interface Receipt {
  scenario: string;
  workflow: Workflow;
  job_id: string;
  elapsed_ms: number;
  status?: string;
  validation: "pending" | "passed";
  code?: string;
  request_id?: string;
  claims?: number;
  provider_calls?: Trace[];
  details?: object;
}
class VerificationError extends Error {}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new VerificationError(message);
}

function elapsed(since: number) {
  return Math.round(performance.now() - since);
}

function errorCode(value: unknown): string | undefined {
  return typeof value === "string" && /^[A-Z_]{1,60}$/.test(value) ? value : undefined;
}

function deployments(mode: Mode) {
  if (mode === "mock") return {};
  const missing = ["AGENTARTS_TEXTBOOK_URL", "AGENTARTS_TEXTBOOK_AUTH_VALUE",
    "AGENTARTS_RESUME_URL", "AGENTARTS_RESUME_AUTH_VALUE"].filter((key) => !process.env[key]);
  check(missing.length === 0, `真实联调缺少 ${missing.join("、")}`);
  const label: Partial<Record<Workflow, string>> = {};
  for (const [suffix, workflow] of [["TEXTBOOK", "textbook_plan"], ["RESUME", "resume_branch"]] as const) {
    const urlKey = `AGENTARTS_${suffix}_URL`;
    let url: URL;
    try {
      url = new URL(process.env[urlKey]!);
    } catch {
      throw new VerificationError(`${urlKey} 不是有效的 HTTPS 地址`);
    }
    check(url.protocol === "https:", `${urlKey} 需要 HTTPS`);
    const runtime = url.pathname.match(/\/runtimes\/([a-z0-9-]+)\/invocations\/?$/)?.[1];
    if (runtime) label[workflow] = runtime;
  }
  return label;
}

async function verify(mode: Mode, connectionString: string, receipts: Receipt[]) {
  const admin = new pg.Pool({ connectionString, connectionTimeoutMillis: 5_000 });
  const schema = "cube_demo_" + randomUUID().replaceAll("-", "");
  const pool = new pg.Pool({ connectionString, connectionTimeoutMillis: 5_000, options: "-c search_path=" + schema });
  const learner = "demo_verify";
  const stop = new AbortController();
  let created = false;
  let app: FastifyInstance | undefined;
  let service: ReturnType<typeof runServices> | undefined;
  const traces = new Map<string, Trace[]>();
  const workerErrors: string[] = [];
  const observe = <T extends { request_id: string }>(call: (request: T) => Promise<unknown>) =>
    async (request: T) => {
      const started = performance.now();
      let status: Trace["status"] = "error";
      try {
        const value = await call(request);
        status = "response";
        return value;
      } finally {
        const previous = traces.get(request.request_id) ?? [];
        traces.set(request.request_id, [...previous, { elapsed_ms: elapsed(started), status }]);
      }
    };

  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    await migrate(pool);
    await seed(pool, learner);
    const providers = configureWorkers({
      ...process.env, WORKFLOW_MODE: mode, TEXTBOOK_WORKFLOW_MODE: mode,
      GOAL_PROVIDER_URL: undefined, TEACHER_PROVIDER_URL: undefined, KEEPER_PROVIDER_URL: undefined,
    });
    app = buildApp(pool, learner);
    const base = (await app.listen({ host: "127.0.0.1", port: 0 })) + "/api/v1";
    service = runServices(pool, {
      ...providers, resume: observe(providers.resume), textbook: observe(providers.textbook),
    }, stop.signal, (_error, lane) => workerErrors.push(lane));

    async function api<T>(method: "GET" | "POST", path: string, status: number, body?: object, key: string = randomUUID()) {
      const form = body instanceof FormData;
      const response = await fetch(base + path, {
        method, signal: AbortSignal.timeout(5_000),
        headers: method === "GET" ? undefined : {
          "idempotency-key": key, ...(form ? {} : { "content-type": "application/json" }),
        },
        body: form ? body : body === undefined ? undefined : JSON.stringify(body),
      });
      const payload: unknown = await response.json();
      const code = isObject(payload) && isObject(payload.error) ? errorCode(payload.error.code) : undefined;
      check(response.status === status && isObject(payload) && "data" in payload,
        `${method} ${path} 返回 HTTP ${response.status}${code ? " " + code : ""}，预期 ${status}`);
      return payload.data as T;
    }
    const get = <T>(path: string) => api<T>("GET", path, 200);
    const post = <T>(path: string, status: number, body: object, key?: string) => api<T>("POST", path, status, body, key);

    async function terminal(scenario: string, workflow: Workflow, id: string, started: number) {
      const receipt: Receipt = { scenario, workflow, job_id: id, elapsed_ms: 0, validation: "pending" };
      receipts.push(receipt);
      let job = await get<Job>("/jobs/" + id);
      while (job.status === "running" || job.status === "queued") {
        check(elapsed(started) < 45_000, `${scenario} 等待任务超时`);
        await sleep(100);
        job = await get<Job>("/jobs/" + id);
      }
      const { rows: [snapshot] } = await pool.query<{ request_id: string; attempts: number }>(
        "SELECT input->>'request_id' AS request_id, attempts FROM jobs WHERE learner_id = $1 AND id = $2",
        [learner, id],
      );
      Object.assign(receipt, {
        status: job.status, code: errorCode(job.error?.code), request_id: snapshot.request_id,
        claims: snapshot.attempts, provider_calls: traces.get(snapshot.request_id) ?? [],
        elapsed_ms: elapsed(started),
      });
      return { job, receipt };
    }

    const goal = fixture.textbook_flow.graph.goal;
    const { graph } = await post<{ graph: { id: string } }>("/graphs", 201, {
      mode: "textbook", title: "Cube.Cute 教材联调", goal,
    });
    const graphPath = "/graphs/" + graph.id;
    const graphView = "/workspace?graph_id=" + graph.id;
    const sections = textSections(miniTextbook, true);
    const sectionIds = sections.map(({ section_id }) => section_id);
    const removed = sections.find(({ title }) => title === "缓存与 TTL");
    check(removed?.line_start && removed.line_end, "短教材中的 TTL 小节缺少行定位");
    const partial = miniTextbook.split(/\r?\n/);
    partial.splice(removed.line_start - 1, removed.line_end - removed.line_start + 1);

    async function upload(text: string) {
      const form = new FormData();
      form.append("file", new Blob([text], { type: "text/markdown" }), "network-mini-textbook.md");
      return (await post<{ source_ref: Ref }>(graphPath + "/sources", 201, form)).source_ref;
    }

    const incomplete = await upload(partial.join("\n"));
    const missingStart = performance.now();
    const plan = await post<Job>(graphPath + "/plans", 202, {
      intent: "full", source_refs: [incomplete], scope: { kind: "all", section_ids: sectionIds },
    });
    const missing = await terminal("教材缺节", "textbook_plan", plan.id, missingStart);
    check(missing.job.status === "needs_source" && missing.job.error?.code === "NEEDS_SOURCE" &&
      missing.job.error.details?.issues?.some(({ section_id }) => section_id === removed.section_id) &&
      missing.receipt.provider_calls?.length === 0, "缺节应在工作流调用前明确报出");
    check((await get<{ routes: StudyRoute[] }>(graphView)).routes.length === 0, "缺节时不应发布路线");
    missing.receipt.validation = "passed";
    missing.receipt.details = { missing_section: removed.section_id };

    const complete = await upload(miniTextbook);
    const planStart = performance.now();
    const retried = await post<Job>(`/jobs/${plan.id}/retry`, 202, { source_refs: [complete] });
    const published = await terminal("补件后编排发布", "textbook_plan", retried.id, planStart);
    check(retried.id !== plan.id && published.job.status === "succeeded" &&
      published.job.result?.kind === "published_routes" && published.receipt.provider_calls?.length === 1,
    "补件后应创建新任务并发布路线");
    const workspace = await get<{ focus: Focus; routes: StudyRoute[] }>(graphView);
    const full = workspace.routes.find(({ kind }) => kind === "full");
    const core = workspace.routes.find(({ kind }) => kind === "core");
    check(full && core && full.node_ids.length >= 2, "发布后应有全书、核心路线和多个可学节点");
    const nodes = await Promise.all(full.node_ids.map(async (nodeId) =>
      (await get<{ node: StudyNode }>(graphView + "&node_id=" + nodeId)).node));
    const home = nodes.find(({ source_refs }) => source_refs.some((ref) => ref.locator?.section === "DNS 查询和记录"));
    const other = nodes.find(({ id, source_refs }) =>
      id !== home?.id && source_refs.some((ref) => ref.locator?.section === removed.title));
    check(home && other, "演示需要可分别浏览的 DNS 和 TTL 节点");
    const materialRef = other.source_refs.find((ref) => ref.locator?.section === removed.title)!;
    const locator = materialRef.locator!;
    const sourceQuery = new URLSearchParams({ kind: "source", id: materialRef.id, revision: String(materialRef.revision) });
    for (const [key, value] of Object.entries(locator)) sourceQuery.set(key, String(value));
    const source = await get<{ excerpt_md: string; attachment_path: string }>("/refs?" + sourceQuery);
    check(source.excerpt_md.includes("TTL") && source.attachment_path &&
      (await (await fetch(new URL(source.attachment_path, base), { signal: AbortSignal.timeout(5_000) })).text()) === miniTextbook,
    "节点出处应回到上传的原件和对应小节");
    published.receipt.validation = "passed";
    published.receipt.details = { retry_of: plan.id, route_ids: [full.id, core.id], source_ref: materialRef };

    let focus = (await post<{ focus: Focus }>("/focus/start", 200, {
      node_id: home.id, expected_focus_revision: workspace.focus.revision,
    })).focus;
    const original = fixture.workflows.resume_branch;
    let previousReply: string | undefined;
    for (const [scenario, lesson] of [["到期前", original], ["到期后", original.alternate]] as const) {
      const browsed = await get<{ focus: Focus; node: StudyNode }>(graphView + "&node_id=" + other.id);
      check(browsed.focus.node_id === home.id && browsed.node.id === other.id, "浏览 B 必须保留 A 为焦点");
      const question = await post<{ record_ref: Ref }>("/teacher/messages", 202, {
        message_md: lesson.request.input.origin_question.body_md,
        refs: [versionRef("node", other), materialRef], expected_focus_revision: focus.revision,
      });
      const origin = await get<StudyRecord>(
        `/refs?kind=record&id=${question.record_ref.id}&revision=${question.record_ref.revision}`,
      );
      check(origin.node_id === home.id, "问题应记在浏览 B 时的原焦点节点");
      const checkpoint: Checkpoint = { section_id: "example_update", record_ref: question.record_ref };
      const opened = await post<{ branch: { id: string }; focus: Focus }>("/branches", 201, {
        expected_focus_revision: focus.revision, title: "TTL 续学联调", question_md: origin.body_md,
        origin_refs: [question.record_ref], checkpoint,
      });
      const recordText = lesson.request.input.branch_records[0].body_md;
      const branch = await post<{ record_ref: Ref }>(`/nodes/${opened.branch.id}/records`, 201, {
        kind: "explanation", body_md: recordText, action: "save",
        refs: [materialRef], expected_focus_revision: opened.focus.revision,
      });
      type Returned = { focus: Focus; return_event_id: string; job_id: string };
      const path = `/branches/${opened.branch.id}/return`;
      const body = { expected_focus_revision: opened.focus.revision };
      const key = randomUUID();
      const started = performance.now();
      const [returned, replayed] = await Promise.all([
        post<Returned>(path, 202, body, key), post<Returned>(path, 202, body, key),
      ]);
      check(returned.job_id === replayed.job_id && returned.return_event_id === replayed.return_event_id &&
        returned.focus.node_id === home.id && returned.focus.checkpoint.record_ref?.id === question.record_ref.id &&
        returned.focus.checkpoint.section_id === checkpoint.section_id, "支线返回应恢复 A 断点并重放同一事件");
      focus = returned.focus;
      const resumed = await terminal(scenario, "resume_branch", returned.job_id, started);
      const answerRef = resumed.job.result?.record_ref;
      const ref = branch.record_ref;
      check(resumed.job.status === "succeeded" && answerRef && resumed.receipt.provider_calls?.length === 1 &&
        resumed.job.result?.used_refs?.some((used) => used.kind === "record" && used.id === ref.id && used.revision === ref.revision),
      "续学应写入答复并引用此次支线成果的确切版本");
      const [answer, originalRecord] = await Promise.all([
        get<StudyRecord>(`/refs?kind=record&id=${answerRef.id}&revision=${answerRef.revision}`),
        get<StudyRecord>(`/refs?kind=record&id=${ref.id}&revision=${ref.revision}`),
      ]);
      check(answer.node_id === home.id && originalRecord.body_md === recordText, "应能回查原成果与 A 的续学答复");
      if (mode === "mock") check(answer.body_md === lesson.expected.result.reply_md, "mock 续学答复应匹配固定样例");
      const reply = answer.body_md.trim();
      check(reply && reply !== previousReply, "两份支线成果应有非空且不同的续学答复");
      previousReply = reply;
      resumed.receipt.validation = "passed";
      resumed.receipt.details = { return_event_id: returned.return_event_id, used_record_ref: ref, answer_ref: answerRef,
        synthetic_reply_md: answer.body_md, idempotent_replay: true };
    }
    check(workerErrors.length === 0, "后台 worker 发生异常");
  } finally {
    stop.abort();
    try {
      await app?.close();
      await service;
    } finally {
      try {
        await pool.end();
      } finally {
        try {
          if (created) await admin.query(`DROP SCHEMA "${schema}" CASCADE`);
        } finally {
          await admin.end();
        }
      }
    }
  }
}

const args = process.argv.slice(2);
const mode: Mode = args.includes("--agentarts") ? "agentarts" : "mock";
const started = performance.now();
const receipts: Receipt[] = [];
const report: { mode: Mode; started_at: string; deployments?: object; result?: string; elapsed_ms?: number; error?: string } = {
  mode, started_at: new Date().toISOString(),
};
try {
  check(args.length === 0 || (args.length === 1 && mode === "agentarts"), "用法为 verify:demo 或 verify:demo -- --agentarts");
  report.deployments = deployments(mode);
  const connectionString = process.env.TEST_DATABASE_URL;
  check(connectionString, "请设置 TEST_DATABASE_URL 为允许创建临时 schema 的 PostgreSQL 测试数据库");
  await verify(mode, connectionString, receipts);
  report.result = "passed";
} catch (error) {
  report.result = "failed";
  report.error = error instanceof VerificationError ? error.message : "联调环境或 API 发生异常，请检查本地测试数据库和服务配置";
  process.exitCode = 1;
} finally {
  report.elapsed_ms = elapsed(started);
  console.log(JSON.stringify({ ...report, cases: receipts }, null, 2));
}
