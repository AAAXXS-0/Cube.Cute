import pg from "pg";
import type { Pool, PoolClient } from "pg";
import { ApiError } from "./model.ts";
import type { Checkpoint, Focus, Ref, Source, StoredKind, StudyNode, StudyRecord, Versioned } from "./model.ts";

export function database(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is required");
  return new pg.Pool({ connectionString });
}

export async function transaction<T>(
  pool: Pool,
  run: (client: PoolClient) => Promise<T>,
  readOnly = false,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query(readOnly ? "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY" : "BEGIN");
    const result = await run(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function getFocus(client: PoolClient, learner: string, lock = false): Promise<Focus | null> {
  if (lock) {
    await client.query(
      "INSERT INTO learner_focus (learner_id) VALUES ($1) ON CONFLICT DO NOTHING",
      [learner],
    );
  }
  const { rows } = await client.query<{ focus: Focus | null }>(
    "SELECT focus FROM learner_focus WHERE learner_id = $1" + (lock ? " FOR UPDATE" : ""),
    [learner],
  );
  return rows[0]?.focus ?? null;
}

export async function getVersion<T extends Versioned>(
  client: PoolClient,
  learner: string,
  kind: StoredKind,
  id: string,
  revision?: number,
): Promise<T | undefined> {
  const { rows } = await client.query<{ document: T }>(
    `SELECT document FROM object_revisions
     WHERE learner_id = $1 AND kind = $2 AND id = $3 AND ($4::integer IS NULL OR revision = $4)
     ORDER BY revision DESC LIMIT 1`,
    [learner, kind, id, revision ?? null],
  );
  return rows[0]?.document;
}

export async function putVersion(
  client: PoolClient,
  learner: string,
  graphId: string,
  kind: StoredKind,
  document: Versioned,
  nodeId: string | null = null,
  seed = false,
): Promise<void> {
  await client.query(
    `INSERT INTO object_revisions (learner_id, graph_id, kind, id, revision, node_id, document)
     VALUES ($1, $2, $3, $4, $5, $6, $7)` + (seed ? " ON CONFLICT DO NOTHING" : ""),
    [learner, graphId, kind, document.id, document.revision, nodeId, document],
  );
}

export async function requireNode(client: PoolClient, learner: string, id: string): Promise<StudyNode> {
  const node = await getVersion<StudyNode>(client, learner, "node", id);
  if (!node) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该学习节点");
  return node;
}

export async function checkedFocus(
  client: PoolClient,
  learner: string,
  expectedRevision: number | null,
): Promise<Focus | null> {
  const current = await getFocus(client, learner, true);
  if (current?.lock) throw new ApiError(409, "EXAM_LOCKED", "计时自测中，当前焦点已锁定", { focus: current });
  if ((current?.revision ?? null) !== expectedRevision) {
    throw new ApiError(409, "FOCUS_CHANGED", "学习焦点已变化", { focus: current });
  }
  return current;
}

export async function readRef(client: PoolClient, learner: string, ref: Ref): Promise<Versioned> {
  const missing = () => new ApiError(404, "REF_UNAVAILABLE", "该引用版本或定位不可用", { ref });
  if (ref.kind === "exam_item") throw missing();
  const doc = await getVersion(client, learner, ref.kind, ref.id, ref.revision);
  if (!doc || ("state" in doc && doc.state === "draft")) throw missing();
  const location = ref.locator;
  if (!location) return doc;

  if (location.activity_id && (ref.kind !== "node" ||
    !(doc as StudyNode).activities.some((activity) => activity.id === location.activity_id))) {
    throw missing();
  }
  if (location.section && (ref.kind !== "source" ||
    !(doc as Source).sections?.some((section) => section.title === location.section))) {
    throw missing();
  }
  if (location.page !== undefined || location.label !== undefined ||
    location.line_start !== undefined || location.line_end !== undefined) {
    throw missing();
  }
  const hasOffset = location.start !== undefined || location.end !== undefined;
  if (location.quote !== undefined || hasOffset) {
    if (ref.kind !== "record") throw missing();
    const text = (doc as StudyRecord).body_md;
    if (hasOffset && (location.start === undefined || location.end === undefined ||
      location.start >= location.end || location.end > text.length ||
      (location.quote !== undefined && text.slice(location.start, location.end) !== location.quote))) {
      throw missing();
    }
    if (!hasOffset && !text.includes(location.quote ?? "")) throw missing();
  }
  return doc;
}

export async function checkRefs(client: PoolClient, learner: string, refs: Ref[]): Promise<void> {
  for (const ref of refs) await readRef(client, learner, ref);
}

export async function checkCheckpoint(
  client: PoolClient, learner: string, nodeId: string, checkpoint: Checkpoint,
): Promise<void> {
  if (!checkpoint.record_ref) return;
  const ref = checkpoint.record_ref;
  if (ref.kind !== "record") throw new ApiError(422, "INVALID_INPUT", "断点应引用当前节点下的学习记录");
  const record = await readRef(client, learner, ref) as StudyRecord;
  if (record.node_id !== nodeId) throw new ApiError(422, "INVALID_INPUT", "断点引用属于另一个学习节点");
}
