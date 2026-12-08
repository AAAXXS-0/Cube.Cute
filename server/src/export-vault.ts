import { strToU8, zipSync } from "fflate";
import type { PoolClient } from "pg";
import { ApiError } from "./model.ts";
import type { KnowledgePoint, Ref, Source, StudyNode, StudyRecord, StudyRoute } from "./model.ts";
import { loadGraph } from "./textbook.ts";

interface ExportSource {
  id: string;
  revision: number;
  title: string;
  media_type: string;
  source_kind?: string;
  url?: string;
  accessed_at?: string;
  content_md?: string;
  sections?: { title: string; excerpt_md: string }[];
  original?: Buffer;
}

interface ExportCandidate {
  id: string;
  status: string;
  node_id?: string;
  preparation: { title?: string; reason_md?: string };
  reason_md?: string;
}

function clean(value: string): string {
  const result = value
    .normalize("NFKC")
    .replace(/[\\/:*?"<>|#[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return result || "未命名";
}

function fileStem(title: string, id: string): string {
  return `${clean(title)}--${clean(id)}`;
}

function yaml(value: unknown): string {
  return JSON.stringify(value);
}

function frontMatter(fields: Record<string, unknown>): string {
  const lines = Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}: ${yaml(value)}`);
  return ["---", ...lines, "---", ""].join("\n");
}

function asObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown> : {};
}

function sourceExtension(source: ExportSource): string {
  // Public catalog entries have no original bytes, so render them as Markdown notes.
  if (!source.original) return "md";
  const mediaType = source.media_type;
  return ({
    "application/pdf": "pdf",
    "text/markdown": "md",
    "text/plain": "txt",
    "text/html": "html",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/epub+zip": "epub",
  } as Record<string, string>)[mediaType] ?? "bin";
}

function sourceMarkdown(source: ExportSource): string {
  const sections = (source.sections ?? []).flatMap((section) => [
    `## ${section.title}`, "", section.excerpt_md, "",
  ]);
  return frontMatter({
    id: source.id,
    revision: source.revision,
    media_type: source.media_type,
    source_kind: source.source_kind,
    url: source.url,
    accessed_at: source.accessed_at,
  }) + [
    `# ${source.title}`,
    "",
    source.url ? `来源：${source.url}` : "",
    source.accessed_at ? `访问时间：${source.accessed_at}` : "",
    source.content_md ?? "",
    ...sections,
  ].filter((value) => value !== "").join("\n") + "\n";
}

function locatorText(ref: Ref): string {
  const locator = ref.locator;
  if (!locator) return "";
  if (locator.page !== undefined) return `第 ${locator.page} 页${locator.label ? `（${locator.label}）` : ""}`;
  if (locator.section) return locator.section;
  if (locator.quote) return locator.quote.slice(0, 80);
  return Object.entries(locator).map(([key, value]) => `${key}=${String(value)}`).join(", ");
}

export async function exportVault(
  client: PoolClient, learner: string, graphId: string, nodeId?: string,
): Promise<Buffer> {
  const graph = await loadGraph(client, learner, graphId);
  const { rows: nodeRows } = await client.query<{ id: string; revision: number; document: StudyNode }>(
    `SELECT DISTINCT ON (id) id, revision, document FROM object_revisions
     WHERE learner_id = $1 AND graph_id = $2 AND kind = 'node'
       AND ($3::text IS NULL OR id = $3)
     ORDER BY id, revision DESC`,
    [learner, graphId, nodeId ?? null],
  );
  if (nodeId && !nodeRows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该学习节点");
  const nodes = nodeRows.map(({ document }) => document);
  const { rows: nodeHistory } = await client.query<{ id: string; document: StudyNode }>(
    `SELECT id, document FROM object_revisions
     WHERE learner_id = $1 AND graph_id = $2 AND kind = 'node' ORDER BY id, revision`,
    [learner, graphId],
  );
  const { rows: recordRows } = await client.query<{ id: string; revision: number; document: StudyRecord }>(
    `SELECT DISTINCT ON (id) id, revision, document FROM object_revisions
     WHERE learner_id = $1 AND graph_id = $2 AND kind = 'record'
       AND ($3::text IS NULL OR node_id = $3)
       AND document->>'state' IS DISTINCT FROM 'draft'
       AND document->>'visibility' IS DISTINCT FROM 'internal'
     ORDER BY id, revision DESC`,
    [learner, graphId, nodeId ?? null],
  );
  const records = recordRows.map(({ document }) => document);
  const { rows: routeRows } = await client.query<{ document: StudyRoute }>(
    `SELECT DISTINCT ON (id) document FROM object_revisions
     WHERE learner_id = $1 AND graph_id = $2 AND kind = 'route' ORDER BY id, revision DESC`,
    [learner, graphId],
  );
  const routes = routeRows.map(({ document }) => document);
  const { rows: candidateRows } = await client.query<{ document: ExportCandidate }>(
    "SELECT document FROM goal_candidates WHERE learner_id = $1 AND graph_id = $2 ORDER BY position, id",
    [learner, graphId],
  );
  const candidates = candidateRows.map(({ document }) => document);
  const { rows: pointRows } = await client.query<{
    id: string; title: string; aliases: string[]; source_refs: Ref[];
  }>(
    "SELECT id, title, aliases, source_refs FROM knowledge_points WHERE learner_id = $1 AND graph_id = $2",
    [learner, graphId],
  );
  const { rows: relationRows } = await client.query<{
    id: string; relation_kind: string; from_node_ref: Ref | null; from_knowledge_point_id: string | null;
    to_node_ref: Ref | null; to_knowledge_point_id: string | null; reason_md: string; source_refs: Ref[];
    status: string;
  }>(
    `SELECT id, relation_kind, from_node_ref, from_knowledge_point_id, to_node_ref, to_knowledge_point_id,
       reason_md, source_refs, status
     FROM graph_relations WHERE learner_id = $1 AND graph_id = $2 ORDER BY updated_at, id`,
    [learner, graphId],
  );
  const { rows: sourceRows } = await client.query<{
    id: string; revision: number; document: Source; filename: string | null; media_type: string | null;
    original: Buffer | null;
  }>(
    `SELECT DISTINCT ON (source.id) source.id, source.revision, source.document,
       file.filename, file.media_type, file.original
     FROM object_revisions source
     LEFT JOIN source_files file ON file.learner_id = source.learner_id AND file.id = source.id
       AND file.revision = source.revision
     WHERE source.learner_id = $1 AND source.graph_id = $2 AND source.kind = 'source'
     ORDER BY source.id, source.revision DESC`,
    [learner, graphId],
  );

  const vault = `cube-cute-${clean(graph.id)}`;
  const files = new Map<string, Uint8Array>();
  const add = (path: string, content: string | Uint8Array) => files.set(`${vault}/${path}`, typeof content === "string" ? strToU8(content) : content);

  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const recordById = new Map(records.map((record) => [record.id, record]));
  const sourceById = new Map<string, ExportSource>();
  for (const row of sourceRows) {
    const document = row.document;
    sourceById.set(row.id, {
      id: row.id, revision: row.revision, title: document.title ?? row.filename ?? row.id,
      media_type: row.media_type ?? document.media_type ?? "text/markdown",
      source_kind: document.source_kind, url: document.url, accessed_at: document.accessed_at,
      content_md: document.content_md, sections: document.sections,
      original: row.original ?? undefined,
    });
  }

  const points = new Map<string, KnowledgePoint & { aliases: string[] }>();
  for (const point of pointRows) {
    points.set(point.id, { id: point.id, title: point.title, source_refs: point.source_refs, aliases: point.aliases ?? [] });
  }
  for (const { document } of nodeHistory) {
    for (const point of document.knowledge_points ?? []) {
      const existing = points.get(point.id);
      if (!existing) {
        points.set(point.id, { ...point, aliases: [...(point.aliases ?? [])] });
        continue;
      }
      if (existing.title !== point.title) existing.aliases.push(point.title);
      existing.aliases.push(...(point.aliases ?? []));
      existing.source_refs = [...existing.source_refs, ...point.source_refs];
    }
  }
  for (const point of points.values()) point.aliases = [...new Set(point.aliases.filter((alias) => alias !== point.title))];

  const nodePath = (node: StudyNode) => `nodes/${fileStem(node.title, node.id)}.md`;
  const pointPath = (point: KnowledgePoint) => `knowledge-points/${fileStem(point.title, point.id)}.md`;
  const recordPath = (record: StudyRecord) => `records/${fileStem(record.kind, record.id)}.md`;
  const sourcePath = (source: ExportSource) =>
    `attachments/${fileStem(source.title, source.id)}.${sourceExtension(source)}`;

  const linkNode = (id: string): string | undefined => {
    const node = nodeById.get(id);
    return node ? `[[${nodePath(node).replace(/\.md$/, "")}|${node.title}]]` : undefined;
  };
  const linkPoint = (id: string): string | undefined => {
    const point = points.get(id);
    return point ? `[[${pointPath(point).replace(/\.md$/, "")}|${point.title}]]` : undefined;
  };
  const linkRecord = (id: string): string | undefined => {
    const record = recordById.get(id);
    return record ? `[[${recordPath(record).replace(/\.md$/, "")}|${record.kind}]]` : undefined;
  };
  const linkSource = (ref: Ref): string | undefined => {
    const source = sourceById.get(ref.id);
    if (!source) return undefined;
    const position = locatorText(ref);
    return `[[${sourcePath(source)}|${source.title}${position ? ` · ${position}` : ""}]]`;
  };
  const linkRef = (ref: Ref): string | undefined => {
    if (ref.kind === "node") return linkNode(ref.id);
    if (ref.kind === "record") return linkRecord(ref.id);
    if (ref.kind === "source") return linkSource(ref);
    return undefined;
  };
  const links = (refs: Ref[]) => [...new Set(refs.map(linkRef).filter((value): value is string => Boolean(value)))];

  for (const source of sourceById.values()) {
    if (source.original) add(sourcePath(source), new Uint8Array(source.original));
    else add(sourcePath(source), sourceMarkdown(source));
  }

  for (const node of nodes) {
    const reading = asObject(node.reading);
    const steps = Array.isArray(reading.steps) ? reading.steps : [];
    const activities = node.activities.map((activity) => [
      `### 活动 ${activity.id}`,
      "",
      activity.prompt_md ?? "",
      "",
      activity.objective_ids?.length ? `目标：${activity.objective_ids.join(", ")}` : "",
    ].filter(Boolean).join("\n"));
    const prerequisites = routes.flatMap((route) => route.edges.filter((edge) =>
      edge.kind === "prerequisite" && edge.to_node_id === node.id).map((edge) => ({
        node: linkNode(edge.from_node_id), reason_md: edge.reason_md ?? "",
      })));
    const related = routes.flatMap((route) => route.edges.filter((edge) =>
      edge.kind === "related" && (edge.from_node_id === node.id || edge.to_node_id === node.id)).map((edge) => ({
        node: linkNode(edge.from_node_id === node.id ? edge.to_node_id : edge.from_node_id),
        reason_md: edge.reason_md ?? "",
      })));
    const body = [
      `# ${node.title}`,
      "",
      typeof reading.intro_md === "string" ? reading.intro_md : "",
      ...steps.map((step, index) => `\n## 步骤 ${index + 1}\n\n${typeof step === "string" ? step : yaml(step)}`),
      activities.length ? `\n## 活动\n\n${activities.join("\n\n")}` : "",
    ].filter((value) => value !== "").join("\n");
    add(nodePath(node), frontMatter({
      id: node.id,
      revision: node.revision,
      kind: node.kind,
      aliases: [...new Set(nodeHistory.filter(({ id }) => id === node.id)
        .map(({ document }) => document.title).filter((title) => title !== node.title))],
      objectives: node.objectives.map(({ id, text }) => ({ id, text })),
      knowledge_points: (node.knowledge_points ?? []).map(({ id }) => linkPoint(id)).filter(Boolean),
      source_refs: links(node.source_refs),
      prerequisites,
      related,
      ...(node.origin_node_ref ? { origin: linkNode(node.origin_node_ref.id) } : {}),
    }) + body + "\n");
  }

  for (const point of points.values()) {
    const relations = relationRows.filter((relation) =>
      relation.from_knowledge_point_id === point.id || relation.to_knowledge_point_id === point.id).map((relation) => ({
        id: relation.id,
        relation_kind: relation.relation_kind,
        node: relation.from_knowledge_point_id === point.id
          ? (relation.to_node_ref ? linkNode(relation.to_node_ref.id) : linkPoint(relation.to_knowledge_point_id ?? ""))
          : (relation.from_node_ref ? linkNode(relation.from_node_ref.id) : linkPoint(relation.from_knowledge_point_id ?? "")),
        reason_md: relation.reason_md,
        status: relation.status,
      }));
    add(pointPath(point), frontMatter({
      id: point.id,
      aliases: point.aliases,
      source_refs: links(point.source_refs),
      relations,
    }) + `# ${point.title}\n`);
  }

  for (const record of records) {
    let body = record.body_md;
    if (record.visual) {
      if (record.visual.format === "mermaid") body = ["```mermaid", record.visual.content, "```"].join("\n");
      if (record.visual.format === "svg") {
        const path = `attachments/${fileStem(record.visual.title, record.id)}.svg`;
        add(path, record.visual.content);
        body = `![[${path}]]\n\n${record.visual.caption_md}`;
      }
      if (record.visual.format === "html_sandbox") {
        const path = `attachments/${fileStem(record.visual.title, record.id)}.html`;
        add(path, record.visual.content);
        body = `${record.visual.fallback_md}\n\n![[${path}]]`;
      }
    }
    add(recordPath(record), frontMatter({
      id: record.id,
      revision: record.revision,
      kind: record.kind,
      visibility: record.visibility ?? "public",
      created_at: record.created_at,
      node: record.node_id ? linkNode(record.node_id) : undefined,
      knowledge_points: (record.knowledge_point_ids ?? []).map(linkPoint).filter(Boolean),
      refs: links(record.refs),
      ...(record.visual ? {
        visual_format: record.visual.format,
        visual_title: record.visual.title,
        visual_caption: record.visual.caption_md,
      } : {}),
    }) + `# ${record.kind}\n\n${body}\n\n## 出处\n\n${
      links(record.refs).join("\n") || "无显式出处"
    }\n`);
  }

  for (const route of routes) {
    add(`routes/${fileStem(route.title, route.id)}.md`, frontMatter({
      id: route.id,
      revision: route.revision,
      kind: route.kind,
      node_ids: route.node_ids.map(linkNode).filter(Boolean),
      counted_node_ids: route.counted_node_ids.map(linkNode).filter(Boolean),
      edges: route.edges.map((edge) => ({
        kind: edge.kind,
        from: linkNode(edge.from_node_id),
        to: linkNode(edge.to_node_id),
        reason_md: edge.reason_md ?? "",
      })),
    }) + `# ${route.title}\n`);
  }

  const proposed = candidates.filter((candidate) => candidate.status === "proposed");
  const moc = [
    frontMatter({ id: graph.id, mode: graph.mode, status: graph.status, goal: graph.goal }),
    `# ${graph.title}`,
    "",
    graph.goal,
    "",
    "## 路线",
    "",
    ...routes.map((route) => `- ${route.title}：${route.node_ids.map(linkNode).filter(Boolean).join(" → ")}`),
    "",
    "## 学习节点",
    "",
    ...nodes.map((node) => `- ${linkNode(node.id)}`),
    "",
    "## 知识点",
    "",
    ...[...points.values()].map((point) => `- ${linkPoint(point.id)}`),
    "",
    "## 未采纳候选",
    "",
    ...proposed.map((candidate) =>
      `- [[candidates/${fileStem(candidate.preparation.title ?? candidate.id, candidate.id)}|${candidate.preparation.title ?? candidate.id}]]`),
  ].join("\n");
  add("MOC.md", moc + "\n");
  return Buffer.from(zipSync(Object.fromEntries(files), { level: 6 }));
}
