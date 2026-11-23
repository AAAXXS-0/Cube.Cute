import { ApiError, canonicalJson, hasText, isObject, versionRef } from "./model.ts";
import type { Ref, TeacherInput } from "./model.ts";
import { jsonTeachingProvider } from "./teaching-http.ts";

export type TeacherProvider = (request: TeacherInput) => Promise<unknown>;

export const mockTeacher: TeacherProvider = async (request) => {
  const { intent, record, context_records } = request;
  const refs = [versionRef("record", record), ...record.refs];
  const previous = context_records?.[0];
  if (intent === "ask" && previous) {
    const excerpt = previous.body_md.replace(/\s+/g, " ").trim().slice(0, 180);
    return {
      reply_md: `（本地联调）你之前在笔记里写了「${excerpt}」。可以从这段理解出发，再结合这次问题的条件。`,
      used_refs: [...refs, versionRef("record", previous)],
    };
  }
  return {
    reply_md: intent === "check"
      ? "（本地联调）已保存待核查版本，当前未给出教学评价。"
      : "（本地联调）已按提问时的学习节点保存问题和引用。",
    used_refs: refs,
  };
};

export function createTeacherProvider(env: NodeJS.ProcessEnv): TeacherProvider {
  const endpoint = env.TEACHER_PROVIDER_URL;
  if (!endpoint) return mockTeacher;
  const ask = jsonTeachingProvider<TeacherInput>(endpoint, env.TEACHER_PROVIDER_AUTH_VALUE, "Teacher 问答");
  return (request) => request.intent === "ask" ? ask(request) : mockTeacher(request);
}

export function parseTeacherAnswer(input: TeacherInput, raw: unknown): { reply_md: string; used_refs: Ref[] } {
  if (!isObject(raw) || !hasText(raw.reply_md) || raw.reply_md.length > 40_000 ||
    !Array.isArray(raw.used_refs) || raw.used_refs.length > 60) {
    throw new ApiError(502, "WORKFLOW_INVALID", "Teacher 答复结构不合法");
  }
  const allowed = new Set([
    versionRef("record", input.record), ...input.record.refs,
    ...(input.context_records ?? []).map((record) => versionRef("record", record)),
  ].map(canonicalJson));
  if (!raw.used_refs.every((ref) => allowed.has(canonicalJson(ref)))) {
    throw new ApiError(502, "WORKFLOW_INVALID", "Teacher 使用了本次任务范围之外的引用");
  }
  const refs = raw.used_refs as Ref[];
  return { reply_md: raw.reply_md, used_refs: [...new Map(refs.map((ref) => [canonicalJson(ref), ref])).values()] };
}
