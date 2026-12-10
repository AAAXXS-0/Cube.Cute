import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import { checkRefs, putVersion, transaction } from "./db.ts";
import { mockGoal, parseGoalPlan } from "./goal-provider.ts";
import type { GoalPlan, GoalProvider } from "./goal-provider.ts";
import { executeOperation, executeWorkflow } from "./executor.ts";
import type { ChatModelClient, ExecutionReceipt, TeachingService } from "./executor.ts";
import { enqueueDistillBoard } from "./board.ts";
import { logKeeperActivity } from "./keeper-activity.ts";
import { mockKeeper, parseKeeperSuggestions, retractRelated, saveRelated } from "./keeper.ts";
import type { KeeperProvider } from "./keeper.ts";
import { finishLimitedStudy, planLimitedStudy } from "./limited-study.ts";
import type { LimitedStudy } from "./limited-study.ts";
import { ApiError, canonicalJson, versionRef } from "./model.ts";
import type { GoalJobInput, GoalRequest, JobInput, JobKind, KeeperInput, MergeJobInput, OperationJobInput, Ref, RelatedDraft, ResumeRequest, ResumeResult, StudyRecord, TeacherInput, TextbookJobInput, TextbookRequest } from "./model.ts";
import { parseTextbookResponse } from "./plan-validation.ts";
import type { TextbookPlan } from "./plan-validation.ts";
import { completeTextbookPlan } from "./route-proposals.ts";
import { publishFeedback, reviewContext } from "./study-feedback.ts";
import { createGoalInput, goalPlanJob, prepareGoal, publishGoal } from "./study-goals.ts";
import { createMergeInput, publishMerge } from "./study-merge.ts";
import type { MergeInput } from "./study-merge.ts";
import { mockTeacher, parseTeacherAnswer } from "./teacher-provider.ts";
import type { TeacherAnswer, TeacherProvider } from "./teacher-provider.ts";
import { enqueueOperation, mockOperation, publishOperation } from "./operations.ts";
import { extractMaterial, sourceFile } from "./materials.ts";
import { createPlanInput, loadGraph, preparePlan } from "./textbook.ts";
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
  executor?: {
    mode: "mock" | "declarations";
    teaching?: TeachingService;
    model?: ChatModelClient;
    env?: NodeJS.ProcessEnv;
  };
}

export async function enqueue(
  client: PoolClient, learner: string, kind: JobKind, scope: { graph_id: string; node_id: string | null }, input: JobInput,
) {
  const id = randomUUID();
  await client.query(
    `INSERT INTO jobs (id, learner_id, graph_id, node_id, kind, input, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp(), clock_timestamp())`,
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

export async function enqueueGoalLimited(
  client: PoolClient,
  learner: string,
  graphId: string,
  input: { source_refs: Ref[]; days_available?: number; assessment_md?: string; title?: string },
) {
  const graph = await loadGraph(client, learner, graphId, true);
  if (graph.mode !== "goal") throw new ApiError(422, "INVALID_INPUT", "无教材限时规划用于从目标建立的学习图");
  if (!Number.isInteger(input.days_available) || Number(input.days_available) < 1) {
    throw new ApiError(422, "INVALID_INPUT", "限时规划需要有效的可用天数");
  }
  await checkRefs(client, learner, input.source_refs);
  const jobId = await enqueueOperation(client, learner, graphId, null, {
    role: "teacher",
    operation: "limited",
    source_refs: input.source_refs,
    allowed_refs: input.source_refs,
    request: {
      goal: graph.goal,
      days_available: input.days_available,
      assessment_md: input.assessment_md,
      source_refs: input.source_refs,
    },
  });
  return getJob(client, learner, jobId);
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
      intake_answers: input.intake_answers,
      visual_preference: input.visual_preference,
      visual_style: input.visual_style,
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
       AND ($2::text = 'all' OR ($2 = 'keeper') = (kind IN ('keeper_related', 'keeper_memory', 'distill_board', 'normalize_records', 'keeper_delegation')))`,
    [maxClaims, lane],
  );
  const { rows } = await pool.query<ClaimedJob>(
    `WITH next_job AS (
       SELECT id FROM jobs
       WHERE (status = 'queued' OR (status = 'running' AND lease_until <= now()))
         AND run_after <= now()
         AND attempts < $1
         AND ($3::text = 'all' OR ($3 = 'keeper') = (kind IN ('keeper_related', 'keeper_memory', 'distill_board', 'normalize_records', 'keeper_delegation')))
       ORDER BY CASE
         WHEN kind = 'keeper_related' THEN 1
         WHEN kind IN ('workspace_scan', 'normalize_records', 'milestone_next', 'exam_check', 'keeper_memory') THEN 2
         ELSE 0
       END, created_at, id
       LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE jobs SET status = 'running',
       stage = CASE jobs.kind
         WHEN 'textbook_plan' THEN 'parse'
         WHEN 'goal_prepare' THEN 'prepare'
         WHEN 'manual_merge' THEN 'merge'
         WHEN 'keeper_related' THEN 'relate'
         WHEN 'workspace_scan' THEN 'scan'
         WHEN 'plan_intake' THEN 'intake'
         WHEN 'normalize_records' THEN 'normalize'
         WHEN 'milestone_next' THEN 'milestone'
         WHEN 'generate_exam' THEN 'generate_exam'
         WHEN 'exam_check' THEN 'exam_check'
         WHEN 'exam_review' THEN 'exam_review'
         WHEN 'keeper_memory' THEN 'memory'
         WHEN 'goal_limited' THEN 'limited'
         ELSE 'teach' END,
       attempts = attempts + 1,
       lease_token = $2, lease_until = now() + interval '180 seconds', updated_at = now()
     FROM next_job WHERE jobs.id = next_job.id
     RETURNING jobs.id, learner_id, graph_id, node_id, kind, input, lease_token`,
    [maxClaims, randomUUID(), lane],
  );
  return rows[0];
}

type JobResult =
  | { status: "succeeded"; kind: "answer"; body: string; refs: Ref[]; nextStep?: string; teacher?: TeacherAnswer;
    branchSummary?: ResumeResult["branch_summary"]; receipt?: ExecutionReceipt }
  | { status: "succeeded"; kind: "publish"; request: TextbookRequest; plan: TextbookPlan }
  | { status: "succeeded"; kind: "limited"; plan: LimitedStudy }
  | { status: "succeeded"; kind: "goal"; request: GoalRequest; plan: GoalPlan }
  | { status: "succeeded"; kind: "merge" }
  | { status: "succeeded"; kind: "related"; drafts: RelatedDraft[] }
  | { status: "succeeded"; kind: "operation"; input: OperationJobInput; output: unknown; receipt?: ExecutionReceipt }
  | { status: "failed" | "needs_source"; error: object };

async function buildResult(
  pool: Pool,
  job: ClaimedJob,
  provider: ResumeProvider,
  teacherProvider: TeacherProvider,
  options: WorkerOptions,
): Promise<JobResult> {
  if (job.kind === "teacher_message") {
    const input = job.input as TeacherInput;
    let raw: unknown;
    let receipt: ExecutionReceipt | undefined;
    if (options.executor?.mode === "declarations") {
      if (!options.executor.teaching || !options.executor.model) {
        throw new ApiError(502, "TEACHING_UNAVAILABLE", "教学声明服务或模型尚未配置");
      }
      const allowedRefs = [
        versionRef("node", input.focus_node), versionRef("record", input.record), ...input.record.refs,
        ...(input.context_records ?? []).map((record) => versionRef("record", record)),
        ...(input.reference_materials ?? []).map(({ ref }) => ref),
        ...(input.review ? [versionRef("record", input.review.target),
          ...input.review.prior_feedback.map(({ feedback_ref }) => feedback_ref)] : []),
        ...(input.related_review ? [input.related_review.target_node_ref, input.related_review.source_ref] : []),
      ];
      const execution = await executeOperation(pool, job.learner_id, {
        role: "teacher",
        operation: `teacher/${input.intent}`,
        focus: input.focus,
        focus_node: input.focus_node,
        target: input.review?.target,
        node_id: job.node_id ?? undefined,
        allowed_refs: [...new Map(allowedRefs.map((ref) => [canonicalJson(ref), ref])).values()],
        request: {
          focus: input.focus,
          focus_node: input.focus_node,
          question: input.record,
          intent: input.intent,
          context_records: input.context_records ?? [],
          explicit_materials: input.reference_materials ?? [],
          review: input.review,
          related_review: input.related_review,
        },
      }, options.executor.teaching, options.executor.model, options.executor.env);
      raw = execution.output;
      receipt = execution.receipt;
    } else {
      raw = await teacherProvider(structuredClone(input));
    }
    const output = parseTeacherAnswer(input, raw);
    return {
      status: "succeeded", kind: "answer", body: output.reply_md, refs: output.used_refs,
      teacher: output, receipt,
    };
  }
  const request = job.input as ResumeRequest;
  let raw: unknown;
  let receipt: ExecutionReceipt | undefined;
  if (options.executor?.mode === "declarations") {
    if (!options.executor.teaching) throw new ApiError(502, "TEACHING_UNAVAILABLE", "教学声明服务尚未配置");
    const execution = await executeWorkflow(pool, job.learner_id, request, options.executor.teaching,
      options.executor.model, { jobId: job.id, graphId: job.graph_id, focus: request.input.focus, env: options.executor.env });
    raw = execution.output;
    receipt = execution.receipt;
  } else {
    raw = await provider(request);
  }
  const output = parseResumeResponse(request, raw);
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
    branchSummary: output.result.branch_summary, receipt,
  };
}


async function stageJob(pool: Pool, job: ClaimedJob, stage: string, input?: JobInput) {
  const state = await pool.query(
    `UPDATE jobs SET stage = $3, input = coalesce($4::jsonb, input), updated_at = now(),
       lease_until = now() + interval '180 seconds'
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

async function buildPlan(
  pool: Pool,
  job: ClaimedJob,
  provider: TextbookProvider,
  options: WorkerOptions,
): Promise<JobResult> {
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
  let raw: unknown;
  if (options.executor?.mode === "declarations") {
    if (!options.executor.teaching) throw new ApiError(502, "TEACHING_UNAVAILABLE", "教学声明服务尚未配置");
    const execution = await executeWorkflow(pool, job.learner_id, request, options.executor.teaching,
      options.executor.model, { jobId: job.id, graphId: job.graph_id, env: options.executor.env });
    raw = execution.output;
    await pool.query(
      "INSERT INTO execution_receipts (job_id, receipt) VALUES ($1, $2) ON CONFLICT (job_id) DO UPDATE SET receipt = excluded.receipt",
      [job.id, execution.receipt],
    );
  } else {
    raw = await provider(structuredClone(request));
  }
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

async function buildOperation(pool: Pool, job: ClaimedJob, options: WorkerOptions): Promise<JobResult> {
  let input = { ...(job.input as OperationJobInput), job_id: job.id };
  if (input.operation === "normalize_records") {
    const extractedSections: object[] = [];
    const allowed = [...input.allowed_refs];
    for (const ref of input.source_refs ?? []) {
      const file = await sourceFile(pool, job.learner_id, ref.id, ref.revision);
      if (file.graph_id !== job.graph_id) throw new ApiError(404, "REF_UNAVAILABLE", "资料不属于当前学习图");
      const sections = await extractMaterial(pool, job.learner_id, ref, file);
      for (const section of sections) {
        const locator = section.page !== undefined
          ? { page: section.page, ...(section.label ? { label: section.label } : {}) }
          : { section: section.title, line_start: section.line_start, line_end: section.line_end };
        const sourceRef = { ...ref, locator };
        extractedSections.push({
          section_id: section.section_id, title: section.title, text_md: section.text_md,
          source_refs: [sourceRef], issue: section.issue ?? null,
        });
        allowed.push(sourceRef);
      }
    }
    const { rows: existingRecords } = await pool.query<{ id: string; revision: number; document: StudyRecord }>(
      `SELECT DISTINCT ON (id) id, revision, document FROM object_revisions
       WHERE learner_id = $1 AND graph_id = $2 AND kind = 'record'
         AND document->>'state' IS DISTINCT FROM 'draft'
       ORDER BY id, revision DESC LIMIT 200`,
      [job.learner_id, job.graph_id],
    );
    const { rows: points } = await pool.query(
      `SELECT id, title, aliases, source_refs FROM knowledge_points
       WHERE learner_id = $1 AND graph_id = $2 ORDER BY id LIMIT 500`,
      [job.learner_id, job.graph_id],
    );
    const { rows: relations } = await pool.query(
      `SELECT id, relation_kind, from_node_ref, from_knowledge_point_id, to_node_ref,
         to_knowledge_point_id, reason_md, source_refs, status
       FROM graph_relations WHERE learner_id = $1 AND graph_id = $2 ORDER BY updated_at DESC LIMIT 500`,
      [job.learner_id, job.graph_id],
    );
    input = {
      ...input,
      allowed_refs: [...new Map(allowed.map((ref) => [canonicalJson(ref), ref])).values()],
      request: {
        ...input.request,
        extracted_sections: extractedSections,
        existing_records: existingRecords.map(({ id, revision, document }) => ({
          record_ref: { kind: "record", id, revision },
          kind: document.kind,
          excerpt_md: document.body_md.slice(0, 600),
        })),
        existing_knowledge_points: points,
        existing_relations: relations,
      },
    };
    await stageJob(pool, job, "normalize", input);
  }
  if (input.operation === "workspace_scan") {
    const request = input.request as Record<string, unknown>;
    const savedAt = typeof request.saved_at === "string" ? Date.parse(request.saved_at) : 0;
    const { rows } = await pool.query<{ last_saved_at: Date | null }>(
      "SELECT last_saved_at FROM expression_scan_state WHERE learner_id = $1 AND node_id = $2",
      [job.learner_id, job.node_id],
    );
    if (rows[0]?.last_saved_at && rows[0].last_saved_at.getTime() > savedAt) {
      throw new ApiError(409, "SCAN_SUPERSEDED", "该节点已有更新的保存，本次扫描已取消");
    }
  }
  if (options.executor?.mode === "declarations") {
    if (!options.executor.teaching || !options.executor.model) {
      throw new ApiError(502, "TEACHING_UNAVAILABLE", "教学声明服务或模型尚未配置");
    }
    const execution = await executeOperation(pool, job.learner_id, input, options.executor.teaching,
      options.executor.model, options.executor.env);
    return { status: "succeeded", kind: "operation", input, output: execution.output, receipt: execution.receipt };
  }
  return { status: "succeeded", kind: "operation", input, output: mockOperation(input) };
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
      const relatedRes = await saveRelated(client, job.learner_id, job.input as KeeperInput, output.drafts);
      result = relatedRes;
      if (relatedRes.suggestion_ids.length) {
        await logKeeperActivity(client, {
          learnerId: job.learner_id,
          graphId: job.graph_id,
          nodeId: job.node_id,
          jobId: job.id,
          operation: "find_related",
          status: "succeeded",
          summaryMd: `发现了 ${relatedRes.suggestion_ids.length} 条可回查的跨节点/跨图关联提示。`,
          refs: output.drafts.map((d) => d.target_node_ref),
        });
      }
    } else if (output.status === "succeeded" && output.kind === "operation") {
      result = await publishOperation(client, job.learner_id, job.graph_id, output.input, output.output);
      if (output.input.operation === "workspace_scan" && output.input.target &&
        (output.output as { decision?: string }).decision === "check_expression") {
        const context = await reviewContext(client, job.learner_id, output.input.target);
        const followup = await enqueue(client, job.learner_id, "teacher_message",
          { graph_id: job.graph_id, node_id: output.input.target.node_id }, {
            ...context, focus: output.input.focus!, focus_node: context.review.node,
            record: output.input.target, intent: "check",
          });
        Object.assign(result, { followup_job_id: followup });
      }
      if (output.receipt) {
        await client.query(
          "INSERT INTO execution_receipts (job_id, receipt) VALUES ($1, $2) ON CONFLICT (job_id) DO UPDATE SET receipt = excluded.receipt",
          [job.id, output.receipt],
        );
      }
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
      if (output.branchSummary) {
        const summary: StudyRecord = {
          id: randomUUID(), revision: 1, graph_id: job.graph_id, node_id: job.node_id,
          kind: "branch_summary", visibility: "internal", body_md: JSON.stringify(output.branchSummary),
          refs: output.branchSummary.verified_refs, created_at: new Date().toISOString(),
        };
        await putVersion(client, job.learner_id, job.graph_id, "record", summary, job.node_id);
        Object.assign(result, { branch_summary_ref: versionRef("record", summary) });
      }
      if (output.receipt) {
        await client.query(
          "INSERT INTO execution_receipts (job_id, receipt) VALUES ($1, $2) ON CONFLICT (job_id) DO UPDATE SET receipt = excluded.receipt",
          [job.id, output.receipt],
        );
      }
      if (output.teacher) {
        const input = job.input as TeacherInput;
        const review = await publishFeedback(client, job.learner_id, input, output.teacher);
        const retraction = output.teacher.related_retraction;
        const retracted = input.related_review && retraction && await retractRelated(
          client, job.learner_id, input.related_review, retraction.correction_md, versionRef("record", answer),
        );
        Object.assign(result, review, {
          suggestion_ids: [], retracted_related_ids: retracted ? [input.related_review!.id] : [],
          clarification_options: output.teacher.clarification_options,
        });
        if (output.teacher.keeper_delegations?.length) {
          const delegatedJobIds: string[] = [];
          for (const delegation of output.teacher.keeper_delegations) {
            if (delegation.target_refs?.length) {
              await checkRefs(client, job.learner_id, delegation.target_refs);
            }
            if (delegation.action === "distill_board" && job.node_id) {
              const distilled = await enqueueDistillBoard(client, job.learner_id, job.node_id, {
                force: true, trigger: "delegated",
              });
              if (!distilled.skipped) delegatedJobIds.push(distilled.job_id);
            } else {
              const delJobId = await enqueueOperation(client, job.learner_id, job.graph_id, job.node_id, {
                role: "keeper",
                operation: "keeper_delegation",
                focus: input.focus,
                focus_node: input.focus_node,
                node_id: job.node_id ?? undefined,
                allowed_refs: delegation.target_refs ?? [],
                request: {
                  action: delegation.action,
                  target_refs: delegation.target_refs ?? [],
                  instruction_md: delegation.instruction_md,
                },
              });
              await logKeeperActivity(client, {
                learnerId: job.learner_id,
                graphId: job.graph_id,
                nodeId: job.node_id,
                jobId: delJobId,
                operation: `delegation:${delegation.action}`,
                status: "queued",
                summaryMd: `已由 Teacher 转达给 Keeper：${delegation.instruction_md.slice(0, 120)}`,
                refs: delegation.target_refs ?? [],
              });
              delegatedJobIds.push(delJobId);
            }
          }
          Object.assign(result, { delegated_job_ids: delegatedJobIds });
        }
        if (output.teacher.feedback.some((item) =>
          (item.category === "error" || item.category === "misunderstanding") &&
          (item.severity === "medium" || item.severity === "high"))) {
          const target = input.review!.target;
          const feedbackRefs = review.feedback_refs;
          const memoryRefs = [versionRef("record", target), ...feedbackRefs, versionRef("node", input.focus_node)];
          const memoryJob = await enqueueOperation(client, job.learner_id, job.graph_id, job.node_id, {
            role: "keeper",
            operation: "find_recurring_misconception",
            focus: input.focus,
            focus_node: input.focus_node,
            target,
            node_id: job.node_id ?? undefined,
            allowed_refs: memoryRefs,
            request: {
              focus: input.focus, focus_node: input.focus_node, target_record_ref: versionRef("record", target),
              feedback_refs: feedbackRefs,
            },
          });
          const impactJob = await enqueueOperation(client, job.learner_id, job.graph_id, job.node_id, {
            role: "keeper",
            operation: "trace_impact",
            focus: input.focus,
            focus_node: input.focus_node,
            target,
            node_id: job.node_id ?? undefined,
            allowed_refs: memoryRefs,
            request: {
              focus: input.focus, focus_node: input.focus_node,
              misconception_refs: feedbackRefs,
            },
          });
          Object.assign(result, { memory_job_ids: [memoryJob, impactJob] });
        }
      }
    } else {
      error = output.error;
    }
    await client.query(
      `UPDATE jobs SET status = $2, stage = 'finish', result = $3, error = $4,
         lease_token = NULL, lease_until = NULL, updated_at = now() WHERE id = $1`,
      [job.id, output.status, result, error],
    );
    await client.query(
      "INSERT INTO job_events (job_id, event, detail) VALUES ($1, $2, $3)",
      [job.id, output.status === "succeeded" ? "result" : "error", { status: output.status }],
    );
    const receipt = output.status === "succeeded" && "receipt" in output ? output.receipt : undefined;
    if (receipt) {
      for (const event of receipt.events) {
        await client.query("INSERT INTO job_events (job_id, event, detail) VALUES ($1, $2, $3)", [
          job.id, event.event, event.detail,
        ]);
      }
    }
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
  await pool.query("INSERT INTO job_events (job_id, event, detail) VALUES ($1, 'started', $2)", [
    job.id, { kind: job.kind, attempt: "claimed" },
  ]);
  try {
    let result: JobResult;
    switch (job.kind) {
      case "textbook_plan": result = await buildPlan(pool, job, textbookProvider, options); break;
      case "goal_prepare": result = await buildGoal(pool, job, goalProvider); break;
      case "manual_merge": result = { status: "succeeded", kind: "merge" }; break;
      case "keeper_related": {
        const input = job.input as KeeperInput;
        const raw = await (options.keeper ?? mockKeeper)(structuredClone(input));
        result = { status: "succeeded", kind: "related", drafts: parseKeeperSuggestions(input, raw) };
        break;
      }
      case "workspace_scan":
      case "plan_intake":
      case "normalize_records":
      case "milestone_next":
      case "generate_exam":
      case "exam_check":
      case "exam_review":
      case "keeper_memory":
      case "goal_limited":
        result = await buildOperation(pool, job, options);
        break;
      default: result = await buildResult(pool, job, provider, teacherProvider, options);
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
