import { fixture, miniTextbook } from "./fixtures.ts";
import { textSections } from "./materials.ts";
import { ApiError, canonicalJson, hasText, isObject, versionRef } from "./model.ts";
import type { Ref, ResumeRequest, ResumeResponse, TextbookRequest } from "./model.ts";
import { sameObjectives } from "./plan-validation.ts";
import type { TextbookPlan } from "./plan-validation.ts";

export type ResumeProvider = (request: ResumeRequest) => Promise<unknown>;
export type TextbookProvider = (request: TextbookRequest) => Promise<unknown>;

export function parseResumeResponse(request: ResumeRequest, raw: unknown): ResumeResponse {
  const invalid = () => new ApiError(502, "WORKFLOW_INVALID", "续学任务返回了无法采用的结果");
  let decoded = raw;
  if (typeof raw === "string") {
    try {
      decoded = JSON.parse(raw);
    } catch {
      throw invalid();
    }
  }
  if (!isObject(decoded)
    || decoded.schema_version !== request.schema_version
    || decoded.workflow !== request.workflow
    || decoded.request_id !== request.request_id
    || !Array.isArray(decoded.issues)
    || !decoded.issues.every((issue) => isObject(issue) && hasText(issue.code) && hasText(issue.message))) {
    throw invalid();
  }
  const { outcome, result, issues } = decoded;
  if (outcome === "failed" || outcome === "needs_source") {
    if (result != null || issues.length === 0) throw invalid();
    return { outcome, issues: issues.map(({ code, message }) => ({ code, message })) };
  }
  if (outcome !== "ok" || !isObject(result) || !hasText(result.reply_md)
    || !hasText(result.next_step_md) || !Array.isArray(result.used_refs)
    || !isObject(result.branch_summary)
    || !Array.isArray(result.branch_summary.resolved_points)
    || !Array.isArray(result.branch_summary.open_questions)
    || !Array.isArray(result.branch_summary.verified_refs)) {
    throw invalid();
  }
  const allowed = new Set(request.input.allowed_refs.map(canonicalJson));
  if (![...result.used_refs, ...result.branch_summary.verified_refs]
    .every((ref) => allowed.has(canonicalJson(ref)))) {
    throw new ApiError(502, "WORKFLOW_INVALID", "续学结果使用了请求快照之外的引用");
  }
  return {
    outcome,
    result: {
      reply_md: result.reply_md, used_refs: result.used_refs as Ref[], next_step_md: result.next_step_md,
      branch_summary: {
        resolved_points: result.branch_summary.resolved_points as string[],
        open_questions: result.branch_summary.open_questions as string[],
        verified_refs: result.branch_summary.verified_refs as Ref[],
      },
    },
  };
}

export const mockResume: ResumeProvider = async (request) => {
  const [latest] = request.input.branch_records;
  const sample = fixture.workflows.resume_branch;
  const matched = [sample, sample.alternate].find((entry) =>
    latest?.body_md === entry.request.input.branch_records[0].body_md);
  const result = matched?.expected.result ?? {
    reply_md: latest
      ? "（本地联调）回到原问题，先对照这次支线留下的记录。"
      : "（本地联调）已回到原断点，本次支线暂无已保存的成果。",
    next_step_md: "从离开前的问题继续。",
  };
  return {
    schema_version: request.schema_version,
    workflow: request.workflow,
    request_id: request.request_id,
    outcome: "ok",
    result: {
      ...result,
      used_refs: latest ? [versionRef("record", latest)] : [],
      branch_summary: matched?.expected.result.branch_summary ?? {
        resolved_points: [], open_questions: ["本次支线没有留下可复用的已保存成果。"], verified_refs: [],
      },
    },
    issues: [],
  };
};

export function createResumeProvider(env: NodeJS.ProcessEnv): ResumeProvider {
  const mode = env.WORKFLOW_MODE ?? "mock";
  if (mode === "mock") return mockResume;
  if (mode !== "agentarts") throw new Error("WORKFLOW_MODE must be mock or agentarts");

  return createAgentArtsCaller(env, "RESUME");
}

export function createTextbookProvider(env: NodeJS.ProcessEnv): TextbookProvider {
  const mode = env.TEXTBOOK_WORKFLOW_MODE ?? env.WORKFLOW_MODE ?? "mock";
  if (mode === "mock") return mockTextbook;
  if (mode !== "agentarts") throw new Error("TEXTBOOK_WORKFLOW_MODE must be mock or agentarts");
  if (!env.AGENTARTS_TEXTBOOK_URL || !env.AGENTARTS_TEXTBOOK_AUTH_VALUE) {
    return async () => { throw new ApiError(502, "WORKFLOW_UNAVAILABLE", "教材编排的 AgentArts 部署尚未配置"); };
  }
  return createAgentArtsCaller(env, "TEXTBOOK");
}

function createAgentArtsCaller<Request extends { request_id: string }>(
  env: NodeJS.ProcessEnv, workflow: "RESUME" | "TEXTBOOK",
): (request: Request) => Promise<unknown> {
  const url = env[`AGENTARTS_${workflow}_URL`];
  const auth = env[`AGENTARTS_${workflow}_AUTH_VALUE`];
  if (!url || !auth || new URL(url).protocol !== "https:") {
    throw new Error("AgentArts mode requires an HTTPS deployment URL and an auth value");
  }
  const authHeader = env[`AGENTARTS_${workflow}_AUTH_HEADER`] ?? "Authorization";
  const resultPath = (env[`AGENTARTS_${workflow}_RESULT_PATH`] || "result_json").split(".");
  return async (request) => {
    const signal = AbortSignal.timeout(30_000);
    try {
      const response = await fetch(url, {
        method: "POST",
        redirect: "error",
        signal,
        headers: {
          "content-type": "application/json",
          [authHeader]: auth,
          "x-hw-agentarts-session-id": request.request_id,
        },
        body: JSON.stringify({ inputs: { payload_json: JSON.stringify(request) } }),
      });
      if (!response.ok) throw new ApiError(502, "WORKFLOW_UNAVAILABLE", "AgentArts 调用失败");
      const body: unknown = await response.json();
      return resultPath.reduce<unknown>(
        (value, key) => isObject(value) && Object.hasOwn(value, key) ? value[key] : undefined,
        body,
      );
    } catch (error) {
      if (signal.aborted) throw new ApiError(504, "WORKFLOW_TIMEOUT", "教学任务超时，可以重试");
      if (error instanceof SyntaxError) throw new ApiError(502, "WORKFLOW_INVALID", "AgentArts 响应不是有效 JSON");
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, "WORKFLOW_UNAVAILABLE", "无法连接 AgentArts");
    }
  };
}

const miniSections = textSections(miniTextbook, true);

function localPlan(request: TextbookRequest): TextbookPlan {
  const { sections } = request.input;
  const original = miniSections.every((entry) =>
    sections.some((section) => section.title === entry.title && section.text_md === entry.text_md));
  if (original && sections.length === miniSections.length) {
    const sample = fixture.workflows.textbook_plan;
    const plan = structuredClone(sample.expected.result);
    const byTitle = new Map(sections.map((section) => [section.title, section]));
    const sourceRefs = (refs: Ref[]) => refs.map((ref) =>
      byTitle.get(ref.locator!.section!)!.source_ref as TextbookPlan["nodes"][number]["source_refs"][number]);
    for (const node of plan.nodes) {
      node.source_refs = sourceRefs(node.source_refs);
      node.reading.source_refs = sourceRefs(node.reading.source_refs);
      for (const exercise of node.activities) exercise.source_refs = sourceRefs(exercise.source_refs);
    }
    for (const coverage of plan.coverage) {
      const title = sample.request.input.sections.find((entry) => entry.section_id === coverage.section_id)!.title;
      coverage.section_id = byTitle.get(title)!.section_id;
      coverage.source_refs = sourceRefs(coverage.source_refs);
    }
    const existing = request.input.existing_nodes;
    const claimed = new Set<string>();
    for (const draft of plan.nodes) {
      const choice = existing.find((entry) => !claimed.has(entry.node_ref.id) &&
        sameObjectives(entry.objectives, draft.objectives));
      if (choice) {
        claimed.add(choice.node_ref.id);
        plan.reuse.push({
          temp_node_id: draft.temp_id,
          existing_node_ref: { kind: "node", id: choice.node_ref.id, revision: choice.node_ref.revision },
          equivalent: true,
          reason_md: "教材节点与原节点的学习目标一致，可沿用原节点并补教材出处。",
          added_source_refs: draft.source_refs,
        });
      }
    }
    if (request.input.intent === "add_textbook") {
      const sample = fixture.goal_flow.add_textbook.expected.result.reuse.find((entry) => !entry.equivalent);
      const draft = plan.nodes.find(({ temp_id }) => temp_id === sample?.temp_node_id);
      const baseline = fixture.goal_flow.adopted_nodes.find(({ id }) => id === sample?.existing_node_ref.id);
      const candidates = baseline ? existing.filter((old) => sameObjectives(old.objectives, baseline.objectives)) : [];
      const old = candidates.length === 1 ? candidates[0] : undefined;
      if (sample && old && draft &&
        !plan.reuse.some(({ temp_node_id }) => temp_node_id === draft.temp_id)) {
        plan.reuse.push({
          ...sample,
          existing_node_ref: { kind: "node", id: old.node_ref.id, revision: old.node_ref.revision },
          added_source_refs: draft.source_refs,
        });
      }
    }
    return plan;
  }

  const nodes = sections.map((section, index): TextbookPlan["nodes"][number] => {
    const source = section.source_ref as TextbookPlan["nodes"][number]["source_refs"][number];
    const excerpt = section.text_md.slice(0, 400);
    return {
      temp_id: `unit_${index + 1}`, kind: "mainline", title: section.title,
      objectives: [{ id: "obj_explain", text: "能引用原文说明本节的核心内容。" }],
      reading: {
        intro_md: "（本地联调）打开原文，找出关键表述。",
        steps: ["先读本节，再用自己的话复述。"],
        key_points: [excerpt], source_refs: [source],
      },
      activities: [{
        id: "act_explain", kind: "checkpoint", objective_ids: ["obj_explain"],
        prompt_md: "选一处原文并用自己的话说明它在讲什么。",
        solution_md: excerpt, source_refs: [source],
      }],
      source_refs: [source],
    };
  });
  const nodeIds = nodes.map(({ temp_id }) => temp_id);
  return {
    nodes, routes: [
      { kind: "full", title: "教材全书", node_ids: nodeIds, counted_node_ids: nodeIds, edges: [] },
      { kind: "core", title: "本地联调核心路线", node_ids: nodeIds.slice(0, 1), counted_node_ids: nodeIds.slice(0, 1), edges: [] },
    ],
    coverage: sections.map((section, index) => ({
      section_id: section.section_id, node_ids: [nodeIds[index]],
      disposition: "taught", source_refs: nodes[index].source_refs,
    })),
    practice_alignment: nodeIds.map((id) => ({
      activity_id: "act_explain", node_id: id, objective_ids: ["obj_explain"], check: "联调样例引用本节原文。",
    })),
    reuse: [], verification: { coverage: "pass", prerequisites: "pass", activities: "pass", issues: [] },
  };
}

export const mockTextbook: TextbookProvider = async (request) => ({
  schema_version: request.schema_version,
  workflow: request.workflow,
  request_id: request.request_id,
  outcome: "ok",
  result: localPlan(request),
  issues: [],
});
