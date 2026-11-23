import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { checkRefs, putVersion, readRef } from "./db.ts";
import { extractMaterial, sourceFile } from "./materials.ts";
import { ApiError, canonicalJson, versionRef } from "./model.ts";
import type { Ref, Source, StudyGraph, StudyNode, StudyRoute, TextbookIssue, TextbookJobInput, TextbookRequest } from "./model.ts";
import type { TextbookPlan } from "./plan-validation.ts";

export interface PlanInput {
  intent: TextbookJobInput["intent"];
  source_refs: Ref[];
  scope?: TextbookJobInput["scope"];
  assessment_md?: string;
}

async function loadGraph(client: PoolClient, learner: string, graphId: string, lock = false) {
  const { rows } = await client.query<{ document: StudyGraph }>(
    "SELECT document FROM graphs WHERE learner_id = $1 AND id = $2" + (lock ? " FOR UPDATE" : ""),
    [learner, graphId],
  );
  if (!rows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "找不到该学习图");
  return rows[0].document;
}

function requireFirstPlan(graph: StudyGraph): void {
  if (graph.mode !== "textbook" || graph.status !== "preparing") {
    throw new ApiError(409, "REVISION_CONFLICT", "该学习图已不处于首次教材编排状态");
  }
}

export async function createGraph(
  client: PoolClient, learner: string, input: Pick<StudyGraph, "mode" | "title" | "goal" | "origin_ref">,
) {
  if (input.origin_ref) await readRef(client, learner, input.origin_ref);
  const graph: StudyGraph = {
    ...input, id: randomUUID(), status: input.mode === "textbook" ? "preparing" : "sparse",
  };
  await client.query("INSERT INTO graphs (learner_id, id, document) VALUES ($1, $2, $3)", [
    learner, graph.id, graph,
  ]);
  return { graph, next_step: graph.mode === "textbook" ? "upload_sources" : "prepare_goal" };
}

export async function createPlanInput(
  client: PoolClient, learner: string, graphId: string, input: PlanInput,
): Promise<TextbookJobInput> {
  const graph = await loadGraph(client, learner, graphId);
  requireFirstPlan(graph);
  const sources = new Set<string>();
  let textbooks = 0;
  for (const ref of input.source_refs) {
    const key = canonicalJson([ref.id, ref.revision]);
    if (ref.kind !== "source" || ref.locator || sources.has(key)) {
      throw new ApiError(422, "INVALID_INPUT", "请提供互不重复的教材文件版本");
    }
    sources.add(key);
    const { rows } = await client.query<{ purpose: string }>(
      "SELECT purpose FROM source_files WHERE learner_id = $1 AND graph_id = $2 AND id = $3 AND revision = $4",
      [learner, graphId, ref.id, ref.revision],
    );
    if (!rows[0]) throw new ApiError(404, "REF_UNAVAILABLE", "教材版本不可用或不属于该学习图");
    if (rows[0].purpose === "textbook") textbooks++;
  }
  if (!textbooks || (input.scope?.kind === "selected" && !input.scope.section_ids?.length) ||
    (input.scope?.section_ids && new Set(input.scope.section_ids).size !== input.scope.section_ids.length)) {
    throw new ApiError(422, "INVALID_INPUT", "请选择教材文件和有效的编排范围");
  }
  return { ...input, goal: graph.goal, request_id: randomUUID() };
}

export async function preparePlan(
  pool: Pool, learner: string, input: TextbookJobInput,
): Promise<{ request: TextbookRequest; issues: TextbookIssue[] }> {
  if (input.prepared) return { request: input.prepared, issues: input.preparation_issues ?? [] };

  type Section = TextbookRequest["input"]["sections"][number];
  const extracted: (Section & { issue?: string })[] = [];
  const usedSectionIds = new Set<string>();
  const catalog: Source[] = [];
  const assessmentRefs: Ref[] = [];
  const unreadable: TextbookIssue[] = [];
  let totalCharacters = 0;
  for (const ref of input.source_refs) {
    const file = await sourceFile(pool, learner, ref.id, ref.revision);
    const sections = await extractMaterial(pool, learner, ref, file);
    totalCharacters += sections.reduce((sum, entry) => sum + entry.text_md.length, 0);
    if (totalCharacters > 700_000) {
      throw new ApiError(422, "MATERIAL_TOO_LARGE", "本次编排的教材和补充材料超过字数上限，请缩小范围");
    }
    catalog.push({
      id: ref.id, revision: ref.revision, media_type: file.media_type, title: file.filename,
      sections: sections.map(({ title, text_md }) => ({ title, excerpt_md: text_md.slice(0, 600) })),
    });
    if (file.purpose === "assessment") assessmentRefs.push(ref);
    if (file.purpose !== "textbook") continue;
    for (const section of sections) {
      if (section.issue === "UNREADABLE_SOURCE") {
        unreadable.push({ code: section.issue, source_ref: ref, message: "原件无法解析，请提供可读的 PDF 或 UTF-8 文本" });
        continue;
      }
      let sectionId = section.section_id;
      for (let suffix = 2; usedSectionIds.has(sectionId); suffix++) sectionId = `${section.section_id} (${suffix})`;
      usedSectionIds.add(sectionId);
      const locator = section.page !== undefined
        ? { page: section.page, label: section.label }
        : { section: section.title, line_start: section.line_start, line_end: section.line_end };
      extracted.push({
        section_id: sectionId, title: section.title, text_md: section.text_md,
        source_ref: { ...ref, locator }, issue: section.issue,
      });
    }
  }

  const kind = input.scope?.kind ?? "all";
  const declared = input.scope?.section_ids ?? [];
  const detected = extracted.map(({ section_id }) => section_id);
  const scope = { kind, section_ids: kind === "selected" ? declared : [...new Set([...declared, ...detected])] };
  if (scope.section_ids.length > 240) {
    throw new ApiError(422, "MATERIAL_TOO_LARGE", "请选择更小的编排范围");
  }
  const wanted = new Set(scope.section_ids);
  const selected = extracted.filter(({ section_id }) => wanted.has(section_id));
  const request: TextbookRequest = {
    schema_version: "1.0",
    workflow: "textbook_plan",
    request_id: input.request_id,
    input: {
      goal: input.goal, intent: input.intent, scope, assessment_refs: assessmentRefs,
      assessment_md: input.assessment_md, existing_nodes: [], source_catalog: catalog,
      sections: selected.filter((entry) => !entry.issue).map(({ issue: _, ...entry }) => entry),
    },
  };
  const issues = missingSections(request).map((issue) => {
    const section = selected.find(({ section_id }) => section_id === issue.section_id);
    if (!section?.issue) return issue;
    const messages: Record<string, string> = {
      EMPTY_SECTION: "该小节没有可用正文，请补上原文",
      NO_TEXT_LAYER: "该页缺少可提取的文字层，请补文字版本",
    };
    return { ...issue, code: section.issue, source_ref: section.source_ref, message: messages[section.issue] ?? issue.message };
  });
  return { request, issues: [...unreadable, ...issues] };
}

function missingSections(request: TextbookRequest): TextbookIssue[] {
  const found = new Set(request.input.sections.map(({ section_id }) => section_id));
  return request.input.scope.section_ids.filter((id) => !found.has(id)).map((section_id) => ({
    code: "MISSING_SECTION", section_id, message: `编排范围缺少「${section_id}」的原文，请补上该节`,
  }));
}

interface Publication {
  learner_id: string;
  graph_id: string;
  id: string;
}

export async function publishPlan(
  client: PoolClient, job: Publication, request: TextbookRequest, plan: TextbookPlan,
) {
  const graph = await loadGraph(client, job.learner_id, job.graph_id, true);
  requireFirstPlan(graph);
  await checkRefs(client, job.learner_id, request.input.sections.map(({ source_ref }) => source_ref));

  const finalIds = new Map(plan.nodes.map(({ temp_id }) => [temp_id, randomUUID()]));
  const finalId = (tempId: string) => finalIds.get(tempId)!;
  for (const entry of plan.nodes) {
    const { temp_id, activities, ...content } = entry;
    const node: StudyNode = {
      ...content, id: finalId(temp_id), revision: 1, graph_id: graph.id,
      activities: activities.map(({ solution_md: _, ...activity }) => activity),
    };
    await putVersion(client, job.learner_id, graph.id, "node", node);
  }

  const routeRefs: Ref[] = [];
  for (const draft of plan.routes) {
    const route: StudyRoute & { title: string; edges: typeof draft.edges } = {
      ...draft, id: randomUUID(), revision: 1, graph_id: graph.id,
      node_ids: draft.node_ids.map(finalId),
      counted_node_ids: draft.counted_node_ids.map(finalId),
      edges: draft.edges.map((edge) => ({
        ...edge, from_node_id: finalId(edge.from_node_id), to_node_id: finalId(edge.to_node_id),
      })),
    };
    await putVersion(client, job.learner_id, graph.id, "route", route);
    routeRefs.push(versionRef("route", route));
  }
  await client.query("INSERT INTO textbook_plans (job_id, request, response) VALUES ($1, $2, $3)", [
    job.id, request, plan,
  ]);
  await client.query("UPDATE graphs SET document = $3 WHERE learner_id = $1 AND id = $2", [
    job.learner_id, graph.id, { ...graph, status: "ready" },
  ]);
  return { kind: "published_routes", graph_id: graph.id, route_refs: routeRefs };
}
