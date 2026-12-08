import type { Pool } from "pg";
import { ApiError, canonicalJson, hasText, isObject } from "./model.ts";
import type { Focus, OperationJobInput, Ref, ResumeRequest, TextbookRequest } from "./model.ts";
import { runTool } from "./tools.ts";
import type { ToolContext } from "./tools.ts";

export interface TeachingToolDeclaration {
  name: string;
  description: string;
  parameters: object;
}

export interface TeachingConfig {
  system_prompt: string;
  tools: TeachingToolDeclaration[];
}

export interface ExecutionEvent {
  event: "started" | "model_call" | "section" | "result" | "error";
  detail: object;
}

export interface ExecutionReceipt {
  mode: "mock" | "declarations";
  model?: string;
  duration_ms: number;
  model_calls: object[];
  tool_calls: object[];
  events: ExecutionEvent[];
  request: object;
  result: unknown;
}

export interface TeachingService {
  health(): Promise<{ mode: string; teaching_version: string }>;
  config(role: string, operation: string): Promise<TeachingConfig>;
  step(body: object): Promise<Record<string, unknown>>;
  validate(kind: string, request: object, output: unknown): Promise<{ outcome: string; issues: object[] }>;
}

export class HttpTeachingService implements TeachingService {
  private readonly baseUrl: string;
  private readonly timeoutSeconds: number;

  constructor(baseUrl: string, timeoutSeconds: number) {
    this.baseUrl = baseUrl;
    this.timeoutSeconds = timeoutSeconds;
  }

  private async call(path: string, body?: object): Promise<unknown> {
    let response: Response;
    try {
      response = await fetch(new URL(path, this.baseUrl), {
        method: body ? "POST" : "GET",
        headers: body ? { "content-type": "application/json" } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutSeconds * 1_000),
      });
    } catch (error) {
      throw new ApiError(502, "TEACHING_UNAVAILABLE", "无法连接教学声明服务",
        { cause: error instanceof Error ? error.message : "unknown" });
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new ApiError(502, "TEACHING_INVALID", "教学声明服务响应不是 JSON");
    }
    if (!response.ok) {
      const error = isObject(payload) && isObject(payload.error) ? payload.error : {};
      throw new ApiError(502, "TEACHING_CONTRACT_ERROR", "教学声明服务拒绝了应用请求", {
        status: response.status, code: error.code, path: isObject(error.details) ? error.details.path : undefined,
      });
    }
    if (!isObject(payload) || !isObject(payload.data)) {
      throw new ApiError(502, "TEACHING_INVALID", "教学声明服务响应缺少 data");
    }
    return payload.data;
  }

  async health() {
    return await this.call("/health") as { mode: string; teaching_version: string };
  }

  async config(role: string, operation: string) {
    return await this.call("/config", { role, operation }) as TeachingConfig;
  }

  async step(body: object) {
    return await this.call("/steps", body) as Record<string, unknown>;
  }

  async validate(kind: string, request: object, output: unknown) {
    return await this.call("/validate", { kind, request, output }) as { outcome: string; issues: object[] };
  }
}

export interface ModelRequest {
  systemPrompt: string;
  context: unknown;
  tools: TeachingToolDeclaration[];
  toolContext: ToolContext;
}

export interface ModelResult {
  content: string;
  model: string;
  usage: object;
  calls: object[];
  toolCalls: object[];
}

export class ChatModelClient {
  private readonly endpoint: string;
  private readonly timeoutSeconds: number;
  private readonly jsonMode: boolean;
  private readonly env: NodeJS.ProcessEnv;

  constructor(env: NodeJS.ProcessEnv) {
    this.env = env;
    const baseUrl = env.TEACHING_MODEL_BASE_URL;
    const model = env.TEACHING_MODEL;
    if (!baseUrl || !model) throw new Error("TEACHING_MODEL_BASE_URL and TEACHING_MODEL are required");
    const url = new URL(baseUrl);
    if (!["http:", "https:"].includes(url.protocol)) throw new Error("TEACHING_MODEL_BASE_URL must use HTTP(S)");
    this.endpoint = baseUrl.replace(/\/$/, "") + "/chat/completions";
    this.timeoutSeconds = Number(env.TEACHING_MODEL_TIMEOUT_SECONDS ?? "120");
    this.jsonMode = env.TEACHING_MODEL_JSON_MODE !== "0";
  }

  async generate(request: ModelRequest): Promise<ModelResult> {
    const messages: object[] = [
      { role: "system", content: request.systemPrompt },
      { role: "user", content: typeof request.context === "string" ? request.context : JSON.stringify(request.context) },
    ];
    const tools = request.tools.map((tool) => ({ type: "function", function: tool }));
    const calls: object[] = [];
    const toolCalls: object[] = [];
    let usage: object = {};
    let model = this.env.TEACHING_MODEL!;
    for (let round = 0; round < 12; round++) {
      let response: Response;
      try {
        response = await fetch(this.endpoint, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(this.env.TEACHING_MODEL_API_KEY ? { authorization: `Bearer ${this.env.TEACHING_MODEL_API_KEY}` } : {}),
          },
          body: JSON.stringify({
            model, messages, stream: false,
            ...(tools.length ? { tools, tool_choice: "auto" } : {}),
            ...(this.jsonMode ? { response_format: { type: "json_object" } } : {}),
          }),
          signal: AbortSignal.timeout(this.timeoutSeconds * 1_000),
        });
      } catch (error) {
        throw new ApiError(504, "MODEL_TIMEOUT", "模型调用超时，可以基于同一任务快照重试",
          { cause: error instanceof Error ? error.message : "unknown" });
      }
      if (!response.ok) {
        throw new ApiError(502, "MODEL_HTTP_ERROR", `模型接口返回 HTTP ${response.status}`,
          { retryable: response.status === 408 || response.status === 429 || response.status >= 500 });
      }
      const body = await response.json() as {
        model?: string; usage?: object;
        choices?: { finish_reason?: string; message?: Record<string, unknown> }[];
      };
      const choice = body.choices?.[0];
      const message = choice?.message;
      if (!message) throw new ApiError(502, "INVALID_MODEL_RESPONSE", "模型没有返回可用消息");
      model = body.model ?? model;
      usage = body.usage ?? usage;
      calls.push({ round, model, finish_reason: choice.finish_reason, usage: body.usage ?? {} });
      if (choice.finish_reason === "length") throw new ApiError(502, "MODEL_OUTPUT_TRUNCATED", "模型输出被截断");
      messages.push(message);
      const requested = Array.isArray(message.tool_calls) ? message.tool_calls : [];
      if (!requested.length) {
        if (!hasText(message.content)) throw new ApiError(502, "EMPTY_MODEL_OUTPUT", "模型没有返回教学结果");
        return { content: message.content, model, usage, calls, toolCalls };
      }
      const results = await Promise.all(requested.map(async (call: unknown) => {
        if (!isObject(call) || !isObject(call.function) || !hasText(call.function.name)) {
          throw new ApiError(502, "INVALID_MODEL_RESPONSE", "模型工具调用结构无效");
        }
        let args: unknown = {};
        try {
          args = JSON.parse(String(call.function.arguments ?? "{}"));
        } catch {
          throw new ApiError(502, "INVALID_MODEL_RESPONSE", "模型工具参数不是 JSON");
        }
        const started = Date.now();
        const result = await runTool(request.toolContext.pool, request.toolContext, String(call.function.name), args);
        const entry = { id: call.id, name: call.function.name, args, result, duration_ms: Date.now() - started };
        toolCalls.push(entry);
        return { role: "tool", tool_call_id: call.id, content: JSON.stringify(result) };
      }));
      messages.push(...results);
    }
    throw new ApiError(502, "MODEL_TOOL_LOOP_EXCEEDED", "模型工具调用轮次超过上限");
  }
}

function parseJsonContent(content: string): unknown {
  const trimmed = content.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    throw new ApiError(502, "MODEL_OUTPUT_INVALID", "模型输出不是有效 JSON");
  }
}

function modelCallRecords(result: ModelResult): object[] {
  return result.calls.map((call) => ({
    ...(isObject(call) ? call : {}),
    model: isObject(call) && typeof call.model === "string" ? call.model : result.model,
  }));
}

function stepOperation(step: string): { role: "teacher" | "keeper"; operation: string } {
  const operations: Record<string, { role: "teacher" | "keeper"; operation: string }> = {
    analyze_section: { role: "teacher", operation: "textbook_section" },
    collect_sections: { role: "teacher", operation: "textbook_draft" },
    prepare_review: { role: "teacher", operation: "textbook_independent" },
    compare_review: { role: "teacher", operation: "textbook_review" },
    prepare_resume: { role: "teacher", operation: "resume_branch" },
  };
  return operations[step] ?? { role: "teacher", operation: "textbook_draft" };
}

export interface WorkflowExecution {
  output: unknown;
  receipt: ExecutionReceipt;
}

export async function executeWorkflow(
  pool: Pool,
  learner: string,
  request: TextbookRequest | ResumeRequest,
  teaching: TeachingService,
  model: ChatModelClient | undefined,
  options: { jobId: string; graphId: string; focus?: Focus | null; env?: NodeJS.ProcessEnv } ,
): Promise<WorkflowExecution> {
  const started = Date.now();
  const events: ExecutionEvent[] = [{ event: "started", detail: { workflow: request.workflow } }];
  const modelCalls: object[] = [];
  const toolCalls: object[] = [];
  const payload = JSON.stringify(request);
  const input = request.input as Record<string, unknown>;
  const focus = options.focus ?? (isObject(input.focus) ? input.focus as unknown as Focus : null);
  const graphId = options.graphId;
  const initialRefs = [
    ...(Array.isArray(input.allowed_refs) ? input.allowed_refs : []),
    ...(Array.isArray(input.sections)
      ? input.sections.flatMap((section) => isObject(section) && isObject(section.source_ref) ? [section.source_ref] : [])
      : []),
    ...(Array.isArray(input.assessment_refs) ? input.assessment_refs : []),
    ...(Array.isArray(input.source_catalog)
      ? input.source_catalog.flatMap((source) => isObject(source) && typeof source.id === "string" &&
          Number.isInteger(source.revision) ? [{ kind: "source", id: source.id, revision: source.revision }] : [])
      : []),
    ...(Array.isArray(input.existing_nodes)
      ? input.existing_nodes.flatMap((node) => isObject(node) && isObject(node.node_ref) ? [node.node_ref] : [])
      : []),
    ...(Array.isArray(input.branch_records)
      ? input.branch_records.flatMap((record) => isObject(record) && typeof record.id === "string" &&
          Number.isInteger(record.revision) ? [{ kind: "record", id: record.id, revision: record.revision }] : [])
      : []),
  ] as Ref[];
  const citableRefs = new Set(initialRefs.map(canonicalJson));
  let step = request.workflow === "textbook_plan" ? "prepare_textbook" : "prepare_resume";
  let carry: Record<string, unknown> = {};
  let analysis: unknown[] = [];
  let repairRound = 0;
  const sectionRows = await pool.query<{ section_id: string; document: unknown }>(
    "SELECT section_id, document FROM job_sections WHERE job_id = $1",
    [options.jobId],
  );
  const completedSections = new Map(sectionRows.rows.map(({ section_id, document }) => [section_id, document]));
  analysis = [...completedSections.values()];
  let output: unknown;
  for (let guard = 0; guard < 400; guard++) {
    let response: Record<string, unknown>;
    if (step === "analyze_section" || step === "append_analysis") {
      response = await teaching.step({ step, ...carry });
    } else {
      response = await teaching.step({ step, payload_json: payload, repair_round: repairRound, ...carry });
    }
    if (response.action === "continue" && Array.isArray(response.section_inputs)) {
      for (const sectionJson of response.section_inputs) {
        const parsed = JSON.parse(String(sectionJson)) as { section?: { section_id?: string } };
        const sectionId = parsed.section?.section_id;
        if (!sectionId) throw new ApiError(502, "TEACHING_INVALID", "分节输入缺少 section_id");
        if (completedSections.has(sectionId)) {
          events.push({ event: "section", detail: { section_id: sectionId, reused: true } });
          continue;
        }
        const generated = await teaching.step({ step: "analyze_section", section_json: String(sectionJson) });
        if (generated.action !== "generate") throw new ApiError(502, "TEACHING_INVALID", "分节分析没有返回 generate");
        if (!model) throw new ApiError(502, "MODEL_UNAVAILABLE", "教学声明要求模型生成，但尚未配置模型");
        const result = await model.generate({
          systemPrompt: String(generated.prompt), context: generated.context_json, tools: generated.tools as TeachingToolDeclaration[],
          toolContext: {
            pool, learner, graphId, focus, role: "teacher", operation: "textbook_section",
            citableRefs, publicCandidateIds: new Set(), env: options.env,
          },
        });
        modelCalls.push(...modelCallRecords(result));
        toolCalls.push(...result.toolCalls);
        events.push({ event: "model_call", detail: { step: "analyze_section", section_id: sectionId, model: result.model } });
        const appended = await teaching.step({
          step: "append_analysis", section_json: String(sectionJson), analysis_output: result.content,
          analysis_json: JSON.stringify(analysis),
        });
        if (appended.action !== "continue") throw new ApiError(502, "TEACHING_INVALID", "分节分析没有返回 continue");
        analysis = JSON.parse(String(appended.analysis_json));
        completedSections.set(sectionId, appended.row);
        await pool.query(
          `INSERT INTO job_sections (job_id, section_id, document) VALUES ($1, $2, $3)
           ON CONFLICT (job_id, section_id) DO UPDATE SET document = excluded.document, updated_at = now()`,
          [options.jobId, sectionId, appended.row],
        );
        events.push({ event: "section", detail: { section_id: sectionId, reused: false } });
      }
      step = "collect_sections";
      carry = { analysis_json: JSON.stringify(analysis) };
      continue;
    }
    if (response.action === "continue") {
      if (typeof response.analysis_json === "string") analysis = JSON.parse(response.analysis_json);
      step = "collect_sections";
      carry = { analysis_json: JSON.stringify(analysis) };
      continue;
    }
    if (response.action === "generate") {
      const operation = stepOperation(step);
      if (!model) throw new ApiError(502, "MODEL_UNAVAILABLE", "教学声明要求模型生成，但尚未配置模型");
      const result = await model.generate({
        systemPrompt: String(response.prompt), context: response.context_json,
        tools: response.tools as TeachingToolDeclaration[],
        toolContext: {
          pool, learner, graphId, focus, role: operation.role, operation: operation.operation,
          citableRefs, publicCandidateIds: new Set(), env: options.env,
        },
      });
      modelCalls.push(...modelCallRecords(result));
      toolCalls.push(...result.toolCalls);
      events.push({ event: "model_call", detail: { step, model: result.model } });
      step = String(response.next_step);
      carry = { ...carry, [String(response.next_input)]: result.content };
      if (response.repair_round !== undefined) repairRound = Number(response.repair_round);
      continue;
    }
    if (response.action === "needs_source") {
      output = JSON.parse(String(response.result_json));
      break;
    }
    if (response.action === "done") {
      output = JSON.parse(String(response.result_json));
      break;
    }
    throw new ApiError(502, "TEACHING_INVALID", "教学步骤返回了未知动作", { action: response.action });
  }
  if (output === undefined) throw new ApiError(502, "TEACHING_INVALID", "教学步骤超过执行上限");
  const validation = await teaching.validate(request.workflow, request, output);
  if (validation.outcome === "failed") {
    throw new ApiError(502, "TEACHING_RESULT_INVALID", "教学结果未通过校验", { issues: validation.issues });
  }
  events.push({ event: "result", detail: { outcome: validation.outcome } });
  return {
    output,
    receipt: {
      mode: "declarations", model: modelCalls.at(-1) ? String((modelCalls.at(-1) as { model?: string }).model) : undefined,
      duration_ms: Date.now() - started, model_calls: modelCalls, tool_calls: toolCalls, events,
      request, result: output,
    },
  };
}

export async function executeOperation(
  pool: Pool,
  learner: string,
  input: OperationJobInput,
  teaching: TeachingService,
  model: ChatModelClient,
  env: NodeJS.ProcessEnv = process.env,
): Promise<WorkflowExecution> {
  const started = Date.now();
  const config = await teaching.config(input.role, input.operation);
  const request: Record<string, unknown> = { ...input.request, allowed_refs: input.allowed_refs };
  const citableRefs = new Set(input.allowed_refs.map(canonicalJson));
  const result = await model.generate({
    systemPrompt: config.system_prompt,
    context: request,
    tools: config.tools,
    toolContext: {
      pool, learner, graphId: input.focus?.graph_id ?? "", focus: input.focus ?? null,
      role: input.role, operation: input.operation, examAttemptId: input.exam_attempt_id,
      citableRefs, publicCandidateIds: new Set(), env,
    },
  });
  request.allowed_refs = [...citableRefs].map((key) => JSON.parse(key) as Ref);
  const output = parseJsonContent(result.content);
  const validation = await teaching.validate(`${input.role}/${input.operation}`, request, output);
  if (validation.outcome !== "ok") {
    throw new ApiError(validation.outcome === "needs_source" ? 422 : 502,
      validation.outcome === "needs_source" ? "NEEDS_SOURCE" : "TEACHING_RESULT_INVALID",
      validation.outcome === "needs_source" ? "教学任务需要补充资料" : "教学结果未通过校验",
      { issues: validation.issues });
  }
  return {
    output,
    receipt: {
      mode: "declarations", model: result.model, duration_ms: Date.now() - started,
      model_calls: result.calls, tool_calls: result.toolCalls,
      events: [{ event: "started", detail: { operation: input.operation } }, { event: "result", detail: { outcome: "ok" } }],
      request, result: output,
    },
  };
}
