import { z } from "zod";
import { ApiError, canonicalJson } from "./model.ts";
import type { TextbookRequest } from "./model.ts";

const identifier = z.string().min(1).max(200);
const prose = z.string().max(40_000).regex(/\S/);
const ids = z.array(identifier).max(240);
export const sourceRef = z.strictObject({
  kind: z.literal("source"),
  id: identifier,
  revision: z.number().int().positive(),
  locator: z.strictObject({
    section: z.string().min(1).optional(),
    page: z.number().int().positive().optional(),
    label: z.string().min(1).optional(),
    line_start: z.number().int().positive().optional(),
    line_end: z.number().int().positive().optional(),
  }).optional(),
});
const refs = z.array(sourceRef).min(1).max(120);
const objectives = z.array(z.object({ id: identifier, text: prose })).min(1).max(30);
const activities = z.array(z.object({
  id: identifier,
  kind: z.literal("checkpoint"),
  objective_ids: ids.min(1),
  prompt_md: prose,
  solution_md: prose,
  source_refs: refs,
})).min(1).max(50);
export const lessonPreparation = z.object({
  title: prose,
  objectives,
  reading: z.object({
    intro_md: prose, steps: z.array(prose).min(1).max(30),
    key_points: z.array(prose).max(30), source_refs: refs,
  }),
  activities,
  source_refs: refs,
});
const node = lessonPreparation.extend({
  temp_id: identifier,
  kind: z.literal("mainline"),
});
const edge = z.object({
  kind: z.enum(["prerequisite", "related"]),
  from_node_id: identifier,
  to_node_id: identifier,
  target_objective_id: identifier.optional(),
  reason_md: prose.optional(),
});
const route = z.object({
  kind: z.enum(["full", "core"]),
  title: prose,
  node_ids: ids.min(1),
  counted_node_ids: ids.min(1),
  edges: z.array(edge).max(960),
});
const verification = z.object({
  coverage: z.string(), prerequisites: z.string(), activities: z.string(),
  issues: z.array(z.unknown()).max(240),
});
const reuse = z.object({
  temp_node_id: identifier,
  existing_node_ref: z.strictObject({
    kind: z.literal("node"), id: identifier, revision: z.number().int().positive(),
  }),
  equivalent: z.boolean(),
  reason_md: prose,
  added_source_refs: z.array(sourceRef).max(120),
});
const plan = z.object({
  nodes: z.array(node).min(1).max(240),
  routes: z.array(route).length(2),
  coverage: z.array(z.object({
    section_id: identifier, node_ids: ids.min(1),
    disposition: z.enum(["taught", "reference"]), source_refs: refs,
  })).min(1).max(240),
  practice_alignment: z.array(z.object({
    activity_id: identifier, node_id: identifier, objective_ids: ids.min(1), check: prose,
  })).min(1).max(1200),
  reuse: z.array(reuse).max(240),
  verification,
});
const envelope = z.object({
  schema_version: z.literal("1.0"),
  workflow: z.literal("textbook_plan"),
  request_id: identifier,
  outcome: z.enum(["ok", "needs_source", "failed"]),
  result: z.unknown().optional(),
  issues: z.array(z.looseObject({
    code: identifier, message: prose, section_id: identifier.optional(),
  })).max(240),
});

export type TextbookPlan = z.infer<typeof plan>;

function invalid(message: string, details: object = {}): never {
  throw new ApiError(502, "PLAN_VALIDATION_FAILED", message, details);
}

function sameUnique(left: string[], right: string[]): boolean {
  return left.length === new Set(left).size && right.length === new Set(right).size &&
    left.length === right.length && left.every((id) => right.includes(id));
}

export function sameObjectives(
  left: { id: string; text: string }[], right: { id: string; text: string }[],
): boolean {
  const keys = (entries: typeof left) => entries.map(({ id, text }) =>
    canonicalJson([id, text.normalize("NFC").trim().replace(/\s+/g, " ")]));
  return sameUnique(keys(left), keys(right));
}

function checkPlan(request: TextbookRequest, result: TextbookPlan): void {
  if (result.verification.coverage !== "pass" || result.verification.prerequisites !== "pass" ||
    result.verification.activities !== "pass") {
    invalid("教学验收未通过", { verification: result.verification });
  }
  const sections = new Map(request.input.sections.map((entry) => [entry.section_id, entry]));
  const textbookRefs = new Set([...sections.values()].map(({ source_ref }) => canonicalJson(source_ref)));
  const allowed = new Set([
    ...textbookRefs, ...request.input.existing_nodes.flatMap(({ source_refs }) => source_refs.map(canonicalJson)),
  ]);
  const checkSources = (references: z.infer<typeof refs>) => {
    if (!references.every((ref) => allowed.has(canonicalJson(ref)))) {
      invalid("教材编排引用了本次输入之外的原文或版本");
    }
  };
  const nodes = new Map(result.nodes.map((entry) => [entry.temp_id, entry]));
  if (nodes.size !== result.nodes.length) invalid("教材节点临时 ID 重复");
  const actualPractice = new Map<string, string[]>();
  for (const entry of result.nodes) {
    const targets = entry.objectives.map(({ id }) => id);
    if (new Set(targets).size !== targets.length) invalid("节点内的学习目标 ID 重复");
    checkSources(entry.source_refs);
    checkSources(entry.reading.source_refs);
    for (const practice of entry.activities) {
      const key = canonicalJson([entry.temp_id, practice.id]);
      if (actualPractice.has(key) || new Set(practice.objective_ids).size !== practice.objective_ids.length ||
        !practice.objective_ids.every((id) => targets.includes(id))) {
        invalid("练习引用了不存在的目标，或练习 ID 重复");
      }
      actualPractice.set(key, practice.objective_ids);
      checkSources(practice.source_refs);
    }
  }
  const existing = new Map(request.input.existing_nodes.map((entry) => [canonicalJson(entry.node_ref), entry]));
  const mappedNodes = new Set<string>();
  const reusedNodes = new Set<string>();
  for (const entry of result.reuse) {
    const draft = nodes.get(entry.temp_node_id);
    const old = existing.get(canonicalJson(entry.existing_node_ref));
    if (!draft || !old || mappedNodes.has(entry.temp_node_id) ||
      !entry.added_source_refs.every((ref) => textbookRefs.has(canonicalJson(ref)))) {
      invalid("旧节点映射不属于本次编排或含无效出处", { temp_node_id: entry.temp_node_id });
    }
    mappedNodes.add(entry.temp_node_id);
    if (entry.equivalent) {
      if (!sameObjectives(old.objectives, draft.objectives) || reusedNodes.has(old.node_ref.id)) {
        invalid("复用节点的学习要求或目标 ID 已变化", { node_ref: old.node_ref });
      }
      reusedNodes.add(old.node_ref.id);
    }
  }

  if (!sameUnique(result.coverage.map(({ section_id }) => section_id), request.input.scope.section_ids)) {
    invalid("教材小节覆盖不完整或重复", { expected_section_ids: request.input.scope.section_ids });
  }
  for (const entry of result.coverage) {
    const source = sections.get(entry.section_id);
    if (new Set(entry.node_ids).size !== entry.node_ids.length ||
      !entry.node_ids.every((id) => nodes.has(id)) ||
      !source || !entry.source_refs.every((ref) => canonicalJson(ref) === canonicalJson(source.source_ref)) ||
      !entry.node_ids.some((id) => nodes.get(id)?.source_refs.some(
        (ref) => canonicalJson(ref) === canonicalJson(source.source_ref)))) {
      invalid("小节覆盖和节点实际出处不一致", { section_id: entry.section_id });
    }
  }

  if (result.practice_alignment.length !== actualPractice.size) invalid("练习与目标的对应表不完整");
  for (const alignment of result.practice_alignment) {
    const key = canonicalJson([alignment.node_id, alignment.activity_id]);
    const expected = actualPractice.get(key);
    if (!expected || !sameUnique(expected, alignment.objective_ids)) invalid("练习与目标的对应表不一致");
    actualPractice.delete(key);
  }

  const full = result.routes.find((entry) => entry.kind === "full");
  const core = result.routes.find((entry) => entry.kind === "core");
  if (!full || !core || !sameUnique(full.node_ids, [...nodes.keys()])) invalid("缺少完整的全书路线或核心路线");

  const required = new Map(full.node_ids.map((id) => [id, new Set<string>()]));
  for (const entry of result.routes) {
    const routeNodeIds = new Set(entry.node_ids);
    if (routeNodeIds.size !== entry.node_ids.length ||
      new Set(entry.counted_node_ids).size !== entry.counted_node_ids.length ||
      !entry.node_ids.every((id) => nodes.has(id)) ||
      !entry.counted_node_ids.every((id) => routeNodeIds.has(id))) {
      invalid("路线节点或必计节点不合法");
    }
    for (const edge of entry.edges) {
      if (!routeNodeIds.has(edge.from_node_id) || !routeNodeIds.has(edge.to_node_id) || edge.from_node_id === edge.to_node_id) {
        invalid("路线关系指向无效节点");
      }
      if (edge.kind === "prerequisite") {
        const target = nodes.get(edge.to_node_id);
        if (!edge.reason_md || !target?.objectives.some(({ id }) => id === edge.target_objective_id)) {
          invalid("必要前置缺少教学理由或对应目标");
        }
        required.get(edge.to_node_id)?.add(edge.from_node_id);
      }
    }
  }
  const cleared = new Set<string>();
  while (cleared.size < required.size) {
    const before = cleared.size;
    for (const [id, incoming] of required) {
      if ([...incoming].every((dependency) => cleared.has(dependency))) cleared.add(id);
    }
    if (cleared.size === before) invalid("必要前置关系存在循环");
  }
}

export function parseTextbookResponse(request: TextbookRequest, raw: unknown) {
  let decoded = raw;
  if (typeof raw === "string") {
    try {
      decoded = JSON.parse(raw);
    } catch {
      invalid("工作流响应不是有效 JSON");
    }
  }
  const parsed = envelope.safeParse(decoded);
  if (!parsed.success || parsed.data.request_id !== request.request_id) {
    invalid("教材编排响应与本次请求不匹配");
  }
  const response = parsed.data;
  if (response.outcome !== "ok") {
    if (!response.issues.length || response.result != null) invalid("工作流未说明编排失败原因");
    return {
      outcome: response.outcome,
      issues: response.issues.map((issue) => ({
        code: issue.code, message: issue.message, section_id: issue.section_id,
      })),
    };
  }
  const shape = plan.safeParse(response.result);
  if (!shape.success) {
    invalid("教材编排结果结构不合法", { fields: shape.error.issues.slice(0, 8).map(({ path }) => path.join(".")) });
  }
  checkPlan(request, shape.data);
  return { outcome: response.outcome, plan: shape.data };
}
