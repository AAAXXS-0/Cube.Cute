import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { buildTeacherBoardContext, enqueueDistillBoard, readBoard } from "./board.ts";
import { checkCheckpoint, checkRefs, getFocus, getVersion, putVersion, readRef, requireNode, writeFocus } from "./db.ts";
import { ApiError, canonicalJson, versionRef } from "./model.ts";
import type { BoardSelection, Checkpoint, Focus, Independence, Ref, ResumeRequest, StudyNode, StudyRecord, StudyRoute, TeacherInput } from "./model.ts";
import { enqueue, publicJobColumns } from "./jobs.ts";
import { relatedForReview } from "./keeper.ts";
import { calculateRouteMastery, readMastery } from "./mastery.ts";
import { enqueueOperation } from "./operations.ts";
import { evaluateScanGate, readPreferences } from "./preferences.ts";
import { readGoalState } from "./study-goals.ts";
import { isExpression, readFeedbackState, reviewContext } from "./study-feedback.ts";
import { searchStudyRecords } from "./study-records.ts";

export const learnerRecordKinds = ["note", "explanation", "exercise"] as const;

function requireCurrent(current: Focus | null, nodeId?: string): Focus {
  if (!current || (nodeId !== undefined && current.node_id !== nodeId)) {
    throw new ApiError(409, "FOCUS_CHANGED", "请在当前学习节点提交", { focus: current });
  }
  return current;
}

async function storedCheckpoint(client: PoolClient, learner: string, nodeId: string): Promise<Checkpoint> {
  const { rows } = await client.query<{ checkpoint: Checkpoint }>(
    "SELECT checkpoint FROM node_checkpoints WHERE learner_id = $1 AND node_id = $2",
    [learner, nodeId],
  );
  return rows[0]?.checkpoint ?? { section_id: "start" };
}

export async function startFocus(
  client: PoolClient, learner: string, current: Focus | null, nodeId: string, checkpoint?: Checkpoint,
) {
  const node = await requireNode(client, learner, nodeId);
  const position = checkpoint ?? await storedCheckpoint(client, learner, nodeId);
  await checkCheckpoint(client, learner, nodeId, position);
  const changed = current?.node_id !== node.id;
  const focus: Focus = {
    graph_id: node.graph_id,
    node_id: node.id,
    revision: (current?.revision ?? 0) + Number(changed),
    checkpoint: position,
    lock: null,
  };
  await writeFocus(client, learner, focus);
  if (changed && current?.node_id) {
    const prefs = await readPreferences(client, learner);
    if (prefs.auto_distill_board) {
      await enqueueDistillBoard(client, learner, current.node_id, { trigger: "leave" });
    }
  }
  return { focus, node_ref: versionRef("node", node) };
}

export async function saveCheckpoint(
  client: PoolClient, learner: string, current: Focus | null, checkpoint: Checkpoint,
) {
  const focus = { ...requireCurrent(current), checkpoint };
  await checkCheckpoint(client, learner, focus.node_id, checkpoint);
  await writeFocus(client, learner, focus);
  return { focus };
}

export interface RecordInput {
  kind: typeof learnerRecordKinds[number];
  body_md: string;
  refs: Ref[];
  action: "save_draft" | "save" | "finish_expression";
  expected_focus_revision: number;
  independence?: Independence;
}

function newRecord(focus: Focus, kind: string, body: string, refs: Ref[]): StudyRecord {
  return {
    id: randomUUID(),
    revision: 1,
    graph_id: focus.graph_id,
    node_id: focus.node_id,
    kind,
    body_md: body,
    refs,
    created_at: new Date().toISOString(),
  };
}

export async function saveRecord(
  client: PoolClient, learner: string, current: Focus | null, input: RecordInput,
  target: { nodeId: string } | { recordId: string; baseRevision: number },
) {
  const focus = requireCurrent(current, "nodeId" in target ? target.nodeId : undefined);
  if (input.independence && input.kind !== "exercise") {
    throw new ApiError(422, "INVALID_INPUT", "独立程度只用于练习作答");
  }
  await checkRefs(client, learner, input.refs);
  let record = newRecord(focus, input.kind, input.body_md, input.refs);
  record.independence = input.independence;
  let reusesVersion = false;
  if ("recordId" in target) {
    const previous = await getVersion<StudyRecord>(client, learner, "record", target.recordId);
    if (!previous || !learnerRecordKinds.some((kind) => kind === previous.kind)) {
      throw new ApiError(404, "REF_UNAVAILABLE", "找不到可编辑的学习记录");
    }
    if (!previous.node_id) throw new ApiError(422, "INVALID_INPUT", "图级记录不能作为可编辑表达");
    requireCurrent(focus, previous.node_id);
    if (previous.revision !== target.baseRevision) {
      throw new ApiError(409, "REVISION_CONFLICT", "记录已经有更新的版本", {
        record_ref: versionRef("record", previous),
      });
    }
    if (input.kind === "exercise" && previous.kind === "exercise") {
      record.independence ??= previous.independence;
    }
    reusesVersion = input.action === "finish_expression" && previous.state !== "draft" &&
      previous.kind === record.kind && previous.body_md === record.body_md &&
      previous.independence === record.independence && canonicalJson(previous.refs) === canonicalJson(record.refs);
    record = reusesVersion ? previous : { ...record, id: previous.id, revision: previous.revision + 1 };
  }
  if (input.action === "save_draft") record.state = "draft";
  if (!reusesVersion) await putVersion(client, learner, focus.graph_id, "record", record, focus.node_id);
  const recordRef = versionRef("record", record);
  const now = new Date();
  const { rows: scanRows } = await client.query<{
    baseline_body: string; last_scan_at: Date | null;
  }>(
    "SELECT baseline_body, last_scan_at FROM expression_scan_state WHERE learner_id = $1 AND node_id = $2",
    [learner, focus.node_id],
  );
  const baseline = scanRows[0]?.baseline_body ?? "";
  await client.query(
    `INSERT INTO expression_scan_state (learner_id, node_id, last_saved_at, baseline_body)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (learner_id, node_id) DO UPDATE SET last_saved_at = excluded.last_saved_at`,
    [learner, focus.node_id, now, baseline],
  );
  if (input.action === "save") {
    const preferences = await readPreferences(client, learner);
    const gate = evaluateScanGate({
      proactive_level: preferences.proactive_level,
      body_md: record.body_md,
      previous_body_md: baseline,
      last_saved_at: new Date(now.getTime() - 61_000),
      last_scan_at: scanRows[0]?.last_scan_at ?? null,
      now,
    });
    if (!gate.passed) return { record_ref: recordRef, scan_gate: gate };
    const node = await requireNode(client, learner, focus.node_id);
    const jobId = await enqueueOperation(client, learner, focus.graph_id, focus.node_id, {
      role: "teacher", operation: "workspace_scan", focus, focus_node: node, target: record,
      allowed_refs: [recordRef, ...record.refs, ...node.source_refs],
      node_id: focus.node_id,
      request: {
        focus, focus_node: node, target_record_ref: recordRef, diff: { before: baseline, after: record.body_md },
        chars_delta: gate.chars_delta, saved_at: now.toISOString(), proactive_level: preferences.proactive_level,
      },
    }, new Date(now.getTime() + 60_000));
    await client.query(
      `UPDATE jobs SET status = 'failed', stage = 'finish', superseded_by = $3,
         error = '{"code":"SCAN_SUPERSEDED","message":"该节点已有更新的保存"}', updated_at = now()
       WHERE learner_id = $1 AND node_id = $2 AND kind = 'workspace_scan' AND status = 'queued' AND id <> $3`,
      [learner, focus.node_id, jobId],
    );
    return { record_ref: recordRef, job_id: jobId, scan_gate: gate };
  }
  if (input.action !== "finish_expression") return { record_ref: recordRef };

  const { rows } = await client.query<{ job_id: string }>(
    "SELECT job_id FROM expression_checks WHERE learner_id = $1 AND record_id = $2 AND record_revision = $3",
    [learner, record.id, record.revision],
  );
  if (rows[0]) return { record_ref: recordRef, job_id: rows[0].job_id };
  const context = await reviewContext(client, learner, record);
  const jobId = await enqueue(client, learner, "teacher_message", focus, {
    ...context, focus, focus_node: context.review.node, record, intent: "check",
  });
  await client.query(
    "INSERT INTO expression_checks (learner_id, record_id, record_revision, job_id) VALUES ($1, $2, $3, $4)",
    [learner, record.id, record.revision, jobId],
  );
  return { record_ref: recordRef, job_id: jobId };
}

export async function askTeacher(
  client: PoolClient, learner: string, current: Focus | null, body: string, refs: Ref[], intent: string,
  relatedSuggestionId?: string, boardSelection?: BoardSelection,
) {
  const focus = requireCurrent(current);
  const node = await requireNode(client, learner, focus.node_id);
  const referenceMaterials = [];
  for (const ref of refs) referenceMaterials.push({ ref, document: await readRef(client, learner, ref) });
  const question = newRecord(focus, "question", body, refs);
  await putVersion(client, learner, focus.graph_id, "record", question, focus.node_id);
  const contextRecords = intent === "ask" ? await searchStudyRecords(client, learner, focus.graph_id, body) : [];
  const selected = intent === "check" ? referenceMaterials.find(({ ref, document }) =>
    ref.kind === "record" && isExpression(document as StudyRecord)) : undefined;
  const review = selected ? await reviewContext(client, learner, selected.document as StudyRecord) : undefined;
  if (relatedSuggestionId && intent !== "check") {
    throw new ApiError(422, "INVALID_INPUT", "复核关联提示需要核查意图");
  }
  const related = relatedSuggestionId ? await relatedForReview(client, learner, relatedSuggestionId) : undefined;
  if (related) {
    for (const ref of [related.target_node_ref, related.source_ref]) {
      referenceMaterials.push({ ref, document: await readRef(client, learner, ref) });
    }
  }
  const combined = [...new Map([...referenceMaterials, ...(review?.reference_materials ?? [])]
    .map((entry) => [canonicalJson(entry.ref), entry])).values()];
  const boardContext = await buildTeacherBoardContext(client, learner, focus.node_id, boardSelection);
  const input: TeacherInput = {
    focus, focus_node: node, record: question, intent, context_records: contextRecords,
    reference_materials: combined, review: review?.review, related_review: related,
    ...(boardContext ? { board_context: boardContext } : {}),
  };
  const jobId = await enqueue(client, learner, "teacher_message", focus, input);
  const matches = intent === "ask" ? await searchStudyRecords(client, learner, focus.graph_id, body, "other_graphs") : [];
  const relatedJobId = matches.length ? await enqueue(client, learner, "keeper_related", focus, {
    focus, target_node_ref: versionRef("node", node), target_node: node, question, matches, teacher_job_id: jobId,
  }) : undefined;
  const reminders: string[] = [];
  if ((node.branch_depth ?? 0) >= 2) {
    reminders.push("这支讨论已经嵌套较深。可以继续，也可以随时返回上一层或直接回主线。");
  }
  if (node.kind === "branch") {
    const { rows } = await client.query<{ count: string }>(
      `SELECT count(DISTINCT id)::text AS count FROM object_revisions
       WHERE learner_id = $1 AND graph_id = $2 AND kind = 'node' AND document->>'kind' = 'branch'
         AND document->'mainline_node_ref'->>'id' = $3`,
      [learner, focus.graph_id, node.mainline_node_ref?.id ?? ""],
    );
    if (Number(rows[0]?.count ?? 0) >= 3) {
      reminders.push("这条支线已经连续推进多个节点。若目标已长成独立大纲，可以另开学习树并保留来路。");
    }
  }
  return {
    record_ref: versionRef("record", question), job_id: jobId, related_job_id: relatedJobId,
    ...(reminders.length ? { reminders } : {}),
  };
}

export async function requestVisualization(
  client: PoolClient,
  learner: string,
  current: Focus | null,
  body: string,
  refs: Ref[],
  visualStyle?: string,
) {
  const focus = requireCurrent(current);
  const node = await requireNode(client, learner, focus.node_id);
  await checkRefs(client, learner, refs);
  const question = newRecord(focus, "question", body, refs);
  await putVersion(client, learner, focus.graph_id, "record", question, focus.node_id);
  const allowed = [
    versionRef("record", question), versionRef("node", node), ...refs, ...node.source_refs,
    ...node.activities.flatMap((activity) => activity.source_refs ?? []),
  ];
  const jobId = await enqueueOperation(client, learner, focus.graph_id, focus.node_id, {
    role: "teacher",
    operation: "visualize",
    focus,
    focus_node: node,
    target: question,
    node_id: focus.node_id,
    allowed_refs: [...new Map(allowed.map((ref) => [canonicalJson(ref), ref])).values()],
    request: {
      focus,
      focus_node: node,
      request_md: body,
      explicit_refs: refs,
      ...(visualStyle ? { visual_style: visualStyle } : {}),
    },
  });
  return { record_ref: versionRef("record", question), job_id: jobId };
}

export async function openBranch(
  client: PoolClient, learner: string, current: Focus | null,
  body: { title: string; question_md: string; origin_refs: Ref[]; checkpoint: Checkpoint; parent_branch_id?: string },
) {
  const origin = requireCurrent(current);
  const originNode = await requireNode(client, learner, origin.node_id);
  if (body.parent_branch_id && body.parent_branch_id !== origin.node_id) {
    throw new ApiError(422, "INVALID_INPUT", "嵌套支线的父支线必须是当前焦点");
  }
  await checkRefs(client, learner, body.origin_refs);
  await checkCheckpoint(client, learner, origin.node_id, body.checkpoint);
  let question: StudyRecord | undefined;
  for (const ref of body.origin_refs.filter((entry) => entry.kind === "record")) {
    const candidate = await readRef(client, learner, ref) as StudyRecord;
    if (candidate.node_id === origin.node_id && candidate.kind === "question" &&
      candidate.body_md === body.question_md) {
      question = candidate;
      break;
    }
  }
  if (!question) {
    question = newRecord(origin, "question", body.question_md, body.origin_refs);
    await putVersion(client, learner, origin.graph_id, "record", question, origin.node_id);
  }
  const branch: StudyNode = {
    id: randomUUID(),
    graph_id: origin.graph_id,
    revision: 1,
    kind: "branch",
    title: body.title,
    objectives: [{ id: randomUUID(), text: body.question_md }],
    reading: null,
    activities: [],
    source_refs: [],
    origin_node_ref: versionRef("node", originNode),
    origin_refs: body.origin_refs,
    origin_checkpoint: body.checkpoint,
    origin_question_ref: versionRef("record", question),
    ...(originNode.kind === "branch" ? { parent_branch_id: originNode.id } : {}),
    branch_depth: (originNode.branch_depth ?? 0) + 1,
    mainline_node_ref: originNode.kind === "branch" ? originNode.mainline_node_ref : versionRef("node", originNode),
    mainline_question_ref: originNode.kind === "branch" ? originNode.mainline_question_ref : versionRef("record", question),
  };
  await putVersion(client, learner, origin.graph_id, "node", branch);
  const focus: Focus = {
    ...origin,
    node_id: branch.id,
    revision: origin.revision + 1,
    checkpoint: { section_id: "start" },
  };
  await writeFocus(client, learner, { ...origin, checkpoint: body.checkpoint });
  await writeFocus(client, learner, focus);
  const { origin_question_ref: _, ...publicBranch } = branch;
  return { branch: publicBranch, focus };
}

export async function returnFromBranch(
  client: PoolClient, learner: string, current: Focus | null, branchId: string, toMainline = false,
) {
  const branchFocus = requireCurrent(current, branchId);
  const branch = await requireNode(client, learner, branchId);
  if (branch.kind !== "branch" || !branch.origin_node_ref || !branch.origin_checkpoint || !branch.origin_question_ref) {
    throw new ApiError(422, "INVALID_INPUT", "该节点没有可返回的支线起点");
  }
  const returnRef = toMainline && branch.mainline_node_ref ? branch.mainline_node_ref : branch.origin_node_ref;
  const origin = await readRef(client, learner, returnRef) as StudyNode;
  const questionRef = toMainline && branch.mainline_question_ref ? branch.mainline_question_ref : branch.origin_question_ref;
  const question = await readRef(client, learner, questionRef) as StudyRecord;
  const { rows } = await client.query<{ document: StudyRecord }>(
    `SELECT document FROM (
       SELECT DISTINCT ON (id) document, id FROM object_revisions
       WHERE learner_id = $1 AND kind = 'record' AND node_id = $2
         AND document->>'state' IS DISTINCT FROM 'draft' AND document->>'kind' = ANY($3::text[])
       ORDER BY id, revision DESC
     ) saved ORDER BY (document->>'created_at')::timestamptz DESC, id DESC LIMIT 10`,
    [learner, branchId, learnerRecordKinds],
  );
  const records = rows.map(({ document }) => document);
  const focus: Focus = {
    graph_id: origin.graph_id,
    node_id: origin.id,
    revision: branchFocus.revision + 1,
    checkpoint: branch.origin_checkpoint,
    lock: null,
  };
  const allowed = [
    versionRef("record", question), ...records.map((record) => versionRef("record", record)),
    ...origin.source_refs, ...question.refs, ...records.flatMap((record) => record.refs),
  ];
  const refs = [...new Map(allowed.map((ref) => [canonicalJson(ref), ref])).values()];
  const request: ResumeRequest = {
    schema_version: "1.0",
    workflow: "resume_branch",
    request_id: randomUUID(),
    input: { focus, focus_node: origin, origin_question: question, branch_records: records, allowed_refs: refs },
  };
  await writeFocus(client, learner, focus);
  const jobId = await enqueue(client, learner, "resume_branch", focus, request);
  const conflictJobId = records.length
    ? await enqueueOperation(client, learner, focus.graph_id, focus.node_id, {
      role: "keeper",
      operation: "find_conflict",
      focus,
      focus_node: origin,
      node_id: focus.node_id,
      allowed_refs: refs,
      request: {
        focus, focus_node: origin, concept_md: question.body_md,
        statements: records.map((record) => ({
          record_ref: versionRef("record", record),
          node_ref: { kind: "node", id: branch.id, revision: branch.revision },
          branch_origin_ref: branch.origin_node_ref,
          excerpt_md: record.body_md.slice(0, 2_000),
        })),
      },
    })
    : undefined;
  const eventId = randomUUID();
  await client.query(
    `INSERT INTO branch_returns (id, learner_id, graph_id, branch_id, restored_focus, job_id, to_mainline)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [eventId, learner, focus.graph_id, branchId, focus, jobId, toMainline],
  );
  return {
    focus, return_event_id: eventId, job_id: jobId, to_mainline: toMainline,
    ...(conflictJobId ? { conflict_job_id: conflictJobId } : {}),
  };
}

async function graphProgress(client: PoolClient, learner: string, graphId: string) {
  const { rows: routeRows } = await client.query<{ document: StudyRoute }>(
    `SELECT DISTINCT ON (id) document FROM object_revisions
     WHERE learner_id = $1 AND graph_id = $2 AND kind = 'route' ORDER BY id, revision DESC`,
    [learner, graphId],
  );
  const { rows: completions } = await client.query<{ node_id: string; marked_at: Date }>(
    "SELECT node_id, marked_at FROM node_completions WHERE learner_id = $1 AND graph_id = $2 ORDER BY node_id",
    [learner, graphId],
  );
  const routes = routeRows.map(({ document }) => document);
  const marked = new Set(completions.map(({ node_id }) => node_id));
  const mastery = await readMastery(client, learner, graphId);
  const route_progress = routes.map((route) => ({
    completed_count: route.counted_node_ids.filter((id) => marked.has(id)).length,
    counted_count: route.counted_node_ids.length,
    ...calculateRouteMastery(route, mastery.nodes),
  }));
  return { routes, completions, route_progress, mastery };
}

export async function workspace(client: PoolClient, learner: string, graphId?: string, nodeId?: string) {
  const focus = await getFocus(client, learner);
  const node = nodeId ? await requireNode(client, learner, nodeId) : undefined;
  const selectedGraph = graphId ?? node?.graph_id ?? focus?.graph_id;
  const { rows } = await client.query<{ id: string; document: object }>(
    "SELECT id, document FROM graphs WHERE learner_id = $1 ORDER BY id",
    [learner],
  );
  const graph = rows.find(({ id }) => id === selectedGraph)?.document;
  if ((selectedGraph && !graph) || (node && node.graph_id !== selectedGraph)) {
    throw new ApiError(404, "REF_UNAVAILABLE", "找不到该学习图或节点");
  }
  const selectedNode = node ?? (focus && focus.graph_id === selectedGraph
    ? await requireNode(client, learner, focus.node_id)
    : undefined);
  const progress = selectedGraph
    ? await graphProgress(client, learner, selectedGraph)
    : { routes: [], completions: [], route_progress: [], mastery: { graph_id: "", nodes: [] } };
  const goalState = selectedGraph ? await readGoalState(client, learner, selectedGraph) : { candidates: [], milestones: [] };
  const nodes = selectedGraph ? (await client.query(
    `SELECT DISTINCT ON (id) id, revision, document->>'title' AS title, document->>'kind' AS kind
     FROM object_revisions WHERE learner_id = $1 AND graph_id = $2 AND kind = 'node'
     ORDER BY id, revision DESC`, [learner, selectedGraph],
  )).rows : [];
  const { rows: jobs } = await client.query(
    `SELECT ${publicJobColumns} FROM jobs
     WHERE learner_id = $1 AND ($2::text IS NULL OR graph_id = $2)
     ORDER BY created_at DESC, id DESC LIMIT 20`,
    [learner, selectedGraph ?? null],
  );
  const preferences = await readPreferences(client, learner);
  const { rows: visualAids } = selectedNode ? await client.query<{ document: StudyRecord }>(
    `SELECT DISTINCT ON (id) document FROM object_revisions
     WHERE learner_id = $1 AND node_id = $2 AND kind = 'record' AND document->>'kind' = 'visual_aid'
     ORDER BY id, revision DESC`, [learner, selectedNode.id],
  ) : { rows: [] };
  const mastery = progress.mastery as {
    mastery_score?: number; assessed_count?: number; total_objective_count?: number;
  };
  const board = selectedNode ? await readBoard(client, learner, selectedNode.id) : undefined;
  return {
    focus, preferences, graphs: rows.map(({ document }) => document), graph, node: selectedNode, board,
    ...progress, ...goalState, nodes, jobs,
    visual_aids: visualAids.map(({ document }) => document),
    mastery_summary: {
      mastery_score: mastery.mastery_score ?? 0,
      assessed_count: mastery.assessed_count ?? 0,
      total_objective_count: mastery.total_objective_count ?? 0,
    },
  };
}

export async function setCompletion(client: PoolClient, learner: string, nodeId: string, completed: boolean) {
  const node = await requireNode(client, learner, nodeId);
  const graphId = node.graph_id;
  if (completed) {
    await client.query(
      `INSERT INTO node_completions (learner_id, graph_id, node_id) VALUES ($1, $2, $3)
       ON CONFLICT DO NOTHING`,
      [learner, graphId, nodeId],
    );
    const prefs = await readPreferences(client, learner);
    if (prefs.auto_distill_board) {
      await enqueueDistillBoard(client, learner, nodeId, { trigger: "complete" });
    }
  } else {
    await client.query("DELETE FROM node_completions WHERE learner_id = $1 AND node_id = $2", [learner, nodeId]);
  }
  const { completions, route_progress } = await graphProgress(client, learner, graphId);
  return {
    completion: completions.find((entry) => entry.node_id === nodeId) ?? null,
    route_progress,
  };
}

export async function nodeHistory(
  client: PoolClient, learner: string, nodeId: string, cursor?: string, includeInternal = false,
) {
  await requireNode(client, learner, nodeId);
  const pageSize = 50;
  const { rows } = await client.query<{ id: string; document: StudyRecord }>(
    `SELECT DISTINCT ON (id) id, document FROM object_revisions
     WHERE learner_id = $1 AND node_id = $2 AND kind = 'record' AND ($3::text IS NULL OR id > $3)
       AND ($4::boolean OR document->>'visibility' IS DISTINCT FROM 'internal')
     ORDER BY id, revision DESC LIMIT $5`,
    [learner, nodeId, cursor ?? null, includeInternal, pageSize + 1],
  );
  const page = rows.slice(0, pageSize);
  const { rows: returnEvents } = await client.query(
    `SELECT id, branch_id, restored_focus, job_id, to_mainline, returned_at FROM branch_returns
     WHERE learner_id = $1 AND (branch_id = $2 OR restored_focus->>'node_id' = $2)
     ORDER BY returned_at DESC, id DESC LIMIT 50`,
    [learner, nodeId],
  );
  return {
    records: page.map(({ document }) => document),
    next_cursor: rows.length > pageSize ? page.at(-1)?.id : null,
    return_events: returnEvents,
    ...await readFeedbackState(client, learner, nodeId),
  };
}
