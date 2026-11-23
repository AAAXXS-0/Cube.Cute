import type { PoolClient } from "pg";
import { readRef, requireNode } from "./db.ts";
import { ApiError, canonicalJson } from "./model.ts";
import type { Ref, Source, StudyRecord } from "./model.ts";
import { loadGraph } from "./textbook.ts";

const authoredKinds = ["note", "explanation", "exercise"];
const commonWords = new Set(["an", "and", "are", "can", "do", "does", "for", "how", "is", "it", "of",
  "please", "that", "the", "this", "to", "what", "when", "where", "which", "with", "you"]);

function queryTerms(query: string) {
  const text = query.slice(0, 1_200).normalize("NFKC").toLowerCase();
  const latin = [...new Set(text.match(/\b[a-z][a-z0-9_-]+\b/g) ?? [])].filter((word) => !commonWords.has(word));
  const han = new Set<string>();
  for (const part of text.match(/\p{Script=Han}{3,}/gu) ?? []) {
    const points = Array.from(part);
    for (let index = 0; index + 2 < points.length; index++) han.add(points.slice(index, index + 3).join(""));
  }
  return { latin, han: [...han] };
}

export async function searchStudyRecords(
  client: PoolClient, learner: string, graphId: string, query: string,
  scope: "graph" | "other_graphs" = "graph",
): Promise<StudyRecord[]> {
  const { latin, han } = queryTerms(query);
  if (!latin.length && !han.length) return [];
  const { rows } = await client.query<{ document: StudyRecord }>(
    `SELECT document FROM (
       SELECT DISTINCT ON (id) document, id FROM object_revisions
       WHERE learner_id = $1 AND (graph_id <> $2) = $5 AND kind = 'record'
         AND document->>'state' IS DISTINCT FROM 'draft' AND document->>'kind' = ANY($3::text[])
       ORDER BY id, revision DESC
     ) saved
     WHERE EXISTS (SELECT 1 FROM unnest($4::text[]) term WHERE strpos(lower(document->>'body_md'), term) > 0)
     ORDER BY document->>'created_at' DESC, id LIMIT 128`,
    [learner, graphId, authoredKinds, [...latin, ...han], scope === "other_graphs"],
  );
  const matches = rows.flatMap(({ document }) => {
    const body = document.body_md.normalize("NFKC").toLowerCase();
    const tokens = new Set(body.match(/\b[a-z][a-z0-9_-]+\b/g) ?? []);
    const latinHits = latin.filter((term) => tokens.has(term)).length;
    const hanHits = han.filter((term) => body.includes(term)).length;
    return latinHits || hanHits >= 2 ? [{ document, weight: latinHits + hanHits }] : [];
  });
  return matches.sort((left, right) => right.weight - left.weight).slice(0, 5).map(({ document }) => document);
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

async function exportReference(client: PoolClient, learner: string, ref: Ref): Promise<string> {
  let label: string = ref.kind;
  let link = "";
  try {
    const document = await readRef(client, learner, ref);
    if ("title" in document && typeof document.title === "string") label = document.title;
    if (ref.kind === "source") {
      const url = (document as Source).url;
      if (url?.startsWith("https://")) link = ` <${encodeURI(url)}>`;
    }
    if (ref.kind === "record") label = "学习记录";
  } catch (error) {
    if (!(error instanceof ApiError) || error.code !== "REF_UNAVAILABLE") throw error;
    label = "来源暂不可用";
  }
  const position = ref.locator?.section ?? (ref.locator?.page ? `第 ${ref.locator.page} 页` : undefined);
  return `- ${oneLine(label)}${position ? " · " + oneLine(position) : ""} · ${ref.id} v${ref.revision}${link}`;
}

export async function exportMarkdown(client: PoolClient, learner: string, graphId: string, nodeId?: string) {
  const graph = await loadGraph(client, learner, graphId);
  const node = nodeId ? await requireNode(client, learner, nodeId) : undefined;
  if (node && node.graph_id !== graphId) throw new ApiError(404, "REF_UNAVAILABLE", "该节点不属于学习图");

  const { rows } = await client.query<{ document: StudyRecord; title: string | null }>(
    `WITH records AS (
       SELECT DISTINCT ON (id) id, node_id, document FROM object_revisions
       WHERE learner_id = $1 AND graph_id = $2 AND kind = 'record' AND ($3::text IS NULL OR node_id = $3)
         AND document->>'state' IS DISTINCT FROM 'draft' AND document->>'kind' = ANY($4::text[])
       ORDER BY id, revision DESC
     ), nodes AS (
       SELECT DISTINCT ON (id) id, document->>'title' AS title FROM object_revisions
       WHERE learner_id = $1 AND graph_id = $2 AND kind = 'node'
       ORDER BY id, revision DESC
     )
     SELECT records.document, nodes.title FROM records LEFT JOIN nodes ON nodes.id = records.node_id
     ORDER BY records.document->>'created_at', records.id`,
    [learner, graphId, nodeId ?? null, [...authoredKinds, "merge_summary"]],
  );
  const blocks = [`# ${oneLine(node?.title ?? graph.title)}`, oneLine(graph.goal)];
  if (!rows.length) blocks.push("当前范围暂无已保存的学习记录。");
  const references = new Map<string, string>();
  for (const { document, title } of rows) {
    blocks.push(`## ${oneLine(title ?? "学习记录")}\n\n${document.created_at} · ${document.id} v${document.revision}`);
    blocks.push(document.body_md);
    if (document.refs.length) {
      const linked: string[] = [];
      for (const ref of document.refs) {
        const key = canonicalJson(ref);
        let label = references.get(key);
        if (!label) {
          label = await exportReference(client, learner, ref);
          references.set(key, label);
        }
        linked.push(label);
      }
      blocks.push(`出处\n\n${linked.join("\n")}`);
    }
  }
  return blocks.join("\n\n") + "\n";
}
