import type { PoolClient } from "pg";
import { ApiError } from "./model.ts";

export type MemoryKind = "misconception" | "conflict" | "impact";
export type MemoryStatus = "open" | "reviewed" | "closed";
export type MemoryQueryStatus = MemoryStatus | "active";

export async function readMemory(
  client: PoolClient,
  learner: string,
  graphId: string,
  kind: MemoryKind,
  nodeId?: string,
  status?: MemoryQueryStatus,
) {
  const graph = await client.query("SELECT 1 FROM graphs WHERE learner_id = $1 AND id = $2", [learner, graphId]);
  if (!graph.rowCount) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该学习图");
  const { rows } = await client.query<{
    id: string; node_id: string | null; status: MemoryStatus; document: object;
    task_snapshot: object; created_at: Date; updated_at: Date;
  }>(
    `SELECT id, node_id, status, document, task_snapshot, created_at, updated_at
     FROM memory_entries
     WHERE learner_id = $1 AND graph_id = $2 AND kind = $3
       AND ($4::text IS NULL OR node_id = $4)
       AND ($5::text IS NULL OR status = CASE WHEN $5 = 'active' THEN 'open' ELSE $5 END)
     ORDER BY updated_at DESC, id DESC LIMIT 200`,
    [learner, graphId, kind, nodeId ?? null, status ?? null],
  );
  return {
    items: rows.map((row) => ({
      id: row.id,
      kind,
      node_id: row.node_id,
      status: row.status === "open" ? "active" : row.status,
      document: row.document,
      task_snapshot: row.task_snapshot,
      created_at: row.created_at,
      updated_at: row.updated_at,
    })),
  };
}

export async function decideMemory(
  client: PoolClient,
  learner: string,
  id: string,
  decision: "adopt" | "dismiss",
) {
  const status: MemoryStatus = decision === "adopt" ? "reviewed" : "closed";
  const { rows } = await client.query<{
    graph_id: string; node_id: string | null; kind: MemoryKind; status: MemoryStatus; document: object;
  }>(
    `UPDATE memory_entries SET status = $3, updated_at = now()
     WHERE learner_id = $1 AND id = $2
     RETURNING graph_id, node_id, kind, status, document`,
    [learner, id, status],
  );
  if (!rows[0]) return undefined;
  return { suggestion_id: id, memory_id: id, ...rows[0], decision };
}

export async function readNormalizationIssues(
  client: PoolClient,
  learner: string,
  graphId: string,
  sourceId?: string,
) {
  const graph = await client.query("SELECT 1 FROM graphs WHERE learner_id = $1 AND id = $2", [learner, graphId]);
  if (!graph.rowCount) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该学习图");
  const { rows } = await client.query(
    `SELECT id, source_ref, record_ref, code, severity, message, status, created_at
     FROM normalization_issues
     WHERE learner_id = $1 AND graph_id = $2
       AND ($3::text IS NULL OR source_ref->>'id' = $3)
     ORDER BY created_at DESC, id DESC LIMIT 500`,
    [learner, graphId, sourceId ?? null],
  );
  return { issues: rows };
}
