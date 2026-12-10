import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { checkRefs, getFocus, requireNode } from "./db.ts";
import { logKeeperActivity } from "./keeper-activity.ts";
import { ApiError, canonicalJson } from "./model.ts";
import type {
  BoardCard, BoardConnector, BoardSelection, BoardStroke, FloatingScratchpad, NodeBoard, Ref,
} from "./model.ts";
import { enqueueOperation } from "./operations.ts";
import { evaluateScanGate, readPreferences } from "./preferences.ts";

interface BoardRow {
  learner_id: string;
  graph_id: string;
  node_id: string;
  cards_revision: number;
  strokes_revision: number;
  cards: BoardCard[];
  connectors: BoardConnector[];
  strokes: BoardStroke[];
  floating_scratchpad: FloatingScratchpad | null;
  last_distilled_at: Date | null;
  last_distilled_revisions: { cards_revision: number; strokes_revision: number } | null;
  last_teacher_strokes_revision: number | null;
  last_teacher_image_signature: string | null;
}

function rowToBoard(row: BoardRow): NodeBoard {
  return {
    node_id: row.node_id,
    graph_id: row.graph_id,
    cards_revision: row.cards_revision,
    strokes_revision: row.strokes_revision,
    cards: row.cards ?? [],
    connectors: row.connectors ?? [],
    strokes: row.strokes ?? [],
    floating_scratchpad: row.floating_scratchpad ?? null,
    last_distilled_at: row.last_distilled_at ? row.last_distilled_at.toISOString() : null,
    last_distilled_revisions: row.last_distilled_revisions ?? null,
  };
}

function emptyBoard(graphId: string, nodeId: string): NodeBoard {
  return {
    node_id: nodeId,
    graph_id: graphId,
    cards_revision: 1,
    strokes_revision: 1,
    cards: [],
    connectors: [],
    strokes: [],
    floating_scratchpad: null,
    last_distilled_at: null,
    last_distilled_revisions: null,
  };
}

function normalizeCards(cards: BoardCard[]): BoardCard[] {
  return cards.map((card, index) => ({
    ...card,
    card_no: card.card_no || `#${index + 1}`,
  }));
}

function textCardsBody(cards: BoardCard[]): string {
  return cards
    .filter((card) => card.kind === "text" || card.kind === "markdown")
    .map((card) => card.content_md?.trim() ?? "")
    .filter(Boolean)
    .join("\n\n");
}

function imageSignature(cards: BoardCard[]): string {
  return canonicalJson(
    cards
      .filter((card) => card.kind === "image")
      .map((card) => ({ id: card.id, revision: card.revision ?? 1, asset_ref: card.asset_ref ?? null })),
  );
}

export async function readBoard(client: PoolClient, learner: string, nodeId: string): Promise<NodeBoard> {
  const node = await requireNode(client, learner, nodeId);
  const { rows } = await client.query<BoardRow>(
    "SELECT * FROM node_boards WHERE learner_id = $1 AND node_id = $2",
    [learner, nodeId],
  );
  return rows[0] ? rowToBoard(rows[0]) : emptyBoard(node.graph_id, nodeId);
}

export interface BoardPatch {
  cards?: BoardCard[];
  connectors?: BoardConnector[];
  strokes?: BoardStroke[];
  floating_scratchpad?: FloatingScratchpad | null;
  expected_cards_revision?: number;
  expected_strokes_revision?: number;
}

export async function saveBoard(
  client: PoolClient,
  learner: string,
  nodeId: string,
  patch: BoardPatch,
) {
  const node = await requireNode(client, learner, nodeId);
  await client.query(
    `INSERT INTO node_boards (learner_id, graph_id, node_id)
     VALUES ($1, $2, $3) ON CONFLICT (learner_id, node_id) DO NOTHING`,
    [learner, node.graph_id, nodeId],
  );
  const { rows } = await client.query<BoardRow>(
    "SELECT * FROM node_boards WHERE learner_id = $1 AND node_id = $2 FOR UPDATE",
    [learner, nodeId],
  );
  const current = rows[0]!;
  if (patch.expected_cards_revision !== undefined && patch.expected_cards_revision !== current.cards_revision) {
    throw new ApiError(409, "REVISION_CONFLICT", "黑板卡片版本已变化", {
      cards_revision: current.cards_revision,
      strokes_revision: current.strokes_revision,
    });
  }
  if (patch.expected_strokes_revision !== undefined && patch.expected_strokes_revision !== current.strokes_revision) {
    throw new ApiError(409, "REVISION_CONFLICT", "黑板画笔版本已变化", {
      cards_revision: current.cards_revision,
      strokes_revision: current.strokes_revision,
    });
  }

  const nextCards = patch.cards !== undefined ? normalizeCards(patch.cards) : current.cards;
  const nextConnectors = patch.connectors !== undefined ? patch.connectors : current.connectors;
  const nextStrokes = patch.strokes !== undefined ? patch.strokes : current.strokes;
  const nextScratchpad = patch.floating_scratchpad !== undefined
    ? patch.floating_scratchpad
    : current.floating_scratchpad;

  const cardRefs: Ref[] = [];
  for (const card of nextCards) {
    if (card.record_ref) cardRefs.push(card.record_ref);
    if (card.source_ref) cardRefs.push(card.source_ref);
    if (card.asset_ref) cardRefs.push(card.asset_ref);
  }
  if (cardRefs.length) await checkRefs(client, learner, cardRefs);

  const cardsChanged =
    canonicalJson(nextCards) !== canonicalJson(current.cards) ||
    canonicalJson(nextConnectors) !== canonicalJson(current.connectors) ||
    canonicalJson(nextScratchpad) !== canonicalJson(current.floating_scratchpad);
  const strokesChanged = canonicalJson(nextStrokes) !== canonicalJson(current.strokes);

  const nextCardsRev = current.cards_revision + Number(cardsChanged);
  const nextStrokesRev = current.strokes_revision + Number(strokesChanged);

  const { rows: updatedRows } = await client.query<BoardRow>(
    `UPDATE node_boards
     SET cards_revision = $3, strokes_revision = $4, cards = $5, connectors = $6,
         strokes = $7, floating_scratchpad = $8, updated_at = now()
     WHERE learner_id = $1 AND node_id = $2
     RETURNING *`,
    [learner, nodeId, nextCardsRev, nextStrokesRev, nextCards, nextConnectors, nextStrokes, nextScratchpad],
  );
  const board = rowToBoard(updatedRows[0]!);

  // Three-tier token-saving scan gate: ONLY on text/markdown card updates, NEVER on strokes.
  const nextTextBody = textCardsBody(nextCards);
  const prevTextBody = textCardsBody(current.cards);
  if (cardsChanged && nextTextBody !== prevTextBody && nextTextBody.length > 0) {
    const now = new Date();
    const preferences = await readPreferences(client, learner);
    const { rows: scanRows } = await client.query<{
      baseline_body: string; last_scan_at: Date | null;
    }>(
      "SELECT baseline_body, last_scan_at FROM expression_scan_state WHERE learner_id = $1 AND node_id = $2",
      [learner, nodeId],
    );
    const baseline = scanRows[0]?.baseline_body ?? "";
    await client.query(
      `INSERT INTO expression_scan_state (learner_id, node_id, last_saved_at, baseline_body)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (learner_id, node_id) DO UPDATE SET last_saved_at = excluded.last_saved_at`,
      [learner, nodeId, now, baseline],
    );
    const gate = evaluateScanGate({
      proactive_level: preferences.proactive_level,
      body_md: nextTextBody,
      previous_body_md: baseline,
      last_saved_at: new Date(now.getTime() - 61_000),
      last_scan_at: scanRows[0]?.last_scan_at ?? null,
      now,
    });
    if (!gate.passed) return { board, scan_gate: gate };
    const focus = await getFocus(client, learner);
    const jobId = await enqueueOperation(client, learner, node.graph_id, nodeId, {
      role: "teacher",
      operation: "workspace_scan",
      focus: focus ?? undefined,
      focus_node: node,
      allowed_refs: [{ kind: "node", id: node.id, revision: node.revision }, ...node.source_refs],
      node_id: nodeId,
      request: {
        focus,
        focus_node: node,
        text_cards: nextCards
          .filter((card) => card.kind === "text" || card.kind === "markdown")
          .map((card) => ({ card_id: card.id, card_no: card.card_no, content_md: card.content_md ?? "" })),
        diff: { before: baseline, after: nextTextBody },
        chars_delta: gate.chars_delta,
        saved_at: now.toISOString(),
        proactive_level: preferences.proactive_level,
      },
    }, new Date(now.getTime() + 60_000));
    await client.query(
      `UPDATE jobs SET status = 'failed', stage = 'finish', superseded_by = $3,
         error = '{"code":"SCAN_SUPERSEDED","message":"该节点已有更新的保存"}', updated_at = now()
       WHERE learner_id = $1 AND node_id = $2 AND kind = 'workspace_scan' AND status = 'queued' AND id <> $3`,
      [learner, nodeId, jobId],
    );
    return { board, scan_job_id: jobId, scan_gate: gate };
  }

  return { board };
}

export async function snapshotBoard(client: PoolClient, learner: string, board: NodeBoard): Promise<Ref> {
  const { rows } = await client.query<{ next_rev: number }>(
    `SELECT COALESCE(MAX(revision), 0) + 1 AS next_rev
     FROM board_snapshots WHERE learner_id = $1 AND id = $2`,
    [learner, board.node_id],
  );
  const revision = rows[0]!.next_rev;
  const doc = {
    id: board.node_id,
    revision,
    graph_id: board.graph_id,
    node_id: board.node_id,
    cards_revision: board.cards_revision,
    strokes_revision: board.strokes_revision,
    cards: board.cards,
    connectors: board.connectors,
    strokes: board.strokes,
    floating_scratchpad: board.floating_scratchpad,
  };
  await client.query(
    `INSERT INTO board_snapshots
       (learner_id, graph_id, node_id, id, revision, cards_revision, strokes_revision, document)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [learner, board.graph_id, board.node_id, board.node_id, revision, board.cards_revision, board.strokes_revision, doc],
  );
  return { kind: "board", id: board.node_id, revision };
}

export function boardHasDistillableChanges(board: NodeBoard): boolean {
  const hasContent =
    board.cards.length > 0 ||
    board.strokes.length > 0 ||
    Boolean(board.floating_scratchpad?.content_md?.trim());
  if (!hasContent) return false;
  if (!board.last_distilled_revisions) return true;
  return (
    board.cards_revision !== board.last_distilled_revisions.cards_revision ||
    board.strokes_revision !== board.last_distilled_revisions.strokes_revision
  );
}

export async function enqueueDistillBoard(
  client: PoolClient,
  learner: string,
  nodeId: string,
  options: { force?: boolean; trigger?: "manual" | "idle" | "leave" | "complete" | "delegated" } = {},
) {
  const node = await requireNode(client, learner, nodeId);
  const board = await readBoard(client, learner, nodeId);
  if (!options.force && !boardHasDistillableChanges(board)) {
    return { skipped: true as const, reason: "no_changes" };
  }
  const boardRef = await snapshotBoard(client, learner, board);
  const allowedRefs: Ref[] = [
    boardRef,
    { kind: "node", id: node.id, revision: node.revision },
    ...node.source_refs,
  ];
  for (const card of board.cards) {
    if (card.record_ref) allowedRefs.push(card.record_ref);
    if (card.source_ref) allowedRefs.push(card.source_ref);
  }
  const uniqueRefs = [...new Map(allowedRefs.map((ref) => [canonicalJson(ref), ref])).values()];
  const jobId = await enqueueOperation(client, learner, node.graph_id, nodeId, {
    role: "keeper",
    operation: "distill_board",
    focus_node: node,
    node_id: nodeId,
    allowed_refs: uniqueRefs,
    request: {
      node_ref: { kind: "node", id: node.id, revision: node.revision },
      objectives: node.objectives,
      knowledge_points: node.knowledge_points ?? [],
      board_ref: boardRef,
      cards_revision: board.cards_revision,
      strokes_revision: board.strokes_revision,
      cards: board.cards,
      connectors: board.connectors,
      strokes_count: board.strokes.length,
      floating_scratchpad: board.floating_scratchpad,
      trigger: options.trigger ?? "manual",
    },
  });
  await logKeeperActivity(client, {
    learnerId: learner,
    graphId: node.graph_id,
    nodeId,
    jobId,
    operation: "distill_board",
    status: "queued",
    summaryMd: `准备整理「${node.title}」黑板上的卡片与推导为干净笔记（不擦除黑板）。`,
    refs: [boardRef],
  });
  return { skipped: false as const, job_id: jobId, board_ref: boardRef };
}

export async function buildTeacherBoardContext(
  client: PoolClient,
  learner: string,
  nodeId: string,
  selection?: BoardSelection,
): Promise<Record<string, unknown> | undefined> {
  const { rows } = await client.query<BoardRow>(
    "SELECT * FROM node_boards WHERE learner_id = $1 AND node_id = $2",
    [learner, nodeId],
  );
  const row = rows[0];
  if (!row && !selection) return undefined;
  const board = row ? rowToBoard(row) : null;
  if (board && !board.cards.length && !board.strokes.length && !board.floating_scratchpad?.content_md?.trim() && !selection) {
    return undefined;
  }

  const cards = board?.cards ?? [];
  const connectors = board?.connectors ?? [];
  const structureSummary = cards.map((card, index) => ({
    card_no: card.card_no || `#${index + 1}`,
    card_id: card.id,
    kind: card.kind,
    bounds: { x: card.x, y: card.y, width: card.width, height: card.height },
    content_md: card.content_md ?? "",
    record_ref: card.record_ref ?? null,
    source_ref: card.source_ref ?? null,
  }));

  const currentStrokesRev = board?.strokes_revision ?? 1;
  const currentImgSig = imageSignature(cards);
  const strokesChanged = row ? row.last_teacher_strokes_revision !== currentStrokesRev : false;
  const imagesChanged = row ? row.last_teacher_image_signature !== currentImgSig : false;
  const visualAttached = Boolean(selection || (board && board.strokes.length > 0 && strokesChanged) || imagesChanged);

  if (row && visualAttached) {
    await client.query(
      `UPDATE node_boards
       SET last_teacher_strokes_revision = $3, last_teacher_image_signature = $4
       WHERE learner_id = $1 AND node_id = $2`,
      [learner, nodeId, currentStrokesRev, currentImgSig],
    );
  }

  const scratchpad = board?.floating_scratchpad;
  const scratchpadAttached = Boolean(
    visualAttached && scratchpad && (scratchpad.open || selection?.include_scratchpad) &&
    (scratchpad.content_md?.trim() || (scratchpad.strokes?.length ?? 0) > 0),
  );

  return {
    cards_revision: board?.cards_revision ?? 1,
    strokes_revision: currentStrokesRev,
    visual_attached: visualAttached,
    structure_summary: structureSummary,
    connectors,
    ...(visualAttached ? {
      set_of_mark_labels: structureSummary.map((item) => ({
        label: item.card_no,
        card_id: item.card_id,
        bounds: item.bounds,
      })),
      ...(selection ? { board_selection: selection } : {}),
      ...(scratchpadAttached ? { floating_scratchpad: scratchpad } : {}),
    } : {}),
  };
}
