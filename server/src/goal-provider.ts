import { isIP } from "node:net";
import { z } from "zod";
import { fixture } from "./fixtures.ts";
import { ApiError, canonicalJson } from "./model.ts";
import type { GoalRequest } from "./model.ts";
import { lessonPreparation, sourceRef } from "./plan-validation.ts";

const identifier = z.string().min(1).max(200);
const text = z.string().max(40_000).regex(/\S/);
const refs = z.array(sourceRef).min(1).max(40);
const source = z.object({
  id: identifier,
  revision: z.number().int().positive(),
  title: text,
  url: z.url({ protocol: /^https$/ }).refine((value) => {
    const url = new URL(value);
    return !url.username && !url.password && url.hostname.includes(".") && isIP(url.hostname) === 0;
  }),
  media_type: z.literal("text/html").default("text/html"),
  accessed_at: z.iso.datetime({ offset: true }),
  sections: z.array(z.object({ title: text, excerpt_md: text })).min(1).max(30),
});
const candidate = z.object({
  id: identifier,
  parent_candidate_id: identifier.optional(),
  preparation: lessonPreparation.omit({ source_refs: true }),
  source_refs: refs,
  based_on_refs: refs,
  recommended: z.boolean(),
  reason_md: text,
});
const goalPlan = z.object({
  milestone: z.object({ outcome: text }),
  candidates: z.array(candidate).min(2).max(12),
  source_catalog: z.array(source).max(20),
});
const needsSource = z.object({
  outcome: z.literal("needs_source"),
  message: text,
});

export type GoalPlan = z.infer<typeof goalPlan>;
export type GoalProvider = (request: GoalRequest) => Promise<unknown>;

function invalid(message: string, details: object = {}): never {
  throw new ApiError(502, "GOAL_PLAN_INVALID", message, details);
}

export function parseGoalPlan(request: GoalRequest, result: unknown):
  { outcome: "ok"; plan: GoalPlan } | { outcome: "needs_source"; message: string } {
  const missing = needsSource.safeParse(result);
  if (missing.success) return missing.data;
  const shape = goalPlan.safeParse(result);
  if (!shape.success) invalid("目标准备结果结构不合规", {
    fields: shape.error.issues.slice(0, 8).map(({ path }) => path.join(".")),
  });
  const plan = shape.data;

  const suppliedIds = new Set(request.materials.map(({ source_ref }) => source_ref.id));
  const sourceIds = new Set<string>();
  const allowed = new Set(request.materials.map(({ source_ref }) => canonicalJson(source_ref)));
  for (const entry of plan.source_catalog) {
    if (suppliedIds.has(entry.id) || sourceIds.has(entry.id)) invalid("公开来源 ID 重复或覆盖了已有来源");
    sourceIds.add(entry.id);
    const base = { kind: "source", id: entry.id, revision: entry.revision };
    allowed.add(canonicalJson(base));
    if (new Set(entry.sections.map(({ title }) => title)).size !== entry.sections.length) {
      invalid("公开来源的小节定位重复");
    }
    for (const { title } of entry.sections) allowed.add(canonicalJson({ ...base, locator: { section: title } }));
  }

  const candidates = new Map(plan.candidates.map((entry) => [entry.id, entry]));
  if (candidates.size !== plan.candidates.length || !plan.candidates.some(({ recommended }) => recommended)) {
    invalid("候选 ID 重复或缺少推荐节点");
  }
  for (const entry of plan.candidates) {
    const visited = new Set([entry.id]);
    let current = entry.parent_candidate_id;
    while (current !== undefined) {
      const parent = candidates.get(current);
      if (!parent || visited.has(current)) invalid("候选的先后关系无效或有环");
      visited.add(current);
      current = parent.parent_candidate_id;
    }
    const objectives = new Set(entry.preparation.objectives.map(({ id }) => id));
    const activities = new Set(entry.preparation.activities.map(({ id }) => id));
    if (objectives.size !== entry.preparation.objectives.length || activities.size !== entry.preparation.activities.length ||
      entry.preparation.activities.some(({ objective_ids }) => new Set(objective_ids).size !== objective_ids.length ||
        objective_ids.some((id) => !objectives.has(id)))) invalid("候选练习未对应有效的学习目标");
    const used = [
      ...entry.source_refs, ...entry.based_on_refs, ...entry.preparation.reading.source_refs,
      ...entry.preparation.activities.flatMap(({ source_refs }) => source_refs),
    ];
    if (!used.every((ref) => allowed.has(canonicalJson(ref)))) invalid("候选引用了未登记的来源或版本");
  }
  return { outcome: "ok", plan };
}

function materialGoal(request: GoalRequest) {
  const selected = request.materials.slice(0, 3);
  const activities = selected.length === 1 ? [...selected, selected[0]] : selected;
  const candidates = activities.map((material, index) => {
    const id = `candidate_${index + 1}`;
    const source_refs = [material.source_ref];
    const emphasis = ["找出关键概念", "解释一个例子", "自检适用范围"][index];
    return {
      id,
      parent_candidate_id: index === 0 ? undefined : `candidate_${index}`,
      reason_md: `（本地联调）从已提供的「${material.title}」开始，${emphasis}。`,
      source_refs,
      based_on_refs: source_refs,
      recommended: index === 0,
      preparation: {
        title: `${emphasis} · ${material.title}`,
        objectives: [{ id: `obj_${index + 1}`, text: `能结合所给原文${emphasis}。` }],
        reading: {
          intro_md: "（本地联调）先读原文，再写下自己的解释。",
          steps: ["打开出处并标出相关句子。"], key_points: [material.body_md.slice(0, 400)], source_refs,
        },
        activities: [{
          id: "act_explain", kind: "checkpoint", objective_ids: [`obj_${index + 1}`],
          prompt_md: `引用一处原文，试着${emphasis}。`, solution_md: material.body_md.slice(0, 400), source_refs,
        }],
      },
    };
  });
  return {
    milestone: { outcome: `结合已提供的材料，写出一段能回查出处的解释，推进目标「${request.goal.slice(0, 500)}」。` },
    candidates,
    source_catalog: [],
  };
}

export const mockGoal: GoalProvider = async (request) => {
  if (request.materials.length) return materialGoal(request);
  if (/网页访问|访问日志|dns|域名查询|缓存的到期/i.test(request.goal)) {
    return {
      milestone: fixture.goal_flow.milestone,
      candidates: fixture.goal_flow.candidates,
      source_catalog: fixture.sources.filter(({ id }) => id === "src_rfc1035" || id === "src_rfc9110"),
    };
  }
  return { outcome: "needs_source", message: "本地样例暂无与该目标匹配的公开资料，请上传一份相关材料后重试。" };
};

export function createGoalProvider(env: NodeJS.ProcessEnv): GoalProvider {
  const endpoint = env.GOAL_PROVIDER_URL;
  if (!endpoint) return mockGoal;
  if (new URL(endpoint).protocol !== "https:") throw new Error("GOAL_PROVIDER_URL must use HTTPS");
  const auth = env.GOAL_PROVIDER_AUTH_VALUE;
  return async (request) => {
    const signal = AbortSignal.timeout(30_000);
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        signal,
        redirect: "error",
        headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
        body: JSON.stringify(request),
      });
      if (!response.ok) throw new ApiError(502, "WORKFLOW_UNAVAILABLE", "目标教学服务不可用");
      return await response.json();
    } catch (error) {
      if (signal.aborted) throw new ApiError(504, "WORKFLOW_TIMEOUT", "目标准备超时，可以重试");
      if (error instanceof ApiError) throw error;
      if (error instanceof SyntaxError) throw new ApiError(502, "GOAL_PLAN_INVALID", "目标教学服务返回了无效 JSON");
      throw new ApiError(502, "WORKFLOW_UNAVAILABLE", "无法连接目标教学服务");
    }
  };
}
