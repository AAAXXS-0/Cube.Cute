import pg from "pg";
import type { Pool, PoolClient } from "pg";
import { ApiError } from "./model.ts";
import type { Checkpoint, Focus, MaterialSection, Ref, Source, StoredKind, StudyNode, StudyRecord, Versioned } from "./model.ts";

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

export async function writeFocus(client: PoolClient, learner: string, focus: Focus): Promise<void> {
  await client.query("UPDATE learner_focus SET focus = $2 WHERE learner_id = $1", [learner, focus]);
  await client.query(
    `INSERT INTO node_checkpoints (learner_id, graph_id, node_id, checkpoint)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (learner_id, node_id) DO UPDATE SET checkpoint = excluded.checkpoint`,
    [learner, focus.graph_id, focus.node_id, focus.checkpoint],
  );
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
  if (ref.kind === "board") {
    const { rows } = await client.query<{ document: Versioned & { cards?: { id: string }[] } }>(
      "SELECT document FROM board_snapshots WHERE learner_id = $1 AND id = $2 AND revision = $3",
      [learner, ref.id, ref.revision],
    );
    const boardDoc = rows[0]?.document;
    if (!boardDoc) throw missing();
    const loc = ref.locator;
    if (loc?.card_id && !(boardDoc.cards ?? []).some((card) => card.id === loc.card_id)) {
      throw missing();
    }
    return boardDoc;
  }
  const doc = await getVersion(client, learner, ref.kind, ref.id, ref.revision);
  if (!doc || ("state" in doc && doc.state === "draft")) throw missing();
  const location = ref.locator;
  if (ref.kind === "source") {
    const { rows } = await client.query<{ sections: MaterialSection[] | null }>(
      "SELECT sections FROM source_files WHERE learner_id = $1 AND id = $2 AND revision = $3",
      [learner, ref.id, ref.revision],
    );
    const stored = rows[0];
    const hasLocation = location && Object.keys(location).length > 0;
    if (hasLocation && (location.activity_id || location.quote !== undefined ||
      location.start !== undefined || location.end !== undefined)) throw missing();

    if (!stored) {
      if (!hasLocation) return doc;
      const section = (doc as Source).sections?.find(({ title }) => title === location.section);
      if (!location.section || !section || location.page !== undefined || location.label !== undefined ||
        location.line_start !== undefined || location.line_end !== undefined) throw missing();
      return Object.assign({}, doc, { excerpt_md: section.excerpt_md });
    }

    const section = hasLocation && stored.sections?.find((candidate) =>
      (!location.section || location.section === candidate.title) &&
      (location.page === undefined || location.page === candidate.page) &&
      (location.label === undefined || location.label === candidate.label) &&
      (location.line_start === undefined || (candidate.line_start !== undefined &&
        location.line_start >= candidate.line_start && location.line_start <= (candidate.line_end ?? 0))) &&
      (location.line_end === undefined || (candidate.line_end !== undefined &&
        location.line_end <= candidate.line_end && location.line_end >= (location.line_start ?? candidate.line_start ?? 0))),
    );
    if (hasLocation && !section) throw missing();
    return Object.assign({}, doc, {
      sections: stored.sections?.map(({ text_md, ...entry }) => ({ ...entry, excerpt_md: text_md.slice(0, 600) })),
      excerpt_md: section ? section.text_md : undefined,
      parse_status: stored.sections === null ? "queued" :
        stored.sections.some((entry) => entry.issue) ? "needs_source" : "succeeded",
      attachment_path: `/api/v1/refs/file?id=${encodeURIComponent(ref.id)}&revision=${ref.revision}`,
    });
  }
  if (!location) return doc;

  if (location.activity_id && (ref.kind !== "node" ||
    !(doc as StudyNode).activities.some((activity) => activity.id === location.activity_id))) {
    throw missing();
  }
  if (location.section || location.page !== undefined || location.label !== undefined ||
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
