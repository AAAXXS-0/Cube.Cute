import { fixture } from "./fixtures.ts";
import { ApiError, canonicalJson, hasText, isObject, versionRef } from "./model.ts";
import type { Ref, ResumeRequest, ResumeResponse } from "./model.ts";

export type ResumeProvider = (request: ResumeRequest) => Promise<unknown>;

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
    || !hasText(result.next_step_md) || !Array.isArray(result.used_refs)) {
    throw invalid();
  }
  const allowed = new Set(request.input.allowed_refs.map(canonicalJson));
  if (!result.used_refs.every((ref) => allowed.has(canonicalJson(ref)))) {
    throw new ApiError(502, "WORKFLOW_INVALID", "续学结果使用了请求快照之外的引用");
  }
  return {
    outcome,
    result: { reply_md: result.reply_md, used_refs: result.used_refs as Ref[], next_step_md: result.next_step_md },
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
    result: { ...result, used_refs: latest ? [versionRef("record", latest)] : [] },
    issues: [],
  };
};

export function createResumeProvider(env: NodeJS.ProcessEnv): ResumeProvider {
  const mode = env.WORKFLOW_MODE ?? "mock";
  if (mode === "mock") return mockResume;
  if (mode !== "agentarts") throw new Error("WORKFLOW_MODE must be mock or agentarts");

  const url = env.AGENTARTS_RESUME_URL;
  const auth = env.AGENTARTS_RESUME_AUTH_VALUE;
  if (!url || !auth || new URL(url).protocol !== "https:") {
    throw new Error("AgentArts mode requires an HTTPS deployment URL and an auth value");
  }
  const authHeader = env.AGENTARTS_RESUME_AUTH_HEADER ?? "Authorization";
  const resultPath = (env.AGENTARTS_RESUME_RESULT_PATH || "result_json").split(".");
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
      if (signal.aborted) throw new ApiError(504, "WORKFLOW_TIMEOUT", "续学任务超时，可以重试");
      if (error instanceof SyntaxError) throw new ApiError(502, "WORKFLOW_INVALID", "AgentArts 响应不是有效 JSON");
      if (error instanceof ApiError) throw error;
      throw new ApiError(502, "WORKFLOW_UNAVAILABLE", "无法连接 AgentArts");
    }
  };
}
