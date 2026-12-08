import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import { checkRefs, getFocus, requireNode, transaction, writeFocus } from "./db.ts";
import { ApiError, isObject } from "./model.ts";
import type { Focus, Ref, StudyNode } from "./model.ts";
import { enqueueOperation } from "./operations.ts";

export interface ExamPreview {
  duration_seconds: number;
  allowed_materials: Ref[];
  objectives: StudyNode["objectives"];
  rules_md: string;
}

export interface ExamItem {
  id: string;
  revision: number;
  prompt_md: string;
  objective_ids: string[];
  source_refs: Ref[];
  solution_md: string;
}

interface ExamItemState {
  item_id: string;
  item_revision: number;
  disposition: "keep" | "erratum" | "void";
  reason_md: string;
  prompt_md: string | null;
  published_at: Date;
}

interface Definition {
  graph_id: string;
  node_id: string;
  preview_revision: number;
  question_set_revision: number;
  preview: ExamPreview;
  items: ExamItem[];
}

interface Answer {
  item_id: string;
  item_revision: number;
  revision: number;
  body_md: string;
  saved_at: Date;
}

interface Attempt extends Definition {
  id: string;
  started_at: Date;
  deadline_at: Date;
  status: "active" | "submitted" | "expired";
  submitted_at: Date | null;
  official_answers: Answer[] | null;
}

export interface ExamAccess {
  id: string;
  graph_id: string;
  node_id: string;
  preview_revision: number;
  preview: ExamPreview;
}

async function serverTime(client: PoolClient): Promise<Date> {
  const { rows } = await client.query<{ time: Date }>("SELECT date_trunc('milliseconds', clock_timestamp()) AS time");
  return rows[0].time;
}

export async function activeExam(client: PoolClient, learner: string): Promise<ExamAccess | undefined> {
  const { rows } = await client.query<ExamAccess>(
    "SELECT id, graph_id, node_id, preview_revision, preview FROM exam_attempts WHERE learner_id = $1 AND status = 'active'",
    [learner],
  );
  return rows[0];
}

export function requireExamAccess(
  active: ExamAccess | undefined, method: string, route: string, rawParams: unknown, rawQuery: unknown,
): void {
  if (!active) return;
  const params = isObject(rawParams) ? rawParams : {};
  const query = isObject(rawQuery) ? rawQuery : {};
  const read = method === "GET" || method === "HEAD";
  if (read && route === "/api/v1/workspace" &&
    (!query.graph_id || query.graph_id === active.graph_id) && (!query.node_id || query.node_id === active.node_id)) return;
  if (read && route === "/api/v1/exams/:id/preview" && params.id === active.node_id) return;
  if (method === "POST" && route === "/api/v1/exams/:id/start" && params.id === active.node_id) return;
  if (params.id === active.id && (
    (read && route === "/api/v1/attempts/:id") ||
    (method === "PUT" && route === "/api/v1/attempts/:id/answers/:item_id") ||
    (method === "POST" && (route === "/api/v1/attempts/:id/submit" || route === "/api/v1/attempts/:id/reports"))
  )) return;
  if (method === "POST" && route === "/api/v1/teacher/messages") return;
  if (read && route === "/api/v1/refs/file" && active.preview.allowed_materials.some((ref) =>
    ref.kind === "source" && !ref.locator && ref.id === query.id && String(ref.revision) === query.revision)) return;
  if (read && route === "/api/v1/refs" && query.kind === "source" &&
    active.preview.allowed_materials.some((ref) => ref.kind === "source" &&
      ref.id === query.id && String(ref.revision) === query.revision && locatorMatches(ref.locator, query))) return;
  throw new ApiError(409, "EXAM_LOCKED", "计时自测中，只可使用本场允许的操作和资料", { attempt_id: active.id });
}

function locatorMatches(locator: Ref["locator"], query: Record<string, unknown>): boolean {
  if (!locator) return true;
  return Object.entries(locator).every(([key, value]) => query[key] === undefined || String(value) === String(query[key]));
}

function attemptState(row: Attempt) {
  const { id, node_id, graph_id, preview_revision, question_set_revision, status, started_at, deadline_at, submitted_at } = row;
  return { id, node_id, graph_id, preview_revision, question_set_revision, status, started_at, deadline_at, submitted_at };
}

async function requireAttempt(client: PoolClient, learner: string, id: string, lock = false): Promise<Attempt> {
  const { rows } = await client.query<Attempt>(
    "SELECT * FROM exam_attempts WHERE learner_id = $1 AND id = $2" + (lock ? " FOR UPDATE" : ""),
    [learner, id],
  );
  if (!rows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该自测场次");
  return rows[0];
}

export async function previewExam(client: PoolClient, learner: string, nodeId: string) {
  const active = await activeExam(client, learner);
  if (active?.node_id === nodeId) {
    return { ...active.preview, preview_revision: active.preview_revision, attempt_id: active.id };
  }
  const { rows } = await client.query<{ preview: ExamPreview; preview_revision: number }>(
    `SELECT preview, preview_revision FROM exam_definitions WHERE learner_id = $1 AND node_id = $2
     ORDER BY preview_revision DESC LIMIT 1`,
    [learner, nodeId],
  );
  if (!rows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该自测预览");
  return { ...rows[0].preview, preview_revision: rows[0].preview_revision };
}

export async function startExam(
  client: PoolClient, learner: string, nodeId: string, previewRevision: number, focusRevision: number | null,
) {
  const current = await getFocus(client, learner, true);
  const existing = await activeExam(client, learner);
  if (existing) {
    const row = await requireAttempt(client, learner, existing.id);
    if (row.node_id === nodeId && row.preview_revision === previewRevision) return { id: row.id };
    throw new ApiError(409, "EXAM_LOCKED", "已有进行中的计时自测", { attempt_id: row.id });
  }
  if (current?.lock) throw new ApiError(409, "EXAM_LOCKED", "自测焦点仍锁定");
  if ((current?.revision ?? null) !== focusRevision) {
    throw new ApiError(409, "FOCUS_CHANGED", "学习焦点已变化", { focus: current });
  }
  const { rows } = await client.query<Definition>(
    `SELECT * FROM exam_definitions WHERE learner_id = $1 AND node_id = $2
     ORDER BY preview_revision DESC LIMIT 1`,
    [learner, nodeId],
  );
  const definition = rows[0];
  if (!definition) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该自测");
  if (definition.preview_revision !== previewRevision) {
    throw new ApiError(409, "REVISION_CONFLICT", "自测规则已经更新", { preview_revision: definition.preview_revision });
  }
  if (definition.preview.allowed_materials.some((ref) => ref.kind !== "source")) {
    throw new ApiError(422, "INVALID_INPUT", "自测资料只能授权来源版本");
  }
  await checkRefs(client, learner, definition.preview.allowed_materials);
  const id = randomUUID();
  const started = await serverTime(client);
  const deadline = new Date(started.getTime() + definition.preview.duration_seconds * 1_000);
  await client.query(
    `INSERT INTO exam_attempts
       (id, learner_id, graph_id, node_id, preview_revision, question_set_revision, preview, items, started_at, deadline_at, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'active')`,
    [id, learner, definition.graph_id, nodeId, previewRevision, definition.question_set_revision,
      definition.preview, JSON.stringify(definition.items), started, deadline],
  );
  await writeFocus(client, learner, {
    graph_id: definition.graph_id, node_id: nodeId, revision: (current?.revision ?? 0) + 1,
    checkpoint: { section_id: "attempt" }, lock: { kind: "exam", attempt_id: id },
  });
  await enqueueExamChecks(client, learner, id, definition.items);
  return { id };
}

async function queueExamCheck(
  client: PoolClient,
  learner: string,
  attemptId: string,
  graphId: string,
  nodeId: string,
  item: ExamItem,
  report?: { id: string; concern_md: string },
) {
  return await enqueueOperation(client, learner, graphId, nodeId, {
    role: "teacher",
    operation: "exam_check",
    allowed_refs: [],
    exam_attempt_id: attemptId,
    exam_item_id: item.id,
    exam_item_revision: item.revision,
    exam_report_id: report?.id,
    request: {
      item: {
        id: item.id, revision: item.revision, prompt_md: item.prompt_md,
        objective_ids: item.objective_ids, source_refs: item.source_refs,
      },
      report: report ? { id: report.id, concern_md: report.concern_md } : null,
    },
  });
}

export async function enqueueExamChecks(
  client: PoolClient, learner: string, attemptId: string, items: ExamItem[],
) {
  const { rows } = await client.query<{ graph_id: string; node_id: string }>(
    "SELECT graph_id, node_id FROM exam_attempts WHERE learner_id = $1 AND id = $2",
    [learner, attemptId],
  );
  const attempt = rows[0];
  if (!attempt) throw new ApiError(404, "REF_UNAVAILABLE", "找不到自测场次");
  for (const item of items) {
    const jobId = await queueExamCheck(client, learner, attemptId, attempt.graph_id, attempt.node_id, item);
    await client.query(
      `INSERT INTO exam_check_queue (id, attempt_id, item_id, item_revision, job_id)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (attempt_id, item_id, item_revision) DO UPDATE SET
         status = 'queued', job_id = excluded.job_id, priority = 0, updated_at = now()`,
      [randomUUID(), attemptId, item.id, item.revision, jobId],
    );
  }
}

async function latestAnswers(client: PoolClient, id: string, before?: Date): Promise<Answer[]> {
  const { rows } = await client.query<Answer>(
    `SELECT DISTINCT ON (item_id) item_id, item_revision, revision, body_md, saved_at
     FROM exam_answer_revisions WHERE attempt_id = $1 AND ($2::timestamptz IS NULL OR saved_at <= $2)
     ORDER BY item_id, revision DESC`,
    [id, before ?? null],
  );
  return rows;
}

function requireItem(row: Attempt, id: string): ExamItem {
  const item = row.items.find((entry) => entry.id === id);
  if (!item) throw new ApiError(404, "REF_UNAVAILABLE", "该题不在本场自测");
  return item;
}

function requireOpen(row: Attempt, time: Date) {
  if (row.status !== "active" || time >= row.deadline_at) {
    throw new ApiError(409, "ATTEMPT_CLOSED", "自测场次已结束", { attempt_id: row.id });
  }
}

async function currentItemState(client: PoolClient, attemptId: string, itemId: string): Promise<ExamItemState | undefined> {
  const { rows } = await client.query<ExamItemState>(
    `SELECT item_id, item_revision, disposition, reason_md, prompt_md, published_at
     FROM exam_item_states WHERE attempt_id = $1 AND item_id = $2
     ORDER BY published_at DESC, item_revision DESC LIMIT 1`,
    [attemptId, itemId],
  );
  return rows[0];
}

export async function saveAnswer(
  client: PoolClient, learner: string, attemptId: string, itemId: string, body: string, baseRevision: number | null,
) {
  const row = await requireAttempt(client, learner, attemptId, true);
  requireOpen(row, await serverTime(client));
  const item = requireItem(row, itemId);
  const state = await currentItemState(client, row.id, itemId);
  if (state?.disposition === "void") {
    throw new ApiError(409, "ATTEMPT_CLOSED", "该题已作废，不再接受作答", { item_id: itemId });
  }
  const { rows } = await client.query<Answer>(
    `SELECT item_id, item_revision, revision, body_md, saved_at FROM exam_answer_revisions
     WHERE attempt_id = $1 AND item_id = $2 ORDER BY revision DESC LIMIT 1`, [attemptId, itemId],
  );
  const previous = rows[0];
  if ((previous?.revision ?? null) !== baseRevision) {
    throw new ApiError(409, "REVISION_CONFLICT", "该题已有更新的作答版本", { answer: previous });
  }
  const time = await serverTime(client);
  requireOpen(row, time);
  const revision = (previous?.revision ?? 0) + 1;
  await client.query(
    `INSERT INTO exam_answer_revisions (attempt_id, item_id, revision, item_revision, body_md, saved_at)
     VALUES ($1, $2, $3, $4, $5, $6)`, [attemptId, itemId, revision, item.revision, body, time],
  );
  return { item_id: itemId, item_revision: item.revision, revision, body_md: body, saved_at: time };
}

export async function reportExamItem(client: PoolClient, learner: string, id: string, itemId: string, concern: string) {
  const row = await requireAttempt(client, learner, id, true);
  requireOpen(row, await serverTime(client));
  const item = requireItem(row, itemId);
  const reportId = randomUUID();
  const time = await serverTime(client);
  requireOpen(row, time);
  await client.query(
    `INSERT INTO exam_reports (id, attempt_id, item_id, item_revision, concern_md, reported_at)
     VALUES ($1, $2, $3, $4, $5, $6)`, [reportId, id, itemId, item.revision, concern, time],
  );
  const { rows: queueRows } = await client.query<{ id: string; status: string; job_id: string }>(
    `SELECT id, status, job_id FROM exam_check_queue
     WHERE attempt_id = $1 AND item_id = $2 AND item_revision = $3 FOR UPDATE`,
    [id, itemId, item.revision],
  );
  let jobId = queueRows[0]?.job_id;
  if (queueRows[0]?.status === "queued") {
    await client.query(
      `UPDATE jobs SET input = input || jsonb_build_object(
         'exam_report_id', $2::text,
         'request', input->'request' || jsonb_build_object(
           'report', jsonb_build_object('id', $2::text, 'concern_md', $3::text)
         )
       ), updated_at = now()
       WHERE id = $1 AND learner_id = $4 AND status = 'queued'`,
      [jobId, reportId, concern, learner],
    );
    await client.query(
      "UPDATE exam_check_queue SET report_id = $2, priority = 100, updated_at = now() WHERE id = $1",
      [queueRows[0].id, reportId],
    );
  } else {
    jobId = await queueExamCheck(client, learner, id, row.graph_id, row.node_id, item, {
      id: reportId, concern_md: concern,
    });
    if (queueRows[0]) {
      await client.query(
        `UPDATE exam_check_queue SET status = 'queued', job_id = $2, report_id = $3, priority = 100, updated_at = now()
         WHERE id = $1`,
        [queueRows[0].id, jobId, reportId],
      );
    } else {
      await client.query(
        `INSERT INTO exam_check_queue (id, attempt_id, item_id, item_revision, report_id, priority, job_id)
         VALUES ($1, $2, $3, $4, $5, 100, $6)`,
        [randomUUID(), id, itemId, item.revision, reportId, jobId],
      );
    }
  }
  return { report_id: reportId, item_id: itemId, status: "received", job_id: jobId };
}

async function finalize(client: PoolClient, learner: string, row: Attempt, now: Date, focus: Focus | null) {
  if (row.status !== "active") return;
  const expired = now >= row.deadline_at;
  const time = expired ? row.deadline_at : now;
  const answers = await latestAnswers(client, row.id, time);
  await client.query(
    `UPDATE exam_attempts SET status = $2, submitted_at = $3, official_answers = $4 WHERE id = $1`,
    [row.id, expired ? "expired" : "submitted", time, JSON.stringify(answers)],
  );
  if (focus?.lock?.attempt_id === row.id) {
    await writeFocus(client, learner, {
      ...focus, revision: focus.revision + 1, checkpoint: { section_id: "exam_review" }, lock: null,
    });
  }
}

export async function submitExam(client: PoolClient, learner: string, id: string) {
  const focus = await getFocus(client, learner, true);
  const row = await requireAttempt(client, learner, id, true);
  await finalize(client, learner, row, await serverTime(client), focus);
  return { id };
}

export async function examView(client: PoolClient, learner: string, id: string) {
  const active = await activeExam(client, learner);
  if (active && active.id !== id) {
    throw new ApiError(409, "EXAM_LOCKED", "计时中无法读取其他自测场次", { attempt_id: active.id });
  }
  const row = await requireAttempt(client, learner, id);
  const { rows: states } = await client.query<ExamItemState>(
    `SELECT item_id, item_revision, disposition, reason_md, prompt_md, published_at
     FROM exam_item_states WHERE attempt_id = $1 ORDER BY published_at, item_id, item_revision`,
    [row.id],
  );
  const latestStates = new Map<string, ExamItemState>();
  for (const state of states) latestStates.set(state.item_id, state);
  const items = row.items.map(({ id: itemId, revision, prompt_md, objective_ids }) => {
    const state = latestStates.get(itemId);
    return {
      id: itemId, revision, objective_ids,
      prompt_md: state?.disposition === "erratum" && state.prompt_md ? state.prompt_md : prompt_md,
      disposition: state?.disposition ?? "keep",
      ...(state ? { reason_md: state.reason_md, published_at: state.published_at } : {}),
      answerable: state?.disposition !== "void",
    };
  });
  const common = {
    attempt: attemptState(row), items, server_time: await serverTime(client), deadline_at: row.deadline_at,
    focus: await getFocus(client, learner), rules_md: row.preview.rules_md, allowed_materials: row.preview.allowed_materials,
  };
  if (row.status === "active") return { ...common, answers: await latestAnswers(client, row.id) };
  return {
    ...common, official_answers: row.official_answers,
    review: {
      items: row.items.map(({ id: itemId, revision, solution_md }) => ({ id: itemId, revision, solution_md })),
      timeline: states,
    },
  };
}

export async function requestExamReview(
  client: PoolClient,
  learner: string,
  attemptId: string,
  expectedFocusRevision: number,
  message?: string,
  refs: Ref[] = [],
) {
  const row = await requireAttempt(client, learner, attemptId, true);
  if (row.status === "active") throw new ApiError(409, "ATTEMPT_CLOSED", "交卷后才能开始复盘");
  const focus = await getFocus(client, learner, true);
  if (!focus || focus.node_id !== row.node_id || focus.lock) {
    throw new ApiError(409, "FOCUS_CHANGED", "复盘时焦点应保持在自测节点", { focus });
  }
  if (focus.revision !== expectedFocusRevision) {
    throw new ApiError(409, "FOCUS_CHANGED", "学习焦点已变化", { focus });
  }
  await checkRefs(client, learner, refs);
  const { rows: existing } = await client.query<{ record_id: string; record_revision: number }>(
    "SELECT record_id, record_revision FROM exam_reviews WHERE attempt_id = $1 ORDER BY created_at DESC LIMIT 1",
    [attemptId],
  );
  if (existing[0]) {
    return {
      existing: true,
      record_ref: { kind: "record" as const, id: existing[0].record_id, revision: existing[0].record_revision },
    };
  }
  const { rows: states } = await client.query<ExamItemState>(
    `SELECT item_id, item_revision, disposition, reason_md, prompt_md, published_at
     FROM exam_item_states WHERE attempt_id = $1 ORDER BY published_at, item_id, item_revision`,
    [attemptId],
  );
  const node = await requireNode(client, learner, row.node_id);
  const nodeRef = { kind: "node" as const, id: node.id, revision: node.revision };
  const allowed = [...new Map([nodeRef, ...refs].map((ref) => [JSON.stringify(ref), ref])).values()];
  const jobId = await enqueueOperation(client, learner, row.graph_id, row.node_id, {
    role: "teacher",
    operation: "exam_review",
    focus,
    focus_node: node,
    node_id: row.node_id,
    exam_attempt_id: attemptId,
    allowed_refs: allowed,
    request: {
      focus,
      focus_node: node,
      message_md: message ?? "",
      explicit_refs: refs,
      attempt: attemptState(row),
      items: row.items,
      official_answers: row.official_answers,
      errata_timeline: states,
    },
  });
  return { existing: false, job_id: jobId };
}

export async function examWorkspace(client: PoolClient, learner: string, access: ExamAccess) {
  const node = await requireNode(client, learner, access.node_id);
  return {
    focus: await getFocus(client, learner),
    graphs: [], node: { id: node.id, graph_id: node.graph_id, title: node.title, kind: "exam" },
    nodes: [], routes: [], jobs: [], candidates: [], milestones: [], completions: [], route_progress: [],
    attempt_id: access.id,
  };
}

export async function examRulesReply(client: PoolClient, learner: string, access: ExamAccess, expectedRevision: number) {
  const focus = await getFocus(client, learner);
  if (focus?.revision !== expectedRevision) throw new ApiError(409, "FOCUS_CHANGED", "自测焦点已变化", { focus });
  return {
    mode: "exam_rules", attempt_id: access.id,
    reply_md: "请按本场规则独立完成作答。交卷后可以回看题目和解析。\n\n" + access.preview.rules_md,
  };
}

async function expireAttempt(pool: Pool, learner: string, id: string): Promise<void> {
  await transaction(pool, async (client) => {
    const focus = await getFocus(client, learner, true);
    const row = await requireAttempt(client, learner, id, true);
    const time = await serverTime(client);
    if (row.status === "active" && time >= row.deadline_at) await finalize(client, learner, row, time, focus);
  });
}

export async function catchUpExam(pool: Pool, learner: string): Promise<void> {
  const { rows } = await pool.query<{ id: string }>(
    "SELECT id FROM exam_attempts WHERE learner_id = $1 AND status = 'active' AND deadline_at <= clock_timestamp()",
    [learner],
  );
  if (rows[0]) await expireAttempt(pool, learner, rows[0].id);
}

export async function expireDueExams(pool: Pool): Promise<number> {
  const { rows } = await pool.query<{ id: string; learner_id: string }>(
    `SELECT id, learner_id FROM exam_attempts WHERE status = 'active' AND deadline_at <= clock_timestamp()
     ORDER BY deadline_at, id LIMIT 32`,
  );
  for (const row of rows) await expireAttempt(pool, row.learner_id, row.id);
  return rows.length;
}

export async function runExamClock(pool: Pool, signal: AbortSignal, report: (error: unknown) => void) {
  while (!signal.aborted) {
    try {
      if (await expireDueExams(pool) === 32) continue;
    } catch (error) {
      report(error);
    }
    await sleep(300, undefined, { signal }).catch(() => {});
  }
}
