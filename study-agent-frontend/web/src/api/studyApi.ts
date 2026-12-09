import type {
  BranchConflict,
  CreateBranchInput,
  ExamAttempt,
  ExamPreview,
  Focus,
  GraphMasterySummary,
  ImpactTrace,
  IntakeResponse,
  Job,
  KeeperActivityItem,
  MergeSubmitInput,
  Milestone,
  NodeBoard,
  NormalizationIssue,
  PlanSubmitInput,
  Preferences,
  RecurringMisconception,
  Ref,
  ReferenceContent,
  RelatedHint,
  SaveRecordInput,
  Source,
  SourceUploadInput,
  StudyGraph,
  StudyNode,
  StudyRecord,
  TeacherMessageInput,
  Workspace,
} from '@/types';

export class StudyApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'StudyApiError';
  }
}

export interface StudyApi {
  getWorkspace(graphId: string, nodeId?: string): Promise<Workspace>;
  updatePreferences(patch: Partial<Preferences>): Promise<Preferences>;
  listGraphs(): Promise<StudyGraph[]>;
  createGraph(input: { mode: 'textbook' | 'goal'; title: string; goal: string; origin_ref?: Ref }): Promise<StudyGraph>;

  startFocus(nodeId: string, expectedFocusRevision: number, checkpoint?: Focus['checkpoint']): Promise<{ focus: Focus; node: StudyNode }>;
  saveCheckpoint(checkpoint: Focus['checkpoint'], expectedFocusRevision: number): Promise<Focus>;
  createBranch(input: CreateBranchInput): Promise<{ branch: StudyNode; focus: Focus }>;
  returnBranch(branchId: string, expectedFocusRevision: number, toMainline?: boolean): Promise<{ focus: Focus; return_event_id: string; job_id: string }>;
  setNodeCompletion(nodeId: string, completed: boolean): Promise<{ node_id: string; completed: boolean }>;

  getBoard(nodeId: string): Promise<NodeBoard>;
  saveBoard(
    nodeId: string,
    patch: {
      cards?: NodeBoard['cards'];
      connectors?: NodeBoard['connectors'];
      strokes?: NodeBoard['strokes'];
      floating_scratchpad?: NodeBoard['floating_scratchpad'];
      expected_cards_revision?: number;
      expected_strokes_revision?: number;
    },
  ): Promise<{ board: NodeBoard; scan_job_id?: string }>;
  distillBoard(nodeId: string, force?: boolean): Promise<{ job_id?: string; skipped?: boolean }>;

  saveRecord(nodeId: string, input: SaveRecordInput): Promise<{ record_ref: Ref; job_id?: string }>;
  askTeacher(input: TeacherMessageInput): Promise<{ record_ref: Ref; job_id: string }>;
  listRecords(nodeId: string, includeInternal?: boolean): Promise<StudyRecord[]>;
  generateVisualAid(nodeId: string, promptMd: string, style?: string): Promise<{ record_ref: Ref; job_id: string }>;

  getKeeperActivity(graphId: string): Promise<KeeperActivityItem[]>;
  getRelatedHints(nodeId: string): Promise<RelatedHint[]>;
  decideSuggestion(suggestionId: string, decision: 'adopt' | 'dismiss', baseRevision?: number): Promise<{ status: string; adopted_node_id?: string; job_id?: string }>;
  getMemoryMisconceptions(graphId: string): Promise<RecurringMisconception[]>;
  getMemoryConflicts(graphId: string): Promise<BranchConflict[]>;
  getMemoryImpacts(graphId: string): Promise<ImpactTrace[]>;
  getNormalizationIssues(graphId: string): Promise<NormalizationIssue[]>;

  getMastery(graphId: string, nodeId?: string): Promise<GraphMasterySummary>;
  exportObsidianZip(graphId: string, nodeId?: string): Promise<Blob>;

  uploadSource(graphId: string, input: SourceUploadInput): Promise<{ source_ref: Ref; source: Source; job_id?: string }>;
  requestIntake(graphId: string, input: { source_refs: Ref[]; goal?: string; intent?: 'full' | 'limited'; days_available?: number; assessment_md?: string }): Promise<IntakeResponse>;
  submitPlan(graphId: string, input: PlanSubmitInput): Promise<{ job_id: string }>;
  updateMilestone(milestoneId: string, patch: { base_revision: number; outcome?: string; status?: 'active' | 'achieved' }): Promise<{ milestone: Milestone; job_id?: string }>;
  createMerge(graphId: string, input: MergeSubmitInput): Promise<{ summary_ref: Ref; target_node_id: string }>;

  createExam(graphId: string, input: { node_ids?: string[]; title?: string; objective_ids?: string[] }): Promise<{ job_id: string; exam_node_id?: string }>;
  getExamPreview(nodeId: string): Promise<ExamPreview>;
  startExam(nodeId: string, previewRevision: number, expectedFocusRevision: number): Promise<{ attempt: ExamAttempt; focus: Focus }>;
  getAttempt(attemptId: string): Promise<ExamAttempt>;
  saveExamAnswer(attemptId: string, itemId: string, bodyMd: string, baseRevision: number): Promise<{ answer: ExamAttempt['answers'][string] }>;
  reportExamItem(attemptId: string, itemId: string, concernMd: string): Promise<{ received: boolean }>;
  askExamRules(attemptId: string, questionMd: string): Promise<{ reply_md: string }>;
  submitExam(attemptId: string): Promise<{ attempt: ExamAttempt; focus: Focus }>;
  submitExamReview(attemptId: string, expectedFocusRevision: number, messageMd?: string, refs?: Ref[]): Promise<{ reply_md: string; refs: Ref[]; followup_prompt_md?: string }>;

  getJob(jobId: string): Promise<Job>;
  retryJob(jobId: string, sourceRefs?: Ref[]): Promise<Job>;
  getReference(ref: Ref): Promise<ReferenceContent>;
}
