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
import { StudyApiError } from './studyApi';
import type { StudyApi } from './studyApi';

interface Envelope<T> {
  data: T;
}

export class HttpStudyApi implements StudyApi {
  constructor(private readonly baseUrl: string) {}

  private async request<T>(path: string, init: RequestInit = {}, idempotent = false): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    if (idempotent && !headers.has('Idempotency-Key')) {
      headers.set('Idempotency-Key', crypto.randomUUID());
    }
    const response = await fetch(`${this.baseUrl}${path}`, { ...init, headers });
    const payload = (await response.json().catch(() => null)) as
      | Envelope<T>
      | { error?: { code?: string; message?: string; details?: Record<string, unknown> } }
      | null;
    if (!response.ok) {
      const error = payload && 'error' in payload ? payload.error : undefined;
      throw new StudyApiError(
        error?.code ?? 'HTTP_ERROR',
        error?.message ?? `请求失败（${response.status}）`,
        error?.details,
      );
    }
    if (!payload || !('data' in payload)) {
      throw new StudyApiError('INVALID_RESPONSE', '服务端没有返回约定的 data 字段。');
    }
    return payload.data;
  }

  private async rawWorkspace(graphId: string, nodeId?: string) {
    const query = new URLSearchParams({ graph_id: graphId });
    if (nodeId) query.set('node_id', nodeId);
    return this.request<Omit<Workspace, 'nodes'> & { nodes?: StudyNode[] }>(`/workspace?${query}`);
  }

  async getWorkspace(graphId: string, nodeId?: string): Promise<Workspace> {
    const workspace = await this.rawWorkspace(graphId, nodeId);
    if (workspace.nodes) return { ...workspace, nodes: workspace.nodes };
    const ids = new Set(workspace.routes.flatMap((route) => route.node_ids));
    ids.add(workspace.focus.node_id);
    if (nodeId) ids.add(nodeId);
    const nodes = new Map<string, StudyNode>();
    if (workspace.node) nodes.set(workspace.node.id, workspace.node);
    await Promise.all(
      [...ids]
        .filter((id) => !nodes.has(id))
        .map(async (id) => {
          const result = await this.rawWorkspace(graphId, id);
          nodes.set(id, result.node);
        }),
    );
    return { ...workspace, nodes: [...nodes.values()] };
  }

  updatePreferences(patch: Partial<Preferences>) {
    return this.request<Preferences>('/preferences', { method: 'PATCH', body: JSON.stringify(patch) });
  }

  async listGraphs() {
    const ws = await this.rawWorkspace('g_network');
    return ws.graphs;
  }

  createGraph(input: { mode: 'textbook' | 'goal'; title: string; goal: string; origin_ref?: Ref }) {
    return this.request<StudyGraph>('/graphs', { method: 'POST', body: JSON.stringify(input) }, true);
  }

  startFocus(nodeId: string, expectedFocusRevision: number, checkpoint?: Focus['checkpoint']) {
    return this.request<{ focus: Focus; node: StudyNode }>(
      '/focus/start',
      { method: 'POST', body: JSON.stringify({ node_id: nodeId, expected_focus_revision: expectedFocusRevision, checkpoint }) },
      true,
    );
  }

  saveCheckpoint(checkpoint: Focus['checkpoint'], expectedFocusRevision: number) {
    return this.request<Focus>('/focus/checkpoint', {
      method: 'PATCH',
      body: JSON.stringify({ checkpoint, expected_focus_revision: expectedFocusRevision }),
    });
  }

  createBranch(input: CreateBranchInput) {
    return this.request<{ branch: StudyNode; focus: Focus }>('/branches', { method: 'POST', body: JSON.stringify(input) }, true);
  }

  returnBranch(branchId: string, expectedFocusRevision: number, toMainline?: boolean) {
    return this.request<{ focus: Focus; return_event_id: string; job_id: string }>(
      `/branches/${branchId}/return`,
      { method: 'POST', body: JSON.stringify({ expected_focus_revision: expectedFocusRevision, to_mainline: toMainline }) },
      true,
    );
  }

  setNodeCompletion(nodeId: string, completed: boolean) {
    return this.request<{ node_id: string; completed: boolean }>(
      `/nodes/${nodeId}/completion`,
      { method: 'PUT', body: JSON.stringify({ completed }) },
      true,
    );
  }

  getBoard(nodeId: string) {
    return this.request<NodeBoard>(`/nodes/${nodeId}/board`);
  }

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
  ) {
    return this.request<{ board: NodeBoard; scan_job_id?: string }>(`/nodes/${nodeId}/board`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  }

  distillBoard(nodeId: string, force?: boolean) {
    return this.request<{ job_id?: string; skipped?: boolean }>(
      `/nodes/${nodeId}/board/distill`,
      { method: 'POST', body: JSON.stringify({ force }) },
      true,
    );
  }

  saveRecord(nodeId: string, input: SaveRecordInput) {
    return this.request<{ record_ref: Ref; job_id?: string }>(
      `/nodes/${nodeId}/records`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    );
  }

  askTeacher(input: TeacherMessageInput) {
    return this.request<{ record_ref: Ref; job_id: string }>(
      '/teacher/messages',
      { method: 'POST', body: JSON.stringify(input) },
      true,
    );
  }

  async listRecords(nodeId: string, includeInternal = false) {
    const query = includeInternal ? '?include_internal=true' : '';
    const result = await this.request<StudyRecord[] | { records: StudyRecord[] }>(`/nodes/${nodeId}/records${query}`);
    return Array.isArray(result) ? result : result.records;
  }

  generateVisualAid(nodeId: string, promptMd: string, style?: string) {
    return this.askTeacher({
      message_md: promptMd,
      expected_focus_revision: 0,
      refs: [{ kind: 'node', id: nodeId, revision: 1 }],
      intent: 'visualize',
      visual_style: style,
    });
  }

  async getKeeperActivity(graphId: string) {
    const result = await this.request<KeeperActivityItem[] | { items: KeeperActivityItem[] }>(`/graphs/${graphId}/keeper/activity`);
    return Array.isArray(result) ? result : result.items;
  }

  async getRelatedHints(nodeId: string) {
    const result = await this.request<RelatedHint[] | { hints: RelatedHint[] }>(`/nodes/${nodeId}/related`);
    return Array.isArray(result) ? result : result.hints;
  }

  decideSuggestion(suggestionId: string, decision: 'adopt' | 'dismiss', baseRevision?: number) {
    return this.request<{ status: string; adopted_node_id?: string; job_id?: string }>(
      `/suggestions/${suggestionId}/decisions`,
      { method: 'POST', body: JSON.stringify({ decision, base_revision: baseRevision }) },
      true,
    );
  }

  async getMemoryMisconceptions(graphId: string) {
    const res = await this.request<RecurringMisconception[] | { items: RecurringMisconception[] }>(`/graphs/${graphId}/memory/misconceptions`);
    return Array.isArray(res) ? res : res.items;
  }

  async getMemoryConflicts(graphId: string) {
    const res = await this.request<BranchConflict[] | { items: BranchConflict[] }>(`/graphs/${graphId}/memory/conflicts`);
    return Array.isArray(res) ? res : res.items;
  }

  async getMemoryImpacts(graphId: string) {
    const res = await this.request<ImpactTrace[] | { items: ImpactTrace[] }>(`/graphs/${graphId}/memory/impacts`);
    return Array.isArray(res) ? res : res.items;
  }

  async getNormalizationIssues(graphId: string) {
    const res = await this.request<NormalizationIssue[] | { issues: NormalizationIssue[] }>(`/graphs/${graphId}/normalization/issues`);
    return Array.isArray(res) ? res : res.issues;
  }

  getMastery(graphId: string, nodeId?: string) {
    const query = nodeId ? `?node_id=${encodeURIComponent(nodeId)}` : '';
    return this.request<GraphMasterySummary>(`/graphs/${graphId}/mastery${query}`);
  }

  async exportObsidianZip(graphId: string, nodeId?: string) {
    const query = new URLSearchParams({ graph_id: graphId });
    if (nodeId) query.set('node_id', nodeId);
    const response = await fetch(`${this.baseUrl}/exports/markdown?${query}`);
    if (!response.ok) throw new StudyApiError('EXPORT_FAILED', `导出失败（${response.status}）`);
    return response.blob();
  }

  uploadSource(graphId: string, input: SourceUploadInput) {
    return this.request<{ source_ref: Ref; source: Source; job_id?: string }>(
      `/graphs/${graphId}/sources`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    );
  }

  requestIntake(graphId: string, input: { source_refs: Ref[]; goal?: string; intent?: 'full' | 'limited'; days_available?: number; assessment_md?: string }) {
    return this.request<IntakeResponse>(`/graphs/${graphId}/intake`, { method: 'POST', body: JSON.stringify(input) }, true);
  }

  submitPlan(graphId: string, input: PlanSubmitInput) {
    return this.request<{ job_id: string }>(`/graphs/${graphId}/plans`, { method: 'POST', body: JSON.stringify(input) }, true);
  }

  updateMilestone(milestoneId: string, patch: { base_revision: number; outcome?: string; status?: 'active' | 'achieved' }) {
    return this.request<{ milestone: Milestone; job_id?: string }>(`/milestones/${milestoneId}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  }

  createMerge(graphId: string, input: MergeSubmitInput) {
    return this.request<{ summary_ref: Ref; target_node_id: string }>(
      `/graphs/${graphId}/merges`,
      { method: 'POST', body: JSON.stringify(input) },
      true,
    );
  }

  createExam(graphId: string, input: { node_ids?: string[]; title?: string; objective_ids?: string[] }) {
    return this.request<{ job_id: string; exam_node_id?: string }>(`/graphs/${graphId}/exams`, {
      method: 'POST',
      body: JSON.stringify(input),
    }, true);
  }

  getExamPreview(nodeId: string) {
    return this.request<ExamPreview>(`/exams/${nodeId}/preview`);
  }

  startExam(nodeId: string, previewRevision: number, expectedFocusRevision: number) {
    return this.request<{ attempt: ExamAttempt; focus: Focus }>(
      `/exams/${nodeId}/start`,
      { method: 'POST', body: JSON.stringify({ confirmed: true, preview_revision: previewRevision, expected_focus_revision: expectedFocusRevision }) },
      true,
    );
  }

  getAttempt(attemptId: string) {
    return this.request<ExamAttempt>(`/attempts/${attemptId}`);
  }

  saveExamAnswer(attemptId: string, itemId: string, bodyMd: string, baseRevision: number) {
    return this.request<{ answer: ExamAttempt['answers'][string] }>(`/attempts/${attemptId}/answers/${itemId}`, {
      method: 'PUT',
      body: JSON.stringify({ body_md: bodyMd, base_revision: baseRevision }),
    });
  }

  reportExamItem(attemptId: string, itemId: string, concernMd: string) {
    return this.request<{ received: boolean }>(
      `/attempts/${attemptId}/reports`,
      { method: 'POST', body: JSON.stringify({ item_id: itemId, concern_md: concernMd }) },
      true,
    );
  }

  askExamRules(attemptId: string, questionMd: string) {
    return this.request<{ reply_md: string }>(
      `/attempts/${attemptId}/rules`,
      { method: 'POST', body: JSON.stringify({ question_md: questionMd }) },
      true,
    );
  }

  submitExam(attemptId: string) {
    return this.request<{ attempt: ExamAttempt; focus: Focus }>(
      `/attempts/${attemptId}/submit`,
      { method: 'POST', body: JSON.stringify({ confirmed: true }) },
      true,
    );
  }

  submitExamReview(attemptId: string, expectedFocusRevision: number, messageMd?: string, refs?: Ref[]) {
    return this.request<{ reply_md: string; refs: Ref[]; followup_prompt_md?: string }>(
      `/attempts/${attemptId}/reviews`,
      { method: 'POST', body: JSON.stringify({ expected_focus_revision: expectedFocusRevision, message_md: messageMd, refs }) },
      true,
    );
  }

  getJob(jobId: string) {
    return this.request<Job>(`/jobs/${jobId}`);
  }

  async retryJob(jobId: string, sourceRefs?: Ref[]) {
    const result = await this.request<Job | { job: Job }>(
      `/jobs/${jobId}/retry`,
      { method: 'POST', body: JSON.stringify({ source_refs: sourceRefs }) },
      true,
    );
    return 'job' in result ? result.job : result;
  }

  getReference(ref: Ref) {
    const query = new URLSearchParams({ kind: ref.kind, id: ref.id, revision: String(ref.revision) });
    if (ref.locator?.section) query.set('section', ref.locator.section);
    if (ref.locator?.page) query.set('page', String(ref.locator.page));
    return this.request<ReferenceContent>(`/refs?${query}`);
  }
}
