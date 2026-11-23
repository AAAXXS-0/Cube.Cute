import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { checkRefs, putVersion } from "./db.ts";
import { extractMaterial, sourceFile } from "./materials.ts";
import { ApiError, versionRef } from "./model.ts";
import type { Ref, StudyNode, StudyRoute, TextbookJobInput } from "./model.ts";
import { loadGraph, verifyBasis } from "./textbook.ts";
import type { Publication } from "./textbook.ts";

interface LimitedItem {
  node_ref: Ref;
  title: string;
  reason_md: string;
  source_refs: Ref[];
}

export interface LimitedStudy {
  days_available: number;
  basis: "assessment" | "textbook";
  assessment_refs: Ref[];
  note_md: string;
  items: LimitedItem[];
  edges: StudyRoute["edges"];
}

function titleMatches(text: string, node: StudyNode): boolean {
  const normalized = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");
  if (!text.trim()) return false;
  const title = normalized(node.title);
  if (title.length > 1 && normalized(text).includes(title)) return true;
  const terms = new Set(text.toLowerCase().match(/\b[a-z][a-z0-9]+\b/g) ?? []);
  return (node.title.toLowerCase().match(/\b[a-z][a-z0-9]+\b/g) ?? []).some((term) => terms.has(term));
}

async function examMaterials(pool: Pool, learner: string, refs: Ref[]) {
  const materials: { ref: Ref; description: string }[] = [];
  for (const ref of refs) {
    const { rowCount } = await pool.query(
      `SELECT 1 FROM source_files WHERE learner_id = $1 AND id = $2 AND revision = $3 AND purpose = 'assessment'`,
      [learner, ref.id, ref.revision],
    );
    if (!rowCount) continue;
    const file = await sourceFile(pool, learner, ref.id, ref.revision);
    const sections = await extractMaterial(pool, learner, ref, file);
    const description = sections.filter(({ issue }) => !issue).map(({ text_md }) => text_md).join("\n");
    if (description.trim()) materials.push({ ref, description });
  }
  return materials;
}

export async function planLimitedStudy(pool: Pool, learner: string, input: TextbookJobInput): Promise<LimitedStudy> {
  const full = input.basis?.routes.find(({ kind }) => kind === "full");
  const core = input.basis?.routes.find(({ kind }) => kind === "core");
  const days = input.days_available;
  if (!full || !days || !input.basis) throw new ApiError(409, "REVISION_CONFLICT", "限时安排所依据的教材已不可用");

  const nodes = new Map(input.basis.nodes.map((node) => [node.id, node]));
  const counted = new Set(full.counted_node_ids);
  const available = full.node_ids.flatMap((id) => {
    const node = nodes.get(id);
    return node && counted.has(id) ? [node] : [];
  });
  if (!available.length) throw new ApiError(422, "INVALID_INPUT", "全书路线暂无可用于限时学习的正式节点");

  const keys = (node: StudyNode) => [node.id, node.title, ...node.source_refs.flatMap((ref) => {
    if (ref.locator?.section) return [ref.locator.section];
    return ref.locator?.page ? [`page:${ref.locator.page}`] : [];
  })];
  const requested = input.scope?.section_ids ?? [];
  const unmatched = requested.filter((id) => !available.some((node) => keys(node).includes(id)));
  if (unmatched.length) throw new ApiError(422, "INVALID_INPUT", "限时范围含未发布的章节", { section_ids: unmatched });
  const inScope = requested.length
    ? available.filter((node) => keys(node).some((key) => requested.includes(key)))
    : available;

  const exam = await examMaterials(pool, learner, input.source_refs);
  const matching = new Map(inScope.map((node) => [
    node.id, exam.filter(({ description }) => titleMatches(description, node)).map(({ ref }) => ref),
  ]));
  const assessed = inScope.filter((node) =>
    Boolean(matching.get(node.id)?.length) || titleMatches(input.assessment_md ?? "", node));
  const coreIds = new Set(core?.counted_node_ids ?? []);
  const coreNodes = inScope.filter(({ id }) => coreIds.has(id));
  const primary = assessed.length ? assessed : requested.length || !coreNodes.length ? inScope : coreNodes;

  const edges = full.edges ?? [];
  const prerequisites = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.kind !== "prerequisite") continue;
    const parents = prerequisites.get(edge.to_node_id) ?? [];
    parents.push(edge.from_node_id);
    prerequisites.set(edge.to_node_id, parents);
  }
  const ordered = new Set<string>();
  const onPath = new Set<string>();
  const expand = (id: string) => {
    if (ordered.has(id)) return;
    if (!nodes.has(id) || onPath.has(id)) {
      throw new ApiError(409, "REVISION_CONFLICT", "全书路线含不可用的必要前置");
    }
    onPath.add(id);
    for (const parent of prerequisites.get(id) ?? []) expand(parent);
    onPath.delete(id);
    ordered.add(id);
  };
  for (const node of primary) expand(node.id);

  const primaryIds = new Set(primary.map(({ id }) => id));
  const assessment = assessed.length > 0;
  const assessmentKeys = new Set(assessed.flatMap(({ id }) => matching.get(id) ?? []).map(({ id }) => id));
  const note = assessment
    ? "优先复习用户给出的考查资料或范围中能匹配的章节，必要前置已列在有关章节之前。"
    : exam.length || input.assessment_md?.trim()
      ? "考查资料未匹配到可核对的章节，以下按教材基础安排。"
      : "未提供可核对的考查范围，以下按教材基础安排。";
  return {
    days_available: days,
    basis: assessment ? "assessment" : "textbook",
    assessment_refs: exam.filter(({ ref }) => assessmentKeys.has(ref.id)).map(({ ref }) => ref),
    note_md: `${note} 可用时间 ${days} 天。${days < 7 ? "可从清单对应节点继续向 Teacher 提问。" : ""}`,
    edges: edges.filter(({ from_node_id, to_node_id }) => ordered.has(from_node_id) && ordered.has(to_node_id)),
    items: [...ordered].map((id) => {
      const node = nodes.get(id)!;
      return {
        node_ref: versionRef("node", node), title: node.title, source_refs: node.source_refs,
        reason_md: !primaryIds.has(id) ? "后续复习节点需要的前置。" :
          assessment ? "与提交的考查资料或范围匹配。" :
            requested.length ? "属于用户选定的复习范围。" : "教材基础与核心路线的优先内容。",
      };
    }),
  };
}

export async function finishLimitedStudy(
  client: PoolClient, job: Publication, input: TextbookJobInput, plan: LimitedStudy,
) {
  await loadGraph(client, job.learner_id, job.graph_id, true);
  await verifyBasis(client, job.learner_id, job.graph_id, input.basis?.routes ?? [],
    plan.items.map(({ node_ref }) => node_ref));
  await checkRefs(client, job.learner_id, plan.assessment_refs);
  const { days_available, basis, assessment_refs, note_md } = plan;
  const scope = { node_ids: plan.items.map(({ node_ref }) => node_ref.id) };
  const details = { days_available, basis, assessment_refs, note_md, scope };

  if (days_available < 7) {
    return { kind: "study_checklist", graph_id: job.graph_id, items: plan.items, ...details };
  }
  const route = {
    id: randomUUID(), graph_id: job.graph_id, revision: 1, kind: "limited",
    title: `${days_available} 天限时路线`, node_ids: scope.node_ids, counted_node_ids: scope.node_ids,
    edges: plan.edges, ...details,
  };
  await putVersion(client, job.learner_id, job.graph_id, "route", route);
  return { kind: "published_routes", graph_id: job.graph_id, route_refs: [versionRef("route", route)], ...details };
}
