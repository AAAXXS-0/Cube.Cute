import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { Ref } from "./model.ts";

export interface KeeperActivityInput {
  learnerId: string;
  graphId: string;
  nodeId?: string | null;
  jobId?: string | null;
  operation: string;
  status: "queued" | "running" | "succeeded" | "failed";
  summaryMd: string;
  detail?: object;
  refs?: Ref[];
}

export async function logKeeperActivity(client: PoolClient, input: KeeperActivityInput): Promise<string> {
  const id = randomUUID();
  await client.query(
    `INSERT INTO keeper_activities
       (learner_id, graph_id, node_id, id, job_id, operation, status, summary_md, detail, refs)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      input.learnerId,
      input.graphId,
      input.nodeId ?? null,
      id,
      input.jobId ?? null,
      input.operation,
      input.status,
      input.summaryMd,
      input.detail ?? {},
      input.refs ?? [],
    ],
  );
  return id;
}

export async function updateKeeperActivityByJob(
  client: PoolClient,
  jobId: string,
  status: "running" | "succeeded" | "failed",
  summaryMd?: string,
  refs?: Ref[],
): Promise<void> {
  await client.query(
    `UPDATE keeper_activities
     SET status = $2,
         summary_md = COALESCE($3, summary_md),
         refs = COALESCE($4, refs),
         updated_at = now()
     WHERE job_id = $1`,
    [jobId, status, summaryMd ?? null, refs ?? null],
  );
}

export async function readKeeperActivity(
  client: PoolClient,
  learner: string,
  graphId: string,
  cursor?: string,
  limit = 30,
) {
  const safeLimit = Math.min(Math.max(1, limit), 100);
  const { rows } = await client.query<{
    id: string;
    graph_id: string;
    node_id: string | null;
    job_id: string | null;
    operation: string;
    status: string;
    summary_md: string;
    detail: object;
    refs: Ref[];
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT id, graph_id, node_id, job_id, operation, status, summary_md, detail, refs, created_at, updated_at
     FROM keeper_activities
     WHERE learner_id = $1 AND graph_id = $2
       AND ($3::text IS NULL OR id < $3)
     ORDER BY created_at DESC, id DESC
     LIMIT $4`,
    [learner, graphId, cursor ?? null, safeLimit + 1],
  );
  const items = rows.slice(0, safeLimit);
  return {
    items,
    next_cursor: rows.length > safeLimit ? items.at(-1)?.id ?? null : null,
  };
}
