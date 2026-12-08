import { readFile } from "node:fs/promises";
import type { EvidenceDraft, FeedbackDraft, Focus, Ref, RelatedDraft, RelatedSuggestion, ResumeRequest, Source, StudyGraph, StudyNode, StudyRecord, StudyRoute } from "./model.ts";
import type { TextbookPlan } from "./plan-validation.ts";
import type { GoalPlan } from "./goal-provider.ts";
import type { ExamItem, ExamPreview } from "./exams.ts";

interface Sample {
  sources: Source[];
  exam_flow: {
    preview: { response: { data: ExamPreview & { preview_revision: number } } };
    start: { response: { data: {
      attempt: { node_id: string; question_set_revision: number };
      items: Omit<ExamItem, "solution_md">[];
    } } };
  };
  feedback_case: {
    submitted: StudyRecord;
    revised_after_hint: StudyRecord;
    independent_attempt: StudyRecord;
    evidence: EvidenceDraft;
    teacher_output: { reply_md: string; feedback: FeedbackDraft[] };
  };
  keeper_case: {
    prior_graph: StudyGraph; prior_node: StudyNode; prior_record: StudyRecord;
    related: RelatedDraft; incorrect_variant: RelatedSuggestion;
  };
  textbook_flow: {
    graph: StudyGraph;
    nodes: StudyNode[];
    routes: StudyRoute[];
    initial_focus: Focus;
    records: StudyRecord[];
    api: { method: string; path: string; expected_status: number; body?: object; headers?: Record<string, string> }[];
  };
  goal_flow: {
    graph: StudyGraph;
    adopted_nodes: StudyNode[];
    sample_records: StudyRecord[];
    completion_after_learning: { node_id: string; marked_at: string };
    milestone: GoalPlan["milestone"];
    candidates: GoalPlan["candidates"];
    add_textbook: { expected: { result: TextbookPlan } };
  };
  workflows: {
    resume_branch: ResumeFixture & { alternate: ResumeFixture };
    textbook_plan: {
      request: { input: { sections: { section_id: string; title: string }[] } };
      expected: { result: TextbookPlan };
    };
  };
}

interface ResumeFixture {
  request: ResumeRequest;
  expected: { result: {
    reply_md: string;
    next_step_md: string;
    branch_summary?: {
      resolved_points: string[];
      open_questions: string[];
      verified_refs: Ref[];
    };
  } };
}

export const fixture = JSON.parse(await readFile(new URL(
  "../../study-agent-backend/docs/development/examples.json", import.meta.url,
), "utf8")) as Sample;

export const miniTextbook = await readFile(new URL(
  "../../study-agent-backend/docs/development/fixtures/network-mini-textbook.md", import.meta.url,
), "utf8");
