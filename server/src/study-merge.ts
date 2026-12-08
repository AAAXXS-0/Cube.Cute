import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { checkRefs, putVersion, readRef, requireNode } from "./db.ts";
import { ApiError, canonicalJson, versionRef } from "./model.ts";
import type { MergeJobInput, Ref, StudyNode, StudyRecord } from "./model.ts";
import { loadGraph } from "./textbook.ts";
import type { Publication } from "./textbook.ts";

export interface MergeInput {
  record_refs: Ref[];
  target_node_id?: string;
  new_title?: string;
}

export async function createMergeInput(
  client: PoolClient, learner: string, graphId: string, input: MergeInput,
): Promise<MergeJobInput> {
  if (Boolean(input.target_node_id) === Boolean(input.new_title)) {
    throw new ApiError(422, "INVALID_INPUT", "请选择已有节点或新建整理节点，两者只能选一项");
  }
  const graph = await loadGraph(client, learner, graphId);
  if (graph.status === "preparing") throw new ApiError(409, "REVISION_CONFLICT", "学习图仍在准备中");
  if (input.target_node_id) {
    const target = await requireNode(client, learner, input.target_node_id);
    if (target.graph_id !== graphId) throw new ApiError(404, "REF_UNAVAILABLE", "该整理目标不属于当前学习图");
  }
  const records: MergeJobInput["records"] = [];
  const seen = new Set<string>();
  for (const ref of input.record_refs) {
    const key = canonicalJson(ref);
    if (ref.kind !== "record" || seen.has(key)) {
      throw new ApiError(422, "INVALID_INPUT", "请提供互不重复的已保存记录引用");
    }
    seen.add(key);
    const record = await readRef(client, learner, ref) as StudyRecord;
    if (!record.node_id) throw new ApiError(422, "INVALID_INPUT", "图级记录不能直接整理到学习节点");
    const node = await requireNode(client, learner, record.node_id);
    const location = ref.locator;
    const selected = location?.quote ??
      (location?.start !== undefined ? record.body_md.slice(location.start, location.end) : record.body_md);
    records.push({ ref, title: node.title, body_md: selected });
  }
  return { records, target_node_id: input.target_node_id, new_title: input.new_title };
}

function summaryBody(records: MergeJobInput["records"]): string {
  const paragraphs = records.map(({ title, body_md }, index) => {
    const label = title.replace(/\s+/g, " ").trim();
    const excerpt = body_md.length > 500 ? body_md.slice(0, 500) + "…" : body_md;
    return `### ${index + 1}. ${label}\n\n${excerpt.split(/\r?\n/).map((line) => "> " + line).join("\n")}`;
  });
  return ["按所选学习记录整理。可从出处回到当时的完整版本。", ...paragraphs].join("\n\n");
}

export async function publishMerge(client: PoolClient, job: Publication, input: MergeJobInput) {
  const refs = input.records.map(({ ref }) => ref);
  await checkRefs(client, job.learner_id, refs);
  let node: StudyNode;
  if (input.target_node_id) {
    node = await requireNode(client, job.learner_id, input.target_node_id);
    if (node.graph_id !== job.graph_id) throw new ApiError(404, "REF_UNAVAILABLE", "找不到当时选择的整理目标");
  } else {
    node = {
      id: randomUUID(), revision: 1, graph_id: job.graph_id, kind: "summary",
      title: input.new_title!, objectives: [], reading: null, activities: [], source_refs: [],
    };
    await putVersion(client, job.learner_id, job.graph_id, "node", node);
  }
  const record: StudyRecord = {
    id: randomUUID(), revision: 1, graph_id: job.graph_id, node_id: node.id, kind: "merge_summary",
    body_md: summaryBody(input.records), refs, created_at: new Date().toISOString(),
  };
  await putVersion(client, job.learner_id, job.graph_id, "record", record, node.id);
  return {
    kind: "records_merged", graph_id: job.graph_id, node_id: node.id,
    node_ref: versionRef("node", node), summary_ref: versionRef("record", record), source_refs: refs,
  };
}
