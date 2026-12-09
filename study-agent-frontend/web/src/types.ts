export type Id = string;

export type RefKind = 'source' | 'node' | 'route' | 'record' | 'exam_item' | 'board';

export interface Ref {
  kind: RefKind;
  id: Id;
  revision: number;
  locator?: {
    section?: string;
    page?: number;
    label?: string;
    quote?: string;
    start?: number;
    end?: number;
    line_start?: number;
    line_end?: number;
    activity_id?: string;
    card_id?: string;
    region?: { x: number; y: number; width: number; height: number };
  };
}

export interface LearningObjective {
  id: Id;
  text: string;
}

export interface KnowledgePoint {
  id: Id;
  title: string;
  source_refs: Ref[];
}

export interface Activity {
  id: Id;
  kind: string;
  objective_ids: Id[];
  prompt_md: string;
  source_refs: Ref[];
  solution_md?: string;
}

export interface VisualAid {
  id: Id;
  format: 'mermaid' | 'svg' | 'html_sandbox';
  title: string;
  content: string;
  caption_md: string;
  fallback_md: string;
  used_refs: Ref[];
}

export interface Reading {
  intro_md: string;
  steps: string[];
  key_points: string[];
  source_refs: Ref[];
  visual_aids?: VisualAid[];
}

export type NodeKind = 'mainline' | 'branch' | 'predicted' | 'exam' | 'summary';

export interface StudyNode {
  id: Id;
  graph_id: Id;
  revision: number;
  kind: NodeKind;
  title: string;
  objectives: LearningObjective[];
  knowledge_points?: KnowledgePoint[];
  reading: Reading | null;
  activities: Activity[];
  source_refs: Ref[];
  origin_node_ref?: Ref;
  origin_refs?: Ref[];
  origin_checkpoint?: Checkpoint;
  parent_branch_id?: Id;
}

export interface StudyGraph {
  id: Id;
  mode: 'textbook' | 'goal';
  title: string;
  goal: string;
  origin_ref?: Ref;
  status: 'preparing' | 'sparse' | 'ready';
}

export interface RouteEdge {
  kind: 'prerequisite' | 'related';
  from_node_id: Id;
  to_node_id: Id;
  target_objective_id?: Id;
  reason_md?: string;
}

export interface StudyRoute {
  id: Id;
  revision: number;
  graph_id: Id;
  kind: 'full' | 'core' | 'limited';
  title: string;
  node_ids: Id[];
  counted_node_ids: Id[];
  edges: RouteEdge[];
}

export interface Checkpoint {
  section_id?: string;
  record_ref?: Ref;
  [key: string]: unknown;
}

export interface Focus {
  graph_id: Id;
  node_id: Id;
  revision: number;
  checkpoint: Checkpoint;
  lock: null | { kind: 'exam'; attempt_id: Id };
}

export type ProactiveLevel = 'quiet' | 'balanced' | 'active';
export type BoardHintMode = 'sticky' | 'sidebar';
export type VisualPreference = 'none' | 'diagrams' | 'interactive';

export interface Preferences {
  proactive_level: ProactiveLevel;
  board_hint_mode: BoardHintMode;
  auto_distill_board: boolean;
  board_idle_distill_seconds: number;
  visual_preference: VisualPreference;
  visual_style?: string;
}

export type RecordKind =
  | 'note'
  | 'question'
  | 'answer'
  | 'explanation'
  | 'exercise'
  | 'feedback'
  | 'branch_summary'
  | 'merge_summary'
  | 'exam_review'
  | 'imported'
  | 'visual_aid';

export type FeedbackCategory = 'supplement' | 'misunderstanding' | 'error' | 'insufficient_basis';
export type FeedbackSeverity = 'low' | 'medium' | 'high';

export interface FeedbackItem {
  id: Id;
  target_record_ref: Ref;
  target_card_id?: Id;
  category: FeedbackCategory;
  severity: FeedbackSeverity;
  anchor_quote?: string;
  hint_md: string;
  explanation_md?: string;
  refs: Ref[];
  resolved: boolean;
  resolved_by_ref?: Ref;
}

export interface ClarificationOption {
  id: Id;
  label: string;
  precise_md: string;
}

export interface KeeperDelegation {
  action: string;
  target_refs?: Ref[];
  instruction_md: string;
}

export interface StudyRecord {
  id: Id;
  graph_id: Id;
  node_id?: Id;
  revision: number;
  kind: RecordKind;
  visibility?: 'public' | 'internal';
  body_md: string;
  refs: Ref[];
  created_at: string;
  feedback_items?: FeedbackItem[];
  clarification_options?: ClarificationOption[];
  visual_aid?: VisualAid;
  keeper_delegations?: KeeperDelegation[];
}

export interface Job {
  id: Id;
  kind: string;
  status: 'queued' | 'running' | 'succeeded' | 'needs_source' | 'failed';
  stage: string;
  result?: {
    record_ref?: Ref;
    used_refs?: Ref[];
    [key: string]: unknown;
  };
  error?: { code: string; message: string; details?: Record<string, unknown> };
  updated_at: string;
  node_id?: Id;
}

export interface RouteProgress {
  route_id: Id;
  completed_count: number;
  counted_count: number;
  mastery_score?: number;
  assessed_count?: number;
  total_objective_count?: number;
}

export type MasteryLevel = 'unassessed' | 'emerging' | 'proficient' | 'mastered';

export interface MasteryEvidence {
  id: Id;
  target_node_ref: Ref;
  objective_id: Id;
  record_ref: Ref;
  independence: 'unaided' | 'with_reference' | 'with_hint';
  demonstrated: 'recall' | 'execute' | 'explain' | 'transfer';
  assessment_md: string;
}

export interface ObjectiveMastery {
  objective_id: Id;
  objective_text: string;
  score: number;
  level: MasteryLevel;
  has_unresolved_gap: boolean;
  evidences: MasteryEvidence[];
}

export interface NodeMastery {
  node_id: Id;
  node_title: string;
  score: number;
  level: MasteryLevel;
  assessed_count: number;
  total_count: number;
  objectives: ObjectiveMastery[];
}

export interface GraphMasterySummary {
  graph_id: Id;
  overall_score: number;
  assessed_count: number;
  total_count: number;
  nodes: NodeMastery[];
}

export type BoardCardKind = 'text' | 'markdown' | 'excerpt' | 'image' | 'scratchpad' | 'visual_aid';

export interface BoardCard {
  id: Id;
  card_no: string;
  kind: BoardCardKind;
  record_ref?: Ref;
  source_ref?: Ref;
  x: number;
  y: number;
  width: number;
  height: number;
  z_index: number;
  content_md?: string;
  asset_ref?: string;
  visual_aid?: VisualAid;
  revision: number;
}

export interface BoardConnector {
  id: Id;
  from_card_id: Id;
  to_card_id: Id;
  label?: string;
}

export interface BoardStroke {
  id: Id;
  color: string;
  width: number;
  points: { x: number; y: number }[];
}

export interface FloatingScratchpad {
  open: boolean;
  content_md: string;
  strokes: BoardStroke[];
}

export interface NodeBoard {
  node_id: Id;
  cards_revision: number;
  strokes_revision: number;
  cards: BoardCard[];
  connectors: BoardConnector[];
  strokes: BoardStroke[];
  floating_scratchpad?: FloatingScratchpad;
  last_distilled_at?: string;
  last_distilled_revisions?: { cards_revision: number; strokes_revision: number };
}

export interface BoardSelection {
  region: { x: number; y: number; width: number; height: number };
  card_ids: Id[];
  include_floating_scratchpad?: boolean;
  screenshot_data_url?: string;
}

export interface Candidate {
  id: Id;
  graph_id: Id;
  parent_candidate_id?: Id;
  anchor_node_id?: Id;
  based_on_refs: Ref[];
  preparation: {
    title: string;
    objectives: LearningObjective[];
    knowledge_points?: KnowledgePoint[];
    reading: Reading;
    activities: Activity[];
  };
  reason_md: string;
  source_refs: Ref[];
  recommended: boolean;
  status: 'proposed' | 'adopted' | 'dismissed';
  adopted_node_id?: Id;
}

export interface Milestone {
  id: Id;
  graph_id: Id;
  revision: number;
  outcome: string;
  status: 'active' | 'achieved';
  evidence_refs: Ref[];
  suggested_achieved?: boolean;
  suggested_reason_md?: string;
}

export interface RelatedHint {
  hint_id: Id;
  relation_kind: 'prerequisite' | 'shared_concept' | 'analogy' | 'related';
  target_node_ref: Ref;
  knowledge_point_id?: Id;
  reason_md: string;
  source_refs: Ref[];
  status: 'suggested' | 'retracted' | 'dismissed';
  correction_md?: string;
  opened?: boolean;
}

export interface KeeperActivityItem {
  id: Id;
  kind: 'distill_board' | 'normalize_records' | 'find_related' | 'misconception' | 'conflict' | 'impact' | 'delegation';
  status: 'running' | 'completed';
  summary_text: string;
  created_at: string;
  refs?: Ref[];
  read?: boolean;
}

export interface RecurringMisconception {
  id: Id;
  concept_md: string;
  status: 'active' | 'dismissed';
  occurrences: {
    record_ref: Ref;
    node_ref: Ref;
    feedback_ref?: Ref;
    category: FeedbackCategory;
    severity: FeedbackSeverity;
    anchor_quote: string;
    resolved: boolean;
  }[];
}

export interface BranchConflict {
  id: Id;
  concept_md: string;
  status: 'active' | 'dismissed';
  statements: {
    record_ref: Ref;
    node_ref: Ref;
    branch_origin_ref?: Ref;
    excerpt_md: string;
    applicable_condition_md?: string;
  }[];
}

export interface ImpactTrace {
  id: Id;
  misconception_ref: Ref;
  status: 'active' | 'dismissed';
  affected: {
    node_ref: Ref;
    knowledge_point_id?: Id;
    relation_kind: string;
    reason_md: string;
    record_refs: Ref[];
  }[];
}

export interface NormalizationIssue {
  id: Id;
  source_ref: Ref;
  kind: 'formula_distortion' | 'duplicate_merged' | 'needs_supplement';
  message_md: string;
  merged_into_ref?: Ref;
  status: 'open' | 'resolved';
}

export interface IntakeOption {
  id: Id;
  title_md: string;
  reason_md: string;
  focus_md: string;
  defer_md: string;
}

export interface IntakeQuestion {
  id: Id;
  question_md: string;
  reason_md: string;
  options: IntakeOption[];
}

export interface IntakeResponse {
  summary_md: string;
  questions: IntakeQuestion[];
}

export interface StudyChecklistItem {
  id: Id;
  title: string;
  reason_md: string;
  source_refs: Ref[];
}

export interface RouteProposal {
  suggestion_id: Id;
  graph_id: Id;
  base_route_ref?: Ref;
  preview: {
    reused: string[];
    extended: string[];
    added: string[];
    scope_note_md: string;
  };
}

export interface ExamPreview {
  node_id: Id;
  title: string;
  duration_seconds: number;
  allowed_materials: Ref[];
  objectives: LearningObjective[];
  rules_md: string;
  preview_revision: number;
  active_attempt_id?: Id;
}

export interface ExamItem {
  id: Id;
  revision: number;
  prompt_md: string;
  objective_ids: Id[];
  erratum?: {
    revision: number;
    updated_at: string;
    message_md: string;
    voided?: boolean;
    void_reason_md?: string;
  };
  solution_md?: string;
  explanation_md?: string;
}

export interface ExamAnswer {
  item_id: Id;
  body_md: string;
  revision: number;
  saved_at: string;
}

export interface ExamAttempt {
  id: Id;
  node_id: Id;
  status: 'active' | 'submitted' | 'expired';
  question_set_revision: number;
  started_at: string;
  deadline_at: string;
  server_time: string;
  items: ExamItem[];
  answers: Record<Id, ExamAnswer>;
  allowed_materials: Ref[];
  rules_md: string;
  rules_qa?: { id: Id; question_md: string; reply_md: string; created_at: string }[];
}

export interface Workspace {
  focus: Focus;
  preferences: Preferences;
  graphs: StudyGraph[];
  graph: StudyGraph;
  node: StudyNode;
  nodes: StudyNode[];
  routes: StudyRoute[];
  jobs: Job[];
  candidates: Candidate[];
  milestones: Milestone[];
  completions: { node_id: Id; marked_at: string }[];
  route_progress: RouteProgress[];
  mastery_summary?: GraphMasterySummary;
  active_hints?: {
    id: Id;
    kind: string;
    target_card_id?: Id;
    target_record_ref?: Ref;
    title: string;
    body_md: string;
    action_label?: string;
  }[];
  study_checklist?: { items: StudyChecklistItem[]; note_md: string } | null;
  route_proposal?: RouteProposal | null;
}

export interface SourceSection {
  title: string;
  excerpt_md: string;
}

export interface Source {
  id: Id;
  revision: number;
  media_type: string;
  title: string;
  url?: string;
  accessed_at?: string;
  purpose?: 'textbook' | 'assessment' | 'supplement' | 'records';
  sections: SourceSection[];
}

export interface ReferenceContent {
  ref: Ref;
  title: string;
  body_md: string;
  url?: string;
  node_id?: Id;
  status?: 'available' | 'revised' | 'unavailable';
}

export interface SaveRecordInput {
  kind: RecordKind;
  body_md: string;
  refs: Ref[];
  action: 'save_draft' | 'save' | 'finish_expression';
  expected_focus_revision: number;
  target_card_id?: Id;
}

export interface CreateBranchInput {
  expected_focus_revision: number;
  title: string;
  question_md: string;
  origin_refs: Ref[];
  checkpoint: Checkpoint;
  parent_branch_id?: Id;
}

export interface TeacherMessageInput {
  message_md: string;
  expected_focus_revision: number;
  refs: Ref[];
  intent?: 'ask' | 'check' | 'practice' | 'suggest_next' | 'visualize';
  visual_style?: string;
  board_selection?: BoardSelection;
  clarification_choice_id?: Id;
}

export interface SourceUploadInput {
  kind: 'file' | 'url' | 'raw_text' | 'chat_log';
  purpose: 'textbook' | 'assessment' | 'supplement' | 'records';
  title: string;
  url?: string;
  body_md?: string;
}

export interface PlanSubmitInput {
  intent: 'full' | 'limited' | 'goal' | 'add_textbook' | 'revise';
  source_refs: Ref[];
  scope?: string;
  days_available?: number;
  assessment_md?: string;
  base_route_ref?: Ref;
  intake_answers?: Record<string, string>;
  visual_preference?: VisualPreference;
  visual_style?: string;
}

export interface MergeSubmitInput {
  record_refs: Ref[];
  target_node_id?: Id;
  new_title?: string;
}
