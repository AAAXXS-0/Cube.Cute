import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { Pool, PoolClient } from "pg";
import { checkRefs, putVersion, transaction } from "./db.ts";
import { ApiError, versionRef } from "./model.ts";
import type { Focus, JobInput, JobKind, Ref, ResumeRequest, StudyRecord, TeacherInput } from "./model.ts";
import { parseResumeResponse } from "./workflows.ts";
import type { ResumeProvider } from "./workflows.ts";

export const publicJobColumns = "id, kind, status, stage, result, error, updated_at";

interface ClaimedJob {
  id: string;
  learner_id: string;
  graph_id: string;
  node_id: string;
  kind: JobKind;
  input: JobInput;
  lease_token: string;
}

const maxClaims = 3;

export async function enqueue(client: PoolClient, learner: string, kind: JobKind, focus: Focus, input: JobInput) {
  const id = randomUUID();
  await client.query(
    "INSERT INTO jobs (id, learner_id, graph_id, node_id, kind, input) VALUES ($1, $2, $3, $4, $5, $6)",
    [id, learner, focus.graph_id, focus.node_id, kind, input],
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

export async function retryJob(client: PoolClient, learner: string, id: string) {
  await client.query(
    `UPDATE jobs SET status = 'queued', stage = 'queued', attempts = 0, error = NULL, updated_at = now()
     WHERE learner_id = $1 AND id = $2 AND status IN ('failed', 'needs_source')`,
    [learner, id],
  );
  return getJob(client, learner, id);
}

async function claim(pool: Pool): Promise<ClaimedJob | undefined> {
  await pool.query(
    `UPDATE jobs SET status = 'failed', stage = 'finish',
       error = '{"code":"WORKFLOW_INTERRUPTED","message":"任务多次中断，可以重试"}',
       lease_token = NULL, lease_until = NULL, updated_at = now()
     WHERE status = 'running' AND lease_until <= now() AND attempts >= $1`,
    [maxClaims],
  );
  const { rows } = await pool.query<ClaimedJob>(
    `WITH next_job AS (
       SELECT id FROM jobs
       WHERE (status = 'queued' OR (status = 'running' AND lease_until <= now()))
         AND attempts < $1
       ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
     )
     UPDATE jobs SET status = 'running', stage = 'teach', attempts = attempts + 1,
       lease_token = $2, lease_until = now() + interval '90 seconds', updated_at = now()
     FROM next_job WHERE jobs.id = next_job.id
     RETURNING jobs.id, learner_id, graph_id, node_id, kind, input, lease_token`,
    [maxClaims, randomUUID()],
  );
  return rows[0];
}

type JobResult =
  | { status: "succeeded"; body: string; refs: Ref[]; nextStep?: string }
  | { status: "failed" | "needs_source"; error: object };

async function buildResult(job: ClaimedJob, provider: ResumeProvider): Promise<JobResult> {
  if (job.kind === "teacher_message") {
    const { intent, record } = job.input as TeacherInput;
    return {
      status: "succeeded",
      body: intent === "check"
        ? "（本地联调）已保存待核查版本，当前未给出教学评价。"
        : "（本地联调）已按提问时的学习节点保存问题和引用。",
      refs: [versionRef("record", record), ...record.refs],
    };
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
    status: "succeeded", body: output.result.reply_md,
    refs: output.result.used_refs, nextStep: output.result.next_step_md,
  };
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
    if (output.status === "succeeded") {
      await checkRefs(client, job.learner_id, output.refs);
      const answer: StudyRecord = {
        id: randomUUID(), revision: 1,
        graph_id: job.graph_id, node_id: job.node_id,
        kind: "answer", body_md: output.body, refs: output.refs, created_at: new Date().toISOString(),
      };
      await putVersion(client, job.learner_id, job.graph_id, "record", answer, job.node_id);
      result = { record_ref: versionRef("record", answer), used_refs: output.refs, next_step_md: output.nextStep };
      if (job.kind === "teacher_message") {
        Object.assign(result, { feedback_refs: [], evidence_ids: [], suggestion_ids: [] });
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

export async function workOnce(pool: Pool, provider: ResumeProvider): Promise<boolean> {
  const job = await claim(pool);
  if (!job) return false;
  try {
    await finish(pool, job, await buildResult(job, provider));
  } catch (error) {
    const detail = error instanceof ApiError
      ? { code: error.code, message: error.message }
      : { code: "WORKFLOW_UNAVAILABLE", message: "教学任务暂时无法完成，可以重试" };
    await finish(pool, job, { status: "failed", error: detail });
  }
  return true;
}

export async function runWorker(
  pool: Pool, provider: ResumeProvider, signal: AbortSignal, report: (error: unknown) => void,
): Promise<void> {
  while (!signal.aborted) {
    try {
      if (await workOnce(pool, provider)) continue;
    } catch (error) {
      report(error);
    }
    await sleep(300, undefined, { signal }).catch(() => {});
  }
}
