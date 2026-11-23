import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import { checkRefs, putVersion, transaction } from "./db.ts";
import { mockGoal, parseGoalPlan } from "./goal-provider.ts";
import type { GoalPlan, GoalProvider } from "./goal-provider.ts";
import { mockKeeper, parseKeeperSuggestions, retractRelated, saveRelated } from "./keeper.ts";
import type { KeeperProvider } from "./keeper.ts";
import { finishLimitedStudy, planLimitedStudy } from "./limited-study.ts";
import type { LimitedStudy } from "./limited-study.ts";
import { ApiError, canonicalJson, versionRef } from "./model.ts";
import type { GoalJobInput, GoalRequest, JobInput, JobKind, KeeperInput, MergeJobInput, Ref, RelatedDraft, ResumeRequest, StudyRecord, TeacherInput, TextbookJobInput, TextbookRequest } from "./model.ts";
import { parseTextbookResponse } from "./plan-validation.ts";
import type { TextbookPlan } from "./plan-validation.ts";
import { completeTextbookPlan } from "./route-proposals.ts";
import { publishFeedback } from "./study-feedback.ts";
import { createGoalInput, goalPlanJob, prepareGoal, publishGoal } from "./study-goals.ts";
import { createMergeInput, publishMerge } from "./study-merge.ts";
import type { MergeInput } from "./study-merge.ts";
import { mockTeacher, parseTeacherAnswer } from "./teacher-provider.ts";
import type { TeacherAnswer, TeacherProvider } from "./teacher-provider.ts";
import { createPlanInput, preparePlan } from "./textbook.ts";
import type { PlanInput } from "./textbook.ts";
import { mockTextbook, parseResumeResponse } from "./workflows.ts";
import type { ResumeProvider, TextbookProvider } from "./workflows.ts";

export const publicJobColumns = "id, kind, status, stage, result, error, updated_at";

interface ClaimedJob {
  id: string;
  learner_id: string;
  graph_id: string;
  node_id: string | null;
  kind: JobKind;
  input: JobInput;
  lease_token: string;
}

const maxClaims = 3;
type WorkerLane = "all" | "learning" | "keeper";
interface WorkerOptions {
  keeper?: KeeperProvider;
  lane?: WorkerLane;
}

export async function enqueue(
  client: PoolClient, learner: string, kind: JobKind, scope: { graph_id: string; node_id: string | null }, input: JobInput,
) {
  const id = randomUUID();
  await client.query(
    "INSERT INTO jobs (id, learner_id, graph_id, node_id, kind, input) VALUES ($1, $2, $3, $4, $5, $6)",
    [id, learner, scope.graph_id, scope.node_id, kind, input],
  );
  return id;
}

export async function getJob(client: PoolClient, learner: string, id: string) {
  const { rows } = await client.query(
    `SELECT ${publicJobColumns} FROM jobs WHERE learner_id = $1 AND id = $2`,
    [learner, id],
  );
  if (!rows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该任务");
  return rows[0];
}

export async function enqueueTextbook(client: PoolClient, learner: string, graphId: string, input: PlanInput) {
  const snapshot = await createPlanInput(client, learner, graphId, input);
  const id = await enqueue(client, learner, "textbook_plan", { graph_id: graphId, node_id: null }, snapshot);
  return getJob(client, learner, id);
}

export async function enqueueGoal(client: PoolClient, learner: string, graphId: string, refs: Ref[]) {
  const input = await createGoalInput(client, learner, graphId, refs);
  const prepared = await goalPlanJob(client, learner, graphId);
  if (prepared) {
    const { rows } = await client.query<{ input: GoalJobInput }>("SELECT input FROM jobs WHERE id = $1", [prepared]);
    if (canonicalJson(rows[0]?.input.source_refs) !== canonicalJson(refs)) {
      throw new ApiError(409, "REVISION_CONFLICT", "该目标已有准备结果");
    }
    return getJob(client, learner, prepared);
  }
  const active = await client.query<{ id: string }>(
    `SELECT id FROM jobs WHERE learner_id = $1 AND graph_id = $2 AND kind = 'goal_prepare'
       AND status IN ('queued', 'running') AND input->'source_refs' = $3::jsonb
     ORDER BY created_at, id LIMIT 1`,
    [learner, graphId, JSON.stringify(refs)],
  );
  const id = active.rows[0]?.id ?? await enqueue(client, learner, "goal_prepare", { graph_id: graphId, node_id: null }, input);
  return getJob(client, learner, id);
}

export async function enqueueMerge(client: PoolClient, learner: string, graphId: string, input: MergeInput) {
  const snapshot = await createMergeInput(client, learner, graphId, input);
  const id = await enqueue(client, learner, "manual_merge", { graph_id: graphId, node_id: null }, snapshot);
  const job = await getJob(client, learner, id);
  return { ...job, job_id: id, target_node_id: input.target_node_id };
}

export async function retryJob(client: PoolClient, learner: string, id: string, sourceRefs?: Ref[]) {
  if (sourceRefs) {
    const { rows } = await client.query<{ kind: JobKind; status: string; graph_id: string; input: JobInput }>(
      "SELECT kind, status, graph_id, input FROM jobs WHERE learner_id = $1 AND id = $2 FOR UPDATE",
      [learner, id],
    );
    const job = rows[0];
    if (!job) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该任务");
    if (job.kind !== "textbook_plan" && job.kind !== "goal_prepare") {
      throw new ApiError(422, "INVALID_INPUT", "该任务不支持替换资料");
    }
    if (job.status !== "failed" && job.status !== "needs_source") return getJob(client, learner, id);
    if (job.kind === "goal_prepare") return enqueueGoal(client, learner, job.graph_id, sourceRefs);
    const input = job.input as TextbookJobInput;
    return enqueueTextbook(client, learner, job.graph_id, {
      intent: input.intent,
      source_refs: sourceRefs,
      scope: input.prepared?.input.scope.section_ids.length ? input.prepared.input.scope : input.scope,
      assessment_md: input.assessment_md,
      days_available: input.days_available,
      base_route_ref: input.base_route_ref,
    });
  }
  await client.query(
    `UPDATE jobs SET status = 'queued', stage = 'queued', attempts = 0, error = NULL, updated_at = now()
     WHERE learner_id = $1 AND id = $2 AND status IN ('failed', 'needs_source')`,
    [learner, id],
  );
  return getJob(client, learner, id);
}

async function claim(pool: Pool, lane: WorkerLane): Promise<ClaimedJob | undefined> {
  await pool.query(
    `UPDATE jobs SET status = 'failed', stage = 'finish',
       error = '{"code":"WORKFLOW_INTERRUPTED","message":"任务多次中断，可以重试"}',
       lease_token = NULL, lease_until = NULL, updated_at = now()
     WHERE status = 'running' AND lease_until <= now() AND attempts >= $1
       AND ($2::text = 'all' OR ($2 = 'keeper') = (kind = 'keeper_related'))`,
    [maxClaims, lane],
  );
  const { rows } = await pool.query<ClaimedJob>(
    `WITH next_job AS (
       SELECT id FROM jobs
       WHERE (status = 'queued' OR (status = 'running' AND lease_until <= now()))
         AND attempts < $1
         AND ($3::text = 'all' OR ($3 = 'keeper') = (kind = 'keeper_related'))
       ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE jobs SET status = 'running',
       stage = CASE jobs.kind
         WHEN 'textbook_plan' THEN 'parse'
         WHEN 'goal_prepare' THEN 'prepare'
         WHEN 'manual_merge' THEN 'merge'
         WHEN 'keeper_related' THEN 'relate'
         ELSE 'teach' END,
       attempts = attempts + 1,
       lease_token = $2, lease_until = now() + interval '90 seconds', updated_at = now()
     FROM next_job WHERE jobs.id = next_job.id
     RETURNING jobs.id, learner_id, graph_id, node_id, kind, input, lease_token`,
    [maxClaims, randomUUID(), lane],
  );
  return rows[0];
}

type JobResult =
  | { status: "succeeded"; kind: "answer"; body: string; refs: Ref[]; nextStep?: string; teacher?: TeacherAnswer }
  | { status: "succeeded"; kind: "publish"; request: TextbookRequest; plan: TextbookPlan }
  | { status: "succeeded"; kind: "limited"; plan: LimitedStudy }
  | { status: "succeeded"; kind: "goal"; request: GoalRequest; plan: GoalPlan }
  | { status: "succeeded"; kind: "merge" }
  | { status: "succeeded"; kind: "related"; drafts: RelatedDraft[] }
  | { status: "failed" | "needs_source"; error: object };

async function buildResult(job: ClaimedJob, provider: ResumeProvider, teacherProvider: TeacherProvider): Promise<JobResult> {
  if (job.kind === "teacher_message") {
    const input = job.input as TeacherInput;
    const output = parseTeacherAnswer(input, await teacherProvider(structuredClone(input)));
    return { status: "succeeded", kind: "answer", body: output.reply_md, refs: output.used_refs, teacher: output };
  }
  const request = job.input as ResumeRequest;
  const output = parseResumeResponse(request, await provider(request));
  if (output.outcome !== "ok") {
    const status = output.outcome;
    return {
      status,
      error: {
        code: status === "needs_source" ? "NEEDS_SOURCE" : "WORKFLOW_FAILED",
        message: status === "needs_source" ? "需要补充资料" : "续学任务失败",
        details: { issues: output.issues },
      },
    };
  }
  return {
    status: "succeeded", kind: "answer", body: output.result.reply_md,
    refs: output.result.used_refs, nextStep: output.result.next_step_md,
  };
}

async function stageJob(pool: Pool, job: ClaimedJob, stage: string, input?: JobInput) {
  const state = await pool.query(
    `UPDATE jobs SET stage = $3, input = coalesce($4::jsonb, input), updated_at = now(),
       lease_until = now() + interval '90 seconds'
     WHERE id = $1 AND status = 'running' AND lease_token = $2 AND lease_until > now()`,
    [job.id, job.lease_token, stage, input ?? null],
  );
  if (!state.rowCount) throw new ApiError(409, "WORKFLOW_INTERRUPTED", "任务已由其他 worker 接管");
}

async function buildGoal(pool: Pool, job: ClaimedJob, provider: GoalProvider): Promise<JobResult> {
  const input = job.input as GoalJobInput;
  const request = await prepareGoal(pool, job.learner_id, input);
  await stageJob(pool, job, "plan", { ...input, prepared: request });
  if (input.source_refs.length && !request.materials.length) {
    return { status: "needs_source", error: { code: "NEEDS_SOURCE", message: "上传资料没有可用正文，请补充后重试。" } };
  }
  const raw = await provider(structuredClone(request));
  await stageJob(pool, job, "verify");
  const result = parseGoalPlan(request, raw);
  if (result.outcome === "needs_source") {
    return { status: "needs_source", error: { code: "NEEDS_SOURCE", message: result.message } };
  }
  return { status: "succeeded", kind: "goal", request, plan: result.plan };
}

async function buildPlan(pool: Pool, job: ClaimedJob, provider: TextbookProvider): Promise<JobResult> {
  const input = job.input as TextbookJobInput;
  if (input.intent === "limited") {
    await stageJob(pool, job, "analyze");
    const plan = await planLimitedStudy(pool, job.learner_id, input);
    await stageJob(pool, job, plan.days_available < 7 ? "verify" : "publish");
    return { status: "succeeded", kind: "limited", plan };
  }
  const { request, issues } = await preparePlan(pool, job.learner_id, input);
  await stageJob(pool, job, "analyze", { ...input, prepared: request, preparation_issues: issues });
  if (issues.length) {
    return { status: "needs_source", error: {
      code: "NEEDS_SOURCE", message: "请补全编排所需的教材", details: { issues },
    } };
  }
  await stageJob(pool, job, "assemble");
  // Validate against the persisted snapshot even when a local provider mutates its input.
  const raw = await provider(structuredClone(request));
  await stageJob(pool, job, "verify");
  const response = parseTextbookResponse(request, raw);
  if (response.outcome !== "ok") {
    return { status: response.outcome, error: {
      code: response.outcome === "needs_source" ? "NEEDS_SOURCE" : "WORKFLOW_FAILED",
      message: "教材编排尚未完成", details: { issues: response.issues },
    } };
  }
  await stageJob(pool, job, input.intent === "full" ? "publish" : "propose");
  return { status: "succeeded", kind: "publish", request, plan: response.plan };
}

async function finish(pool: Pool, job: ClaimedJob, output: JobResult): Promise<void> {
  await transaction(pool, async (client) => {
    // Only the current lease holder may write an answer or finalize the job.
    const owner = await client.query(
      `SELECT 1 FROM jobs
       WHERE id = $1 AND status = 'running' AND lease_token = $2 AND lease_until > now()
       FOR UPDATE`,
      [job.id, job.lease_token],
    );
    if (!owner.rowCount) return;
    let result: object | null = null;
    let error: object | null = null;
    if (output.status === "succeeded" && output.kind === "publish") {
      result = await completeTextbookPlan(client, job, job.input as TextbookJobInput, output.request, output.plan);
    } else if (output.status === "succeeded" && output.kind === "limited") {
      result = await finishLimitedStudy(client, job, job.input as TextbookJobInput, output.plan);
    } else if (output.status === "succeeded" && output.kind === "goal") {
      result = await publishGoal(client, job, output.request, output.plan);
    } else if (output.status === "succeeded" && output.kind === "merge") {
      result = await publishMerge(client, job, job.input as MergeJobInput);
    } else if (output.status === "succeeded" && output.kind === "related") {
      result = await saveRelated(client, job.learner_id, job.input as KeeperInput, output.drafts);
    } else if (output.status === "succeeded") {
      if (!job.node_id) throw new Error("Missing destination node for teaching answer");
      await checkRefs(client, job.learner_id, output.refs);
      const answer: StudyRecord = {
        id: randomUUID(), revision: 1,
        graph_id: job.graph_id, node_id: job.node_id,
        kind: "answer", body_md: output.body, refs: output.refs, created_at: new Date().toISOString(),
      };
      await putVersion(client, job.learner_id, job.graph_id, "record", answer, job.node_id);
      result = { record_ref: versionRef("record", answer), used_refs: output.refs, next_step_md: output.nextStep };
      if (output.teacher) {
        const input = job.input as TeacherInput;
        const review = await publishFeedback(client, job.learner_id, input, output.teacher);
        const retraction = output.teacher.related_retraction;
        const retracted = input.related_review && retraction && await retractRelated(
          client, job.learner_id, input.related_review, retraction.correction_md, versionRef("record", answer),
        );
        Object.assign(result, review, {
          suggestion_ids: [], retracted_related_ids: retracted ? [input.related_review!.id] : [],
        });
      }
    } else {
      error = output.error;
    }
    await client.query(
      `UPDATE jobs SET status = $2, stage = 'finish', result = $3, error = $4,
         lease_token = NULL, lease_until = NULL, updated_at = now() WHERE id = $1`,
      [job.id, output.status, result, error],
    );
  });
}

export async function workOnce(
  pool: Pool, provider: ResumeProvider, textbookProvider = mockTextbook,
  goalProvider = mockGoal,
  teacherProvider = mockTeacher,
  options: WorkerOptions = {},
): Promise<boolean> {
  const job = await claim(pool, options.lane ?? "all");
  if (!job) return false;
  try {
    let result: JobResult;
    switch (job.kind) {
      case "textbook_plan": result = await buildPlan(pool, job, textbookProvider); break;
      case "goal_prepare": result = await buildGoal(pool, job, goalProvider); break;
      case "manual_merge": result = { status: "succeeded", kind: "merge" }; break;
      case "keeper_related": {
        const input = job.input as KeeperInput;
        const raw = await (options.keeper ?? mockKeeper)(structuredClone(input));
        result = { status: "succeeded", kind: "related", drafts: parseKeeperSuggestions(input, raw) };
        break;
      }
      default: result = await buildResult(job, provider, teacherProvider);
    }
    await finish(pool, job, result);
  } catch (error) {
    const detail = error instanceof ApiError
      ? { code: error.code, message: error.message, details: error.details }
      : { code: "WORKFLOW_UNAVAILABLE", message: "教学任务暂时无法完成，可以重试" };
    await finish(pool, job, { status: "failed", error: detail });
  }
  return true;
}

export async function runWorker(
  pool: Pool, provider: ResumeProvider, signal: AbortSignal, report: (error: unknown) => void,
  textbookProvider = mockTextbook,
  goalProvider = mockGoal,
  teacherProvider = mockTeacher,
  options: WorkerOptions = {},
): Promise<void> {
  while (!signal.aborted) {
    try {
      if (await workOnce(pool, provider, textbookProvider, goalProvider, teacherProvider, options)) continue;
    } catch (error) {
      report(error);
    }
    await sleep(300, undefined, { signal }).catch(() => {});
  }
}
