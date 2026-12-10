export type RefKind = "node" | "record" | "route" | "source" | "exam_item" | "board";
export type StoredKind = Exclude<RefKind, "exam_item" | "board">;

export interface Locator {
  section?: string;
  page?: number;
  label?: string;
  line_start?: number;
  line_end?: number;
  quote?: string;
  start?: number;
  end?: number;
  activity_id?: string;
  card_id?: string;
  region?: { x: number; y: number; width: number; height: number };
}

export interface Ref {
  kind: RefKind;
  id: string;
  revision: number;
  locator?: Locator;
}

export interface Checkpoint {
  section_id?: string;
  record_ref?: Ref;
  [key: string]: unknown;
}

export interface Focus {
  graph_id: string;
  node_id: string;
  revision: number;
  checkpoint: Checkpoint;
  lock: { kind: "exam"; attempt_id: string } | null;
}

export interface Versioned {
  id: string;
  revision: number;
}

export interface StudyNode extends Versioned {
  graph_id: string;
  kind: string;
  title: string;
  objectives: { id: string; text: string }[];
  knowledge_points?: KnowledgePoint[];
  reading: unknown;
  activities: { id: string; objective_ids?: string[]; prompt_md?: string; source_refs?: Ref[] }[];
  source_refs: Ref[];
  origin_node_ref?: Ref;
  origin_refs?: Ref[];
  origin_checkpoint?: Checkpoint;
  origin_question_ref?: Ref;
  parent_branch_id?: string;
  branch_depth?: number;
  mainline_node_ref?: Ref;
  mainline_question_ref?: Ref;
}

export interface KnowledgePoint {
  id: string;
  title: string;
  source_refs: Ref[];
  aliases?: string[];
}

export interface StudyRoute extends Versioned {
  graph_id: string;
  kind: string;
  title: string;
  node_ids: string[];
  counted_node_ids: string[];
  edges: RouteEdge[];
}

export interface RouteEdge {
  kind: "prerequisite" | "related";
  from_node_id: string;
  to_node_id: string;
  target_objective_id?: string;
  reason_md?: string;
}

export interface StudyRecord extends Versioned {
  graph_id: string;
  node_id: string | null;
  kind: string;
  visibility?: "public" | "internal";
  body_md: string;
  refs: Ref[];
  created_at: string;
  state?: "draft";
  independence?: Independence;
  knowledge_point_ids?: string[];
  visual?: {
    format: "mermaid" | "svg" | "html_sandbox";
    title: string;
    content: string;
    caption_md: string;
    fallback_md: string;
  };
}

export type Independence = "unaided" | "with_reference" | "with_hint";

export interface FeedbackDraft {
  target_record_ref: Ref;
  target_card_id?: string;
  category: "supplement" | "misunderstanding" | "error" | "insufficient_basis";
  severity: "low" | "medium" | "high";
  anchor_quote?: string;
  hint_md: string;
  explanation_md?: string;
  refs: Ref[];
}

export interface EvidenceDraft {
  target_node_ref: Ref;
  objective_id: string;
  record_ref: Ref;
  independence: Independence;
  demonstrated: string;
  assessment_md: string;
}

export interface ReviewSnapshot {
  target: StudyRecord;
  node: StudyNode;
  prior_feedback: (FeedbackDraft & { feedback_ref: Ref })[];
  assessment_targets: { target_node_ref: Ref; objective_ids: string[] }[];
  independence: Independence;
}

export interface Source extends Versioned {
  sections?: { title: string; excerpt_md: string }[];
  content_md?: string;
  example_file?: string;
  url?: string;
  title?: string;
  media_type?: string;
  source_kind?: "file" | "url" | "raw_text" | "chat_log";
  accessed_at?: string;
}

export interface StudyGraph {
  id: string;
  mode: "textbook" | "goal";
  title: string;
  goal: string;
  status: "preparing" | "sparse" | "ready";
  origin_ref?: Ref;
}

export interface MaterialSection {
  section_id: string;
  title: string;
  text_md: string;
  page?: number;
  label?: string;
  line_start?: number;
  line_end?: number;
  issue?: string;
}

export interface TextbookRequest {
  schema_version: "1.0";
  workflow: "textbook_plan";
  request_id: string;
  input: {
    goal: string;
    intent: "full" | "add_textbook" | "revise";
    scope: { kind: "all" | "selected"; section_ids: string[] };
    sections: { section_id: string; title: string; source_ref: Ref; text_md: string }[];
    assessment_refs: Ref[];
    assessment_md?: string;
    existing_nodes: ExistingPlanNode[];
    base_route_ref?: Ref;
    source_catalog: Source[];
    intake_answers?: { question_id?: string; option_id?: string; answer_md?: string }[];
    visual_preference?: LearnerPreferences["visual_preference"];
    visual_style?: string;
  };
}

export interface TextbookJobInput {
  request_id: string;
  goal: string;
  intent: TextbookRequest["input"]["intent"] | "limited";
  source_refs: Ref[];
  scope?: { kind: "all" | "selected"; section_ids?: string[] };
  assessment_md?: string;
  days_available?: number;
  base_route_ref?: Ref;
  intake_answers?: { question_id?: string; option_id?: string; answer_md?: string }[];
  visual_preference?: LearnerPreferences["visual_preference"];
  visual_style?: string;
  basis?: { routes: StudyRoute[]; nodes: StudyNode[] };
  prepared?: TextbookRequest;
  preparation_issues?: TextbookIssue[];
}

export interface ExistingPlanNode {
  node_ref: Ref;
  objectives: StudyNode["objectives"];
  source_refs: Ref[];
}

export interface TextbookIssue {
  code: string;
  source_ref?: Ref;
  section_id?: string;
  message: string;
}

export interface ResumeRequest {
  schema_version: "1.0";
  workflow: "resume_branch";
  request_id: string;
  input: {
    focus: Focus;
    focus_node: StudyNode;
    origin_question: StudyRecord;
    branch_records: StudyRecord[];
    allowed_refs: Ref[];
  };
}

export interface ResumeResult {
  reply_md: string;
  used_refs: Ref[];
  next_step_md: string;
  branch_summary: {
    resolved_points: string[];
    open_questions: string[];
    verified_refs: Ref[];
  };
}

export interface WorkflowIssue {
  code: string;
  message: string;
}

export type ResumeResponse =
  | { outcome: "ok"; result: ResumeResult }
  | { outcome: "needs_source" | "failed"; issues: WorkflowIssue[] };

export type JobKind =
  | "teacher_message"
  | "resume_branch"
  | "textbook_plan"
  | "goal_prepare"
  | "manual_merge"
  | "keeper_related"
  | "workspace_scan"
  | "plan_intake"
  | "normalize_records"
  | "milestone_next"
  | "generate_exam"
  | "exam_check"
  | "exam_review"
  | "keeper_memory"
  | "goal_limited"
  | "distill_board"
  | "keeper_delegation";

export interface BoardCard {
  id: string;
  card_no?: string;
  kind: "text" | "markdown" | "excerpt" | "image" | "scratchpad" | "visual_aid";
  record_ref?: Ref;
  source_ref?: Ref;
  x: number;
  y: number;
  width: number;
  height: number;
  z_index: number;
  content_md?: string;
  asset_ref?: Ref;
  revision?: number;
}

export interface BoardConnector {
  id: string;
  from_card_id: string;
  to_card_id: string;
  label?: string;
}

export interface BoardStroke {
  id: string;
  points: { x: number; y: number; pressure?: number }[];
  color?: string;
  width?: number;
  target_card_id?: string;
}

export interface FloatingScratchpad {
  open?: boolean;
  content_md?: string;
  strokes?: BoardStroke[];
}

export interface NodeBoard {
  node_id: string;
  graph_id: string;
  cards_revision: number;
  strokes_revision: number;
  cards: BoardCard[];
  connectors: BoardConnector[];
  strokes: BoardStroke[];
  floating_scratchpad: FloatingScratchpad | null;
  last_distilled_at: string | null;
  last_distilled_revisions: { cards_revision: number; strokes_revision: number } | null;
}

export interface BoardSelection {
  region?: { x: number; y: number; width: number; height: number };
  card_ids?: string[];
  include_scratchpad?: boolean;
  screenshot_data_url?: string;
}

export interface KeeperDelegation {
  action: string;
  target_refs?: Ref[];
  instruction_md: string;
}

export interface TeacherInput {
  focus: Focus;
  focus_node: StudyNode;
  record: StudyRecord;
  intent: string;
  context_records?: StudyRecord[];
  reference_materials?: { ref: Ref; document: Versioned }[];
  review?: ReviewSnapshot;
  related_review?: RelatedSuggestion;
  board_context?: Record<string, unknown>;
}

export interface GoalRequest {
  request_id: string;
  goal: string;
  materials: { source_ref: Ref; title: string; body_md: string }[];
}

export interface GoalJobInput {
  request_id: string;
  goal: string;
  source_refs: Ref[];
  prepared?: GoalRequest;
}

export interface MergeJobInput {
  target_node_id?: string;
  new_title?: string;
  records: { ref: Ref; title: string; body_md: string }[];
}

export interface RelatedDraft {
  target_node_ref: Ref;
  source_ref: Ref;
  relation_kind: "prerequisite" | "shared_concept" | "analogy" | "related";
  reason_md: string;
  knowledge_point_id?: string;
}

export interface RelatedSuggestion extends RelatedDraft {
  id: string;
  status: "suggested" | "retracted" | "dismissed";
  correction_md?: string;
  review_record_ref?: Ref;
}

export interface KeeperInput {
  focus: Focus;
  target_node_ref: Ref;
  target_node: StudyNode;
  question: StudyRecord;
  matches: StudyRecord[];
  teacher_job_id: string;
}

export interface LearnerPreferences {
  proactive_level: "quiet" | "balanced" | "active";
  board_hint_mode: "sticky" | "sidebar";
  auto_distill_board: boolean;
  board_idle_distill_seconds: number;
  visual_preference: "none" | "diagrams" | "interactive";
  visual_style?: string;
}

export interface OperationRequest {
  role: "teacher" | "keeper";
  operation: string;
  request: object;
  allowed_refs: Ref[];
  node_id?: string;
  source_refs?: Ref[];
}

export interface OperationJobInput extends OperationRequest {
  job_id?: string;
  focus?: Focus;
  focus_node?: StudyNode;
  target?: StudyRecord;
  exam_attempt_id?: string;
  exam_item_id?: string;
  exam_item_revision?: number;
  exam_report_id?: string;
}

export type JobInput =
  | ResumeRequest
  | TeacherInput
  | TextbookJobInput
  | GoalJobInput
  | MergeJobInput
  | KeeperInput
  | OperationJobInput;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: object;

  constructor(status: number, code: string, message: string, details: object = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function versionRef(kind: StoredKind, object: Versioned): Ref {
  return { kind, id: object.id, revision: object.revision };
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_, item: unknown) =>
    isObject(item)
      ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
      : item,
  );
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
