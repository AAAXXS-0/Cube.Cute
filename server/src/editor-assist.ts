import type { PoolClient } from "pg";
import { activeExam } from "./exams.ts";
import { ApiError, hasText, isObject } from "./model.ts";

export interface EditorAssistInput {
  action: "format" | "diagram";
  markdown?: string;
  description?: string;
}

function localFormatMarkdown(markdown: string): string {
  return markdown
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function localMermaidDiagram(description: string): string {
  const safeTitle = description.replace(/["\n\r[\](){}]/g, " ").trim().slice(0, 60) || "概念关系";
  return `flowchart LR\n  A["${safeTitle}"] --> B["关键推导"]`;
}

async function callEditorModel(
  prompt: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const baseUrl = env.TEACHING_MODEL_BASE_URL;
  const model = env.TEACHING_MODEL;
  if (!baseUrl || !model || env.TEACHING_EXECUTOR_MODE !== "declarations") return null;
  const timeoutMs = Math.max(5_000, Number(env.TEACHING_MODEL_TIMEOUT_SECONDS ?? 30) * 1_000);
  const url = baseUrl.replace(/\/+$/, "") + "/chat/completions";
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (env.TEACHING_MODEL_API_KEY) headers.authorization = `Bearer ${env.TEACHING_MODEL_API_KEY}`;
  const response = await fetch(url, {
    method: "POST",
    headers,
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model,
      temperature: 0.2,
      messages: [
        {
          role: "system",
          content: "你是纯排版与绘图辅助工具。只输出整理后的 Markdown 或 Mermaid 代码，不要续写新的学习推导或评价正误。",
        },
        { role: "user", content: prompt },
      ],
    }),
  });
  if (!response.ok) return null;
  const json: unknown = await response.json();
  if (!isObject(json) || !Array.isArray(json.choices)) return null;
  const first = json.choices[0];
  if (!isObject(first) || !isObject(first.message) || typeof first.message.content !== "string") return null;
  return first.message.content.trim() || null;
}

export async function assistEditor(
  client: PoolClient,
  learner: string,
  input: EditorAssistInput,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ result: string | null }> {
  const exam = await activeExam(client, learner);
  if (exam) {
    throw new ApiError(409, "EXAM_LOCKED", "计时自测中禁止使用编辑辅助", { attempt_id: exam.id });
  }
  if (input.action === "format") {
    if (!hasText(input.markdown)) {
      throw new ApiError(422, "INVALID_INPUT", "排版辅助需要提供 markdown 内容");
    }
    const remote = await callEditorModel(`请整理以下 Markdown 与 LaTeX 公式的排版格式，不要改动原意：\n\n${input.markdown}`, env)
      .catch(() => null);
    return { result: remote ?? localFormatMarkdown(input.markdown) };
  }
  if (input.action === "diagram") {
    if (!hasText(input.description)) {
      throw new ApiError(422, "INVALID_INPUT", "生成流程图需要提供 description 描述");
    }
    const remote = await callEditorModel(`请根据以下描述生成简洁的 Mermaid 流程图代码：\n\n${input.description}`, env)
      .catch(() => null);
    return { result: remote ?? localMermaidDiagram(input.description) };
  }
  throw new ApiError(422, "INVALID_INPUT", "不支持的编辑辅助动作");
}
