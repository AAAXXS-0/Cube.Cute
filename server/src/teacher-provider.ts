import { z } from "zod";
import { fixture } from "./fixtures.ts";
import { ApiError, canonicalJson, hasText, isObject, versionRef } from "./model.ts";
import type { EvidenceDraft, FeedbackDraft, KeeperDelegation, Ref, TeacherInput } from "./model.ts";
import { independenceLevels } from "./study-feedback.ts";
import { jsonTeachingProvider } from "./teaching-http.ts";

export type TeacherProvider = (request: TeacherInput) => Promise<unknown>;

export interface TeacherAnswer {
  reply_md: string;
  used_refs: Ref[];
  feedback: FeedbackDraft[];
  evidence: EvidenceDraft[];
  resolved_feedback_refs: Ref[];
  clarification_options: { id: string; label_md: string }[];
  related_retraction?: { suggestion_id: string; correction_md: string };
  keeper_delegations?: KeeperDelegation[];
}

function referenceKey(ref: unknown): string {
  return canonicalJson(ref);
}

function answerRefs(input: TeacherInput): Ref[] {
  return [
    versionRef("record", input.record), ...input.record.refs,
    ...(input.context_records ?? []).map((record) => versionRef("record", record)),
    ...(input.reference_materials ?? []).map(({ ref }) => ref),
    ...(input.review ? [versionRef("record", input.review.target), ...input.review.prior_feedback.map(
      ({ feedback_ref }) => feedback_ref,
    )] : []),
  ];
}

export const mockTeacher: TeacherProvider = async (request) => {
  const { intent, record, context_records, review } = request;
  const refs = [versionRef("record", record), ...record.refs];
  const related = request.related_review;
  const incorrect = fixture.keeper_case.incorrect_variant;
  if (intent === "check" && related && related.relation_kind === "prerequisite" &&
    related.reason_md === incorrect.reason_md && incorrect.correction_md) {
    return {
      reply_md: "（本地联调）" + incorrect.correction_md,
      used_refs: [...refs, related.source_ref],
      related_retraction: { suggestion_id: related.id, correction_md: incorrect.correction_md },
    };
  }
  if (intent === "check" && review) {
    const sample = fixture.feedback_case;
    const target = review.target;
    const targetRef = versionRef("record", target);
    const allowed = answerRefs(request);
    const citedSource = allowed.find((ref) => ref.kind === "source");
    if (target.body_md === sample.submitted.body_md && citedSource) {
      const isAllowed = (ref: Ref) => allowed.some((known) => referenceKey(known) === referenceKey(ref));
      return {
        reply_md: "（本地联调）" + sample.teacher_output.reply_md,
        used_refs: [targetRef, citedSource],
        feedback: sample.teacher_output.feedback.map((item) => ({
          ...item, target_record_ref: targetRef,
          refs: item.refs.every(isAllowed) ? item.refs : [citedSource],
        })),
      };
    }
    if (target.body_md === sample.revised_after_hint.body_md && review.prior_feedback.length) {
      const knownAnchors = new Set(sample.teacher_output.feedback.map(({ anchor_quote }) => anchor_quote));
      return {
        reply_md: "（本地联调）修订已区分缓存取得、权威更新和缓存到期三个时刻。",
        used_refs: [targetRef],
        resolved_feedback_refs: review.prior_feedback.filter(({ anchor_quote }) => knownAnchors.has(anchor_quote))
          .map(({ feedback_ref }) => feedback_ref),
      };
    }
    const activity = review.assessment_targets.find(({ objective_ids }) => objective_ids.includes(sample.evidence.objective_id));
    if (activity && target.body_md === sample.independent_attempt.body_md) {
      return {
        reply_md: "（本地联调）你算出了到期时刻，并说明了旧答案成立的条件。",
        used_refs: [targetRef],
        evidence: [{
          ...sample.evidence, target_node_ref: activity.target_node_ref, record_ref: targetRef,
          independence: review.independence,
        }],
      };
    }
  }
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
  const teach = jsonTeachingProvider<TeacherInput>(endpoint, env.TEACHER_PROVIDER_AUTH_VALUE, "Teacher");
  return (request) => request.intent === "ask" || (request.intent === "check" && (request.review || request.related_review))
    ? teach(request) : mockTeacher(request);
}

const text = z.string().max(40_000).regex(/\S/);
const ref = z.strictObject({
  kind: z.enum(["node", "record", "route", "source", "exam_item", "board"]),
  id: z.string().min(1).max(200),
  revision: z.number().int().min(1),
  locator: z.record(z.string(), z.unknown()).optional(),
});
const feedbackItems = z.array(z.object({
  target_record_ref: ref,
  target_card_id: z.string().min(1).max(200).optional(),
  category: z.enum(["supplement", "misunderstanding", "error", "insufficient_basis"]),
  severity: z.enum(["low", "medium", "high"]),
  anchor_quote: text.optional(),
  hint_md: text,
  explanation_md: text.optional(),
  refs: z.array(ref).max(30),
})).max(30);
const delegationItems = z.array(z.object({
  action: z.string().min(1).max(100),
  target_refs: z.array(ref).max(20).optional(),
  instruction_md: text,
})).max(10).optional();
const clarificationItems = z.array(z.object({ id: z.string().min(1).max(200), label_md: text }))
  .min(2).max(3).optional();
const evidenceItems = z.array(z.object({
  target_node_ref: ref,
  objective_id: z.string().min(1).max(200),
  record_ref: ref,
  independence: z.enum(independenceLevels),
  demonstrated: text,
  assessment_md: text,
})).max(30);

export function parseTeacherAnswer(input: TeacherInput, raw: unknown): TeacherAnswer {
  if (!isObject(raw) || !hasText(raw.reply_md) || raw.reply_md.length > 40_000 ||
    !Array.isArray(raw.used_refs) || raw.used_refs.length > 60) {
    throw new ApiError(502, "WORKFLOW_INVALID", "Teacher 答复结构不合法");
  }
  const allowed = new Set(answerRefs(input).map(referenceKey));
  if (!raw.used_refs.every((ref) => allowed.has(referenceKey(ref)))) {
    throw new ApiError(502, "WORKFLOW_INVALID", "Teacher 使用了本次任务范围之外的引用");
  }
  const feedback = feedbackItems.safeParse(raw.feedback ?? []);
  const evidence = evidenceItems.safeParse(raw.evidence ?? []);
  const resolutions = z.array(ref).max(30).safeParse(raw.resolved_feedback_refs ?? []);
  const clarifications = clarificationItems.safeParse(raw.clarification_options);
  const delegations = delegationItems.safeParse(raw.keeper_delegations);
  if (!feedback.success || !evidence.success || !resolutions.success || !clarifications.success || !delegations.success) {
    throw new ApiError(502, "WORKFLOW_INVALID", "Teacher 核查或掌握证据的字段不合法");
  }
  const correction = z.object({ suggestion_id: z.string().min(1), correction_md: text }).optional()
    .safeParse(raw.related_retraction);
  if (!correction.success || (correction.data &&
    (input.intent !== "check" || correction.data.suggestion_id !== input.related_review?.id))) {
    throw new ApiError(502, "WORKFLOW_INVALID", "撤回没有对应本次复核的关联提示");
  }
  const review = input.review;
  if ((!review || input.intent !== "check") && (feedback.data.length || evidence.data.length || resolutions.data.length)) {
    throw new ApiError(502, "WORKFLOW_INVALID", "本次任务没有指定可核查的表达");
  }
  if (review) {
    const targetKey = referenceKey(versionRef("record", review.target));
    for (const item of feedback.data) {
      if (referenceKey(item.target_record_ref) !== targetKey ||
        (item.anchor_quote && !review.target.body_md.includes(item.anchor_quote)) ||
        item.refs.some((ref) => !allowed.has(referenceKey(ref)))) {
        throw new ApiError(502, "WORKFLOW_INVALID", "反馈引用不属于本次核查的表达版本或出处");
      }
    }
    const prior = new Set(review.prior_feedback.map(({ feedback_ref }) => referenceKey(feedback_ref)));
    if (resolutions.data.some((ref) => !prior.has(referenceKey(ref)))) {
      throw new ApiError(502, "WORKFLOW_INVALID", "修正指向未交给 Teacher 核查的反馈");
    }
    for (const item of evidence.data) {
      const validTarget = review.assessment_targets.some(({ target_node_ref, objective_ids }) =>
        referenceKey(target_node_ref) === referenceKey(item.target_node_ref) && objective_ids.includes(item.objective_id));
      if (!validTarget || referenceKey(item.record_ref) !== targetKey ||
        independenceLevels.indexOf(item.independence) < independenceLevels.indexOf(review.independence)) {
        throw new ApiError(502, "WORKFLOW_INVALID", "掌握证据未对应本次独立表现和有效学习目标");
      }
    }
  }
  const refs = raw.used_refs as Ref[];
  return {
    reply_md: raw.reply_md, used_refs: [...new Map(refs.map((ref) => [referenceKey(ref), ref])).values()],
    feedback: feedback.data as FeedbackDraft[], evidence: evidence.data as EvidenceDraft[],
    resolved_feedback_refs: resolutions.data as Ref[],
    clarification_options: clarifications.data ?? [],
    related_retraction: correction.data,
    ...(delegations.data?.length ? { keeper_delegations: delegations.data as KeeperDelegation[] } : {}),
  };
}
