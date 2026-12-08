import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { getFocus, putVersion, readRef, requireNode, transaction } from "./db.ts";
import { readMastery } from "./mastery.ts";
import { ApiError, canonicalJson, hasText, isObject, versionRef } from "./model.ts";
import type { Focus, Ref, Source, StudyNode, StudyRecord, StudyRoute } from "./model.ts";
import { rankSemantically } from "./semantic.ts";

export const toolNames = [
  "search_study_records",
  "read_reference",
  "list_source_structure",
  "search_public_sources",
  "read_public_source",
  "get_learning_state",
  "search_learner_statements",
  "list_relations",
  "list_related_hints",
  "read_hint",
  "get_focus_origin",
  "list_pending_expressions",
] as const;

export type ToolName = typeof toolNames[number];

export interface ToolContext {
  pool: Pool;
  learner: string;
  graphId: string;
  focus: Focus | null;
  role: "teacher" | "keeper";
  operation: string;
  examAttemptId?: string;
  citableRefs: Set<string>;
  publicCandidateIds: Set<string>;
  env?: NodeJS.ProcessEnv;
}

export type ToolResponse = { data: object } | { error: { code: string; message: string; details: object } };

function failure(error: unknown): ToolResponse {
  if (error instanceof ApiError) {
    return { error: { code: error.code, message: error.message, details: error.details } };
  }
  return { error: { code: "TOOL_UNAVAILABLE", message: "教学工具暂时不可用", details: {} } };
}

function argumentObject(args: unknown): Record<string, unknown> {
  if (!isObject(args)) throw new ApiError(422, "INVALID_INPUT", "工具参数必须是对象");
  return args;
}

function textArgument(args: Record<string, unknown>, name: string): string {
  const value = args[name];
  if (!hasText(value) || value.length > 4_000) {
    throw new ApiError(422, "INVALID_INPUT", `工具参数 ${name} 无效`);
  }
  return value;
}

function limitArgument(args: Record<string, unknown>, fallback = 5): number {
  const value = args.limit;
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 10) {
    throw new ApiError(422, "INVALID_INPUT", "工具参数 limit 必须在 1 到 10 之间");
  }
  return Number(value);
}

function refArgument(args: Record<string, unknown>, name: string): Ref {
  const value = args[name];
  if (!isObject(value) || typeof value.kind !== "string" || typeof value.id !== "string" ||
    !Number.isInteger(value.revision) || Number(value.revision) < 1) {
    throw new ApiError(422, "INVALID_INPUT", `工具参数 ${name} 不是有效引用`);
  }
  return value as unknown as Ref;
}

function excerpt(text: string, query?: string): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (!query) return normalized.slice(0, 360);
  const index = normalized.toLowerCase().indexOf(query.toLowerCase().slice(0, 40));
  return normalized.slice(Math.max(0, index - 100), Math.max(0, index - 100) + 360);
}

async function latestDocuments<T>(client: PoolClient, learner: string, kind: string, graphId?: string) {
  const { rows } = await client.query<{ id: string; document: T }>(
    `SELECT DISTINCT ON (id) id, document FROM object_revisions
     WHERE learner_id = $1 AND kind = $2 AND ($3::text IS NULL OR graph_id = $3)
     ORDER BY id, revision DESC LIMIT 400`,
    [learner, kind, graphId ?? null],
  );
  return rows;
}

async function latestNodeRef(client: PoolClient, learner: string, nodeId: string): Promise<Ref> {
  const node = await requireNode(client, learner, nodeId);
  return versionRef("node", node);
}

async function feedbackForRecord(client: PoolClient, learner: string, record: StudyRecord) {
  const { rows } = await client.query<{
    id: string; resolution: object | null;
    document: StudyRecord & { category?: string; severity?: string; anchor_quote?: string; hint_md?: string };
  }>(
    `SELECT item.id, item.resolution, feedback.document
     FROM learning_feedback item
     JOIN object_revisions feedback ON feedback.learner_id = item.learner_id AND feedback.kind = 'record'
       AND feedback.id = item.id AND feedback.revision = 1
     WHERE item.learner_id = $1 AND item.target_record_id = $2 AND item.target_record_revision = $3
     ORDER BY item.created_at DESC, item.id`,
    [learner, record.id, record.revision],
  );
  const corrected = rows.flatMap(({ resolution }) => isObject(resolution) && isObject(resolution.corrected_record_ref)
    ? [resolution.corrected_record_ref as unknown as Ref] : [])[0];
  return {
    feedbackRefs: rows.map(({ id }) => ({ kind: "record" as const, id, revision: 1 })),
    feedback: rows[0] ? {
      ref: { kind: "record" as const, id: rows[0].id, revision: 1 },
      category: rows[0].document.category ?? "",
      severity: rows[0].document.severity ?? "",
      anchor_quote: rows[0].document.anchor_quote ?? "",
      hint_md: rows[0].document.hint_md ?? "",
      resolved: rows[0].resolution !== null,
    } : undefined,
    correctedBy: corrected,
  };
}

async function searchRecords(
  client: PoolClient,
  context: ToolContext,
  args: Record<string, unknown>,
  statementsOnly: boolean,
): Promise<ToolResponse> {
  const query = textArgument(args, "query");
  const scope = typeof args.scope === "string" ? args.scope : "focus_node";
  if (!["focus_node", "focus_related", "focus_graph", "learner_history"].includes(scope)) {
    throw new ApiError(422, "INVALID_INPUT", "工具参数 scope 无效");
  }
  const limit = limitArgument(args);
  const graphId = scope === "learner_history" ? undefined : context.graphId;
  let records = (await latestDocuments<StudyRecord>(client, context.learner, "record", graphId))
    .filter(({ document }) => document.state !== "draft");
  let sources = statementsOnly ? [] : await latestDocuments<Source>(client, context.learner, "source", graphId);
  if (scope === "focus_node" || scope === "focus_related") {
    const focusNodeId = context.focus?.node_id;
    const nodeIds = new Set<string>(focusNodeId ? [focusNodeId] : []);
    if (focusNodeId && scope === "focus_related") {
      const routes = await latestDocuments<StudyRoute>(client, context.learner, "route", context.graphId);
      for (const { document } of routes) {
        for (const edge of document.edges) {
          if (edge.from_node_id === focusNodeId) nodeIds.add(edge.to_node_id);
          if (edge.to_node_id === focusNodeId) nodeIds.add(edge.from_node_id);
        }
      }
    }
    const nodes = (await latestDocuments<StudyNode>(client, context.learner, "node", context.graphId))
      .map(({ document }) => document).filter(({ id }) => nodeIds.has(id));
    const sourceIds = new Set(nodes.flatMap(({ source_refs }) => source_refs.map(({ id }) => id)));
    records = records.filter(({ document }) => document.node_id !== null && nodeIds.has(document.node_id));
    for (const { document } of records) {
      for (const ref of document.refs) if (ref.kind === "source") sourceIds.add(ref.id);
    }
    sources = sources.filter(({ id }) => sourceIds.has(id));
  }
  const { rows: sourceFiles } = statementsOnly ? { rows: [] } : await client.query<{
    id: string; sections: { title: string; text_md: string }[] | null;
  }>(
    `SELECT DISTINCT ON (id) id, sections FROM source_files
     WHERE learner_id = $1 AND ($2::text IS NULL OR graph_id = $2)
     ORDER BY id, revision DESC`,
    [context.learner, graphId ?? null],
  );
  const sourceSections = new Map(sourceFiles.map((file) => [file.id, file.sections ?? []]));
  const candidates = [
    ...records.filter(({ document }) => !statementsOnly || ["note", "explanation", "exercise", "question"].includes(document.kind))
      .map(({ id, document }) => ({ id: `record:${id}`, text: document.body_md, document })),
    ...sources.map(({ id, document }) => ({
      id: `source:${id}`,
      text: [document.title, document.content_md, ...(document.sections ?? []).map(({ excerpt_md }) => excerpt_md),
        ...(sourceSections.get(id) ?? []).map(({ text_md }) => text_md)].filter(Boolean).join("\n"),
      document,
    })),
  ].filter(({ text }) => text.trim().length > 0);
  const ranked = await rankSemantically(query, candidates.map(({ id, text }) => ({ id, text })), context.env);
  const score = new Map(ranked.map(({ id, score }) => [id, score]));
  const matches = candidates
    .map((candidate) => ({ ...candidate, score: score.get(candidate.id) ?? 0 }))
    .filter(({ score }) => score > 0.04)
    .sort((left, right) => right.score - left.score)
    .slice(0, limit);
  return {
    data: {
      matches: await Promise.all(matches.map(async ({ id, document }) => {
        if (id.startsWith("record:")) {
          const record = document as StudyRecord;
          const ref = versionRef("record", record);
          const feedback = await feedbackForRecord(client, context.learner, record);
          const item: Record<string, unknown> = {
            ref, record_kind: record.kind, title: record.kind, excerpt_md: excerpt(record.body_md, query),
            ...(feedback.correctedBy ? { corrected_by_ref: feedback.correctedBy } : {}),
          };
          if (statementsOnly) {
            const recordNode = record.node_id ? await requireNode(client, context.learner, record.node_id) : undefined;
            item.record_ref = ref;
            item.node_ref = recordNode ? versionRef("node", recordNode) : null;
            item.branch_origin_ref = recordNode?.origin_node_ref ?? null;
            item.excerpt_md = excerpt(record.body_md, query);
            if (args.include_feedback !== false && feedback.feedback) item.feedback = feedback.feedback;
          }
          return item;
        }
        const source = document as Source;
        const body = source.content_md ?? source.sections?.map(({ excerpt_md }) => excerpt_md).join("\n") ??
          (sourceSections.get(source.id) ?? []).map(({ text_md }) => text_md).join("\n");
        return { ref: versionRef("source", source), title: source.title ?? source.id, excerpt_md: excerpt(body, query) };
      })),
    },
  };
}

async function readReference(client: PoolClient, context: ToolContext, ref: Ref): Promise<ToolResponse> {
  if (ref.kind === "exam_item") {
    if (!context.examAttemptId) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该题所在的场次");
    const { rows } = await client.query<{ items: { id: string; revision: number; prompt_md: string; objective_ids: string[]; source_refs: Ref[] }[] }>(
      "SELECT items FROM exam_attempts WHERE learner_id = $1 AND id = $2",
      [context.learner, context.examAttemptId],
    );
    const item = rows[0]?.items.find(({ id, revision }) => id === ref.id && revision === ref.revision);
    if (!item) throw new ApiError(404, "REF_UNAVAILABLE", "该题版本不可用");
    context.citableRefs.add(canonicalJson(ref));
    return { data: { ref, title: item.id, prompt_md: item.prompt_md, objective_ids: item.objective_ids, source_refs: item.source_refs } };
  }
  const document = await readRef(client, context.learner, ref);
  context.citableRefs.add(canonicalJson(ref));
  if (ref.kind === "source") {
    const source = document as Source & { excerpt_md?: string; locator?: object };
    const body = source.excerpt_md ?? source.content_md ??
      source.sections?.map(({ excerpt_md }) => excerpt_md).join("\n\n") ?? "";
    return { data: {
      ref, title: source.title ?? source.id, body_md: body,
      locator: ref.locator ?? {}, refs: source.sections?.map(({ title }) => ({ ...ref, locator: { section: title } })) ?? [],
    } };
  }
  if (ref.kind === "record") {
    const record = document as StudyRecord;
    const feedback = await feedbackForRecord(client, context.learner, record);
    return { data: {
      ref, title: record.kind, record_kind: record.kind, body_md: record.body_md, visibility: record.visibility ?? "public",
      feedback_refs: feedback.feedbackRefs, refs: record.refs,
      ...(feedback.correctedBy ? { corrected_by_ref: feedback.correctedBy } : {}),
    } };
  }
  if (ref.kind === "node") {
    const node = document as StudyNode;
    const { rows } = await client.query<{ document: StudyRoute }>(
      `SELECT DISTINCT ON (id) document FROM object_revisions
       WHERE learner_id = $1 AND graph_id = $2 AND kind = 'route' ORDER BY id, revision DESC`,
      [context.learner, node.graph_id],
    );
    return { data: {
      ref, title: node.title, kind: node.kind, objectives: node.objectives, knowledge_points: node.knowledge_points ?? [],
      reading: node.reading ?? {}, activities: node.activities, source_refs: node.source_refs,
      prerequisite_edges: rows.flatMap(({ document }) => document.edges.filter((edge) =>
        edge.kind === "prerequisite" && edge.to_node_id === node.id).map((edge) => ({
          kind: edge.kind, from: edge.from_node_id, to: edge.to_node_id, reason_md: edge.reason_md ?? "",
        }))),
    } };
  }
  const route = document as StudyRoute;
  return { data: {
    ref, title: route.title, kind: route.kind, node_ids: route.node_ids, counted_node_ids: route.counted_node_ids,
    edges: route.edges,
  } };
}

async function listSourceStructure(client: PoolClient, context: ToolContext, ref: Ref): Promise<ToolResponse> {
  if (ref.kind !== "source") throw new ApiError(422, "INVALID_INPUT", "source_ref 必须引用来源");
  const source = await readRef(client, context.learner, { ...ref, locator: undefined });
  const { rows } = await client.query<{ sections: { title: string; page?: number; label?: string; line_start?: number; line_end?: number }[] | null }>(
    "SELECT sections FROM source_files WHERE learner_id = $1 AND id = $2 AND revision = $3",
    [context.learner, ref.id, ref.revision],
  );
  const sections: { title: string; page?: number; label?: string; line_start?: number; line_end?: number }[] =
    rows[0]?.sections ?? (source as Source).sections?.map(({ title }) => ({ title })) ?? [];
  return { data: { sections: sections.map((section) => ({
    title: section.title,
    locator: section.page !== undefined
      ? { page: section.page, ...(section.label ? { label: section.label } : {}) }
      : { section: section.title, ...(section.line_start ? { line_start: section.line_start } : {}),
        ...(section.line_end ? { line_end: section.line_end } : {}) },
  })) } };
}

async function searchPublicSources(context: ToolContext, args: Record<string, unknown>): Promise<ToolResponse> {
  const query = textArgument(args, "query");
  const limit = limitArgument(args);
  const endpoint = context.env?.PUBLIC_SEARCH_URL;
  if (!endpoint) throw new ApiError(503, "TOOL_UNAVAILABLE", "公开资料检索服务尚未配置");
  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, limit }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new ApiError(503, "TOOL_UNAVAILABLE", "公开资料检索服务不可用");
  const body = await response.json() as { matches?: unknown };
  if (!Array.isArray(body.matches)) throw new ApiError(503, "TOOL_UNAVAILABLE", "公开资料检索结果无效");
  const matches = body.matches.slice(0, limit).map((entry) => {
    if (!isObject(entry) || !hasText(entry.title) || !hasText(entry.url) || typeof entry.excerpt_md !== "string") {
      throw new ApiError(503, "TOOL_UNAVAILABLE", "公开资料检索结果无效");
    }
    return { candidate_id: randomUUID(), title: entry.title, url: entry.url, excerpt_md: entry.excerpt_md };
  });
  await transaction(context.pool, async (client) => {
    for (const match of matches) {
      await client.query(
        `INSERT INTO public_source_candidates (learner_id, id, query, title, url, excerpt_md)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [context.learner, match.candidate_id, query, match.title, match.url, match.excerpt_md],
      );
      context.publicCandidateIds.add(match.candidate_id);
    }
  });
  return { data: { matches } };
}

function htmlToMarkdown(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<\/(p|div|section|article|h[1-6]|li)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

async function readPublicSource(
  pool: Pool,
  context: ToolContext,
  args: Record<string, unknown>,
): Promise<ToolResponse> {
  const candidateId = textArgument(args, "candidate_id");
  if (!context.publicCandidateIds.has(candidateId)) {
    throw new ApiError(404, "REF_UNAVAILABLE", "公开候选必须来自本次检索");
  }
  const candidate = await pool.query<{ title: string; url: string }>(
    "SELECT title, url FROM public_source_candidates WHERE learner_id = $1 AND id = $2",
    [context.learner, candidateId],
  );
  if (!candidate.rows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "公开候选不存在");
  const response = await fetch(candidate.rows[0].url, { redirect: "error", signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new ApiError(503, "TOOL_UNAVAILABLE", "公开来源正文暂时无法读取");
  const body = htmlToMarkdown(await response.text()).slice(0, 200_000);
  if (!body) throw new ApiError(503, "TOOL_UNAVAILABLE", "公开来源没有可用正文");
  const section = typeof args.section === "string" ? args.section : "全文";
  const accessedAt = new Date().toISOString();
  const source: Source = {
    id: randomUUID(), revision: 1, title: candidate.rows[0].title, url: candidate.rows[0].url,
    media_type: "text/html", accessed_at: accessedAt, content_md: body,
    sections: [{ title: section, excerpt_md: body.slice(0, 20_000) }],
  };
  await transaction(pool, async (client) => {
    await putVersion(client, context.learner, context.graphId, "source", source);
  });
  const ref: Ref = { kind: "source", id: source.id, revision: 1, locator: { section } };
  context.citableRefs.add(canonicalJson(ref));
  return { data: { ref, title: source.title, url: source.url, accessed_at: accessedAt, body_md: body } };
}

async function learningState(client: PoolClient, context: ToolContext, args: Record<string, unknown>): Promise<ToolResponse> {
  const nodeRef = args.node_ref ? refArgument(args, "node_ref") : context.focus
    ? await latestNodeRef(client, context.learner, context.focus.node_id)
    : undefined;
  if (!nodeRef && !args.objective_id && !args.scope) {
    throw new ApiError(422, "INVALID_INPUT", "至少给出 node_ref、objective_id 或 scope");
  }
  const node = nodeRef ? await requireNode(client, context.learner, nodeRef.id) : undefined;
  const graphId = node?.graph_id ?? context.graphId;
  const mastery = await readMastery(client, context.learner, graphId, node?.id);
  const current = mastery.nodes[0];
  const completion = await client.query<{ exists: boolean }>(
    "SELECT EXISTS (SELECT 1 FROM node_completions WHERE learner_id = $1 AND node_id = $2) AS exists",
    [context.learner, node?.id ?? ""],
  );
  const { rows: difficulties } = await client.query<{
    id: string; resolution: object | null; target_record_id: string; target_record_revision: number;
    document: StudyRecord & { category?: string; severity?: string; anchor_quote?: string; hint_md?: string };
  }>(
    `SELECT item.id, item.resolution, item.target_record_id, item.target_record_revision, feedback.document
     FROM learning_feedback item
     JOIN object_revisions feedback ON feedback.learner_id = item.learner_id AND feedback.kind = 'record'
       AND feedback.id = item.id AND feedback.revision = 1
     WHERE item.learner_id = $1 AND item.graph_id = $2 AND ($3::text IS NULL OR item.node_id = $3)`,
    [context.learner, graphId, node?.id ?? null],
  );
  const { rows: routes } = await client.query<{ document: StudyRoute }>(
    `SELECT DISTINCT ON (id) document FROM object_revisions
     WHERE learner_id = $1 AND graph_id = $2 AND kind = 'route' ORDER BY id, revision DESC`,
    [context.learner, graphId],
  );
  const prerequisites: {
    node_ref: Ref; completed: boolean; used_by_objective_id: string; reason_md: string;
  }[] = [];
  if (node) {
    for (const { document } of routes) {
      for (const edge of document.edges.filter((entry) =>
        entry.kind === "prerequisite" && entry.to_node_id === node.id)) {
        prerequisites.push({
          node_ref: await latestNodeRef(client, context.learner, edge.from_node_id),
          completed: false,
          used_by_objective_id: edge.target_objective_id ?? current?.objectives[0]?.objective_id ?? "",
          reason_md: edge.reason_md ?? "",
        });
      }
    }
  }
  for (const prerequisite of prerequisites) {
    const { rows } = await client.query<{ exists: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM node_completions WHERE learner_id = $1 AND node_id = $2) AS exists",
      [context.learner, prerequisite.node_ref.id],
    );
    prerequisite.completed = rows[0].exists;
  }
  return { data: {
    completion: node ? completion.rows[0].exists : false,
    evidence: current?.objectives.flatMap(({ evidence }) => evidence.map((item) => ({
      objective_id: item.objective_id, independence: item.independence, demonstrated: item.demonstrated,
      record_ref: item.record_ref, assessment_md: item.assessment_md,
    }))) ?? [],
    difficulties: difficulties.map(({ id, resolution, target_record_id, target_record_revision, document }) => ({
      feedback_ref: { kind: "record", id, revision: 1 },
      target_record_ref: { kind: "record", id: target_record_id, revision: target_record_revision },
      category: document.category, severity: document.severity, anchor_quote: document.anchor_quote ?? "",
      hint_md: document.hint_md ?? "", resolved: resolution !== null,
    })),
    prerequisites,
  } };
}

async function listRelations(client: PoolClient, context: ToolContext, args: Record<string, unknown>): Promise<ToolResponse> {
  if (!args.node_ref && !args.knowledge_point_id && !args.kind && !args.scope) {
    throw new ApiError(422, "INVALID_INPUT", "至少给出 node_ref、knowledge_point_id、kind 或 scope");
  }
  const nodeRef = args.node_ref ? refArgument(args, "node_ref") : undefined;
  const { rows: routes } = await client.query<{ document: StudyRoute }>(
    `SELECT DISTINCT ON (id) document FROM object_revisions
     WHERE learner_id = $1 AND kind = 'route' AND ($2::text = 'learner' OR graph_id = $3)
     ORDER BY id, revision DESC`,
    [context.learner, args.scope ?? "graph", context.graphId],
  );
  const edges = routes.flatMap(({ document }) => document.edges.filter((edge) =>
    !nodeRef || edge.from_node_id === nodeRef.id || edge.to_node_id === nodeRef.id));
  const { rows: relations } = await client.query<{
    id: string; relation_kind: string; from_node_ref: Ref | null; from_knowledge_point_id: string | null;
    to_node_ref: Ref | null; to_knowledge_point_id: string | null;
    reason_md: string; source_refs: Ref[]; status: string;
  }>(
    `SELECT id, relation_kind, from_node_ref, from_knowledge_point_id, to_node_ref, to_knowledge_point_id,
       reason_md, source_refs, status
     FROM graph_relations WHERE learner_id = $1 AND ($2::text = 'learner' OR graph_id = $3)
       AND ($4::text IS NULL OR relation_kind = $4)
       AND ($5::text IS NULL OR from_knowledge_point_id = $5 OR to_knowledge_point_id = $5)
       AND ($6::text IS NULL OR from_node_ref->>'id' = $6 OR to_node_ref->>'id' = $6)
     ORDER BY updated_at DESC LIMIT 100`,
    [context.learner, args.scope ?? "graph", context.graphId, typeof args.kind === "string" ? args.kind : null,
      typeof args.knowledge_point_id === "string" ? args.knowledge_point_id : null, nodeRef?.id ?? null],
  );
  return { data: {
    edges: edges.map((edge) => ({ kind: edge.kind, from: edge.from_node_id, to: edge.to_node_id, reason_md: edge.reason_md ?? "" })),
    relations: relations.map((relation) => ({
      id: relation.id, relation_kind: relation.relation_kind, target_node_ref: relation.to_node_ref,
      source_node_ref: relation.from_node_ref,
      ...(relation.to_knowledge_point_id ? { knowledge_point_id: relation.to_knowledge_point_id } : {}),
      ...(relation.from_knowledge_point_id ? { source_knowledge_point_id: relation.from_knowledge_point_id } : {}),
      reason_md: relation.reason_md, source_refs: relation.source_refs, status: relation.status,
    })),
  } };
}

async function listHints(client: PoolClient, context: ToolContext, args: Record<string, unknown>): Promise<ToolResponse> {
  const nodeRef = args.node_ref ? refArgument(args, "node_ref") : undefined;
  const { rows } = await client.query<{ id: string; document: Record<string, unknown>; focus_at_creation: object | null }>(
    `SELECT id, document, focus_at_creation FROM keeper_suggestions
     WHERE learner_id = $1 AND ($2::text IS NULL OR node_id = $2)
       AND ($3::text IS NULL OR document->>'status' = $3)
       AND ($4::timestamptz IS NULL OR updated_at >= $4)
     ORDER BY updated_at DESC LIMIT 100`,
    [context.learner, nodeRef?.id ?? null, typeof args.status === "string" ? args.status : null,
      typeof args.since === "string" ? args.since : null],
  );
  return { data: { hints: rows.map(({ id, document, focus_at_creation }) => ({
    hint_id: id, relation_kind: document.relation_kind, target_node_ref: document.target_node_ref,
    ...(document.knowledge_point_id ? { knowledge_point_id: document.knowledge_point_id } : {}),
    reason_md: document.reason_md, source_refs: hintSourceRefs(document),
    focus_revision_at_creation: (focus_at_creation as { revision?: number } | null)?.revision ?? 0,
    status: document.status,
  })) } };
}

function hintSourceRefs(document: Record<string, unknown>): Ref[] {
  if (Array.isArray(document.source_refs)) return document.source_refs as Ref[];
  return isObject(document.source_ref) ? [document.source_ref as unknown as Ref] : [];
}

async function readHint(client: PoolClient, context: ToolContext, args: Record<string, unknown>): Promise<ToolResponse> {
  const hintId = textArgument(args, "hint_id");
  const { rows } = await client.query<{
    id: string; document: Record<string, unknown>; focus_at_creation: object | null; task_snapshot: object | null; created_at: Date;
  }>(
    `SELECT id, document, focus_at_creation, task_snapshot, created_at FROM keeper_suggestions
     WHERE learner_id = $1 AND id = $2`,
    [context.learner, hintId],
  );
  if (!rows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该关联提示");
  const row = rows[0];
  return { data: {
    hint_id: row.id, relation_kind: row.document.relation_kind, reason_md: row.document.reason_md,
    source_refs: hintSourceRefs(row.document), focus_at_creation: row.focus_at_creation ?? {},
    task_snapshot: row.task_snapshot ?? {}, created_at: row.created_at.toISOString(),
  } };
}

async function focusOrigin(client: PoolClient, context: ToolContext, args: Record<string, unknown>): Promise<ToolResponse> {
  const focus = context.focus ?? await getFocus(client, context.learner);
  const nodeRef = args.node_ref ? refArgument(args, "node_ref") : focus
    ? await latestNodeRef(client, context.learner, focus.node_id)
    : undefined;
  const node = nodeRef ? await requireNode(client, context.learner, nodeRef.id) : undefined;
  const { rows } = await client.query<{ document: { goal: string } }>(
    "SELECT document FROM graphs WHERE learner_id = $1 AND id = $2",
    [context.learner, node?.graph_id ?? context.graphId],
  );
  const question = node?.origin_question_ref
    ? await readRef(client, context.learner, node.origin_question_ref) as StudyRecord
    : undefined;
  return { data: {
    focus: focus ?? {}, graph_goal: rows[0]?.document.goal ?? "", node_objectives: node?.objectives ?? [],
    origin: node?.origin_node_ref ? {
      node_ref: node.origin_node_ref, parent_branch_id: node.parent_branch_id ?? null,
      depth: node.branch_depth ?? 1, question_md: question?.body_md ?? "",
      checkpoint: node.origin_checkpoint ?? {}, reason_md: "用户从原节点主动开支线",
      created_at: question?.created_at ?? "",
    } : null,
  } };
}

async function pendingExpressions(client: PoolClient, context: ToolContext, args: Record<string, unknown>): Promise<ToolResponse> {
  const nodeRef = args.node_ref ? refArgument(args, "node_ref") : context.focus
    ? await latestNodeRef(client, context.learner, context.focus.node_id)
    : undefined;
  const limit = limitArgument(args);
  const { rows } = await client.query<{ document: StudyRecord; checked: boolean; trigger_action: string; feedback_count: number }>(
    `SELECT record.document,
       EXISTS (
         SELECT 1 FROM expression_checks checks
         JOIN jobs job ON job.id = checks.job_id
         WHERE checks.learner_id = record.learner_id AND checks.record_id = record.id
           AND checks.record_revision = record.revision AND job.status IN ('succeeded', 'failed')
       ) AS checked,
       CASE WHEN EXISTS (
         SELECT 1 FROM expression_checks checks WHERE checks.learner_id = record.learner_id
           AND checks.record_id = record.id AND checks.record_revision = record.revision
       ) THEN 'finish_expression' ELSE 'save' END AS trigger_action,
       (SELECT count(*) FROM learning_feedback feedback
        WHERE feedback.learner_id = record.learner_id AND feedback.target_record_id = record.id
          AND feedback.target_record_revision = record.revision) AS feedback_count
     FROM (
       SELECT DISTINCT ON (id) learner_id, id, revision, document FROM object_revisions
       WHERE learner_id = $1 AND kind = 'record' AND ($2::text IS NULL OR node_id = $2)
         AND document->>'state' IS DISTINCT FROM 'draft'
         AND document->>'kind' IN ('note', 'explanation', 'exercise')
       ORDER BY id, revision DESC
     ) record
     ORDER BY (record.document->>'created_at')::timestamptz DESC, record.id LIMIT $3`,
    [context.learner, nodeRef?.id ?? null, limit],
  );
  return { data: { expressions: rows.filter(({ checked }) => !checked).map(({ document, trigger_action, feedback_count }) => ({
    record_ref: versionRef("record", document), record_kind: document.kind, trigger_action,
    excerpt_md: excerpt(document.body_md), saved_at: document.created_at, feedback_count: Number(feedback_count),
  })) } };
}

export async function runTool(
  pool: Pool,
  context: ToolContext,
  name: string,
  rawArgs: unknown,
): Promise<ToolResponse> {
  try {
    if (context.operation === "exam_rules") {
      throw new ApiError(409, "EXAM_LOCKED", "计时作答的规则对话未开放教学检索");
    }
    const args = argumentObject(rawArgs);
    switch (name) {
      case "search_study_records":
        return await transaction(pool, (client) => searchRecords(client, context, args, false), true);
      case "search_learner_statements":
        return await transaction(pool, (client) => searchRecords(client, context, args, true), true);
      case "read_reference":
        return await transaction(pool, (client) => readReference(client, context, refArgument(args, "ref")), true);
      case "list_source_structure":
        return await transaction(pool, (client) => listSourceStructure(client, context, refArgument(args, "source_ref")), true);
      case "search_public_sources":
        return await searchPublicSources(context, args);
      case "read_public_source":
        return await readPublicSource(pool, context, args);
      case "get_learning_state":
        return await transaction(pool, (client) => learningState(client, context, args), true);
      case "list_relations":
        return await transaction(pool, (client) => listRelations(client, context, args), true);
      case "list_related_hints":
        return await transaction(pool, (client) => listHints(client, context, args), true);
      case "read_hint":
        return await transaction(pool, (client) => readHint(client, context, args), true);
      case "get_focus_origin":
        return await transaction(pool, (client) => focusOrigin(client, context, args), true);
      case "list_pending_expressions":
        return await transaction(pool, (client) => pendingExpressions(client, context, args), true);
      default:
        throw new ApiError(404, "UNKNOWN_TOOL", "未知的教学工具");
    }
  } catch (error) {
    return failure(error);
  }
}
