import examples from '../../../docs/development/examples.json';
import { buildZipBlob } from '@/utils/zip';
import type {
  BoardCard,
  BranchConflict,
  Candidate,
  CreateBranchInput,
  ExamAttempt,
  ExamItem,
  ExamPreview,
  FeedbackItem,
  Focus,
  GraphMasterySummary,
  ImpactTrace,
  IntakeResponse,
  Job,
  KeeperActivityItem,
  MasteryEvidence,
  MasteryLevel,
  MergeSubmitInput,
  Milestone,
  NodeBoard,
  NodeMastery,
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
  StudyChecklistItem,
  StudyGraph,
  StudyNode,
  StudyRecord,
  StudyRoute,
  TeacherMessageInput,
  VisualAid,
  Workspace,
} from '@/types';
import { StudyApiError } from './studyApi';
import type { StudyApi } from './studyApi';

interface PendingJob extends Job {
  ready_at: number;
  branch_id?: string;
  reply?: {
    node_id: string;
    body_md: string;
    refs: Ref[];
    record_id: string;
    feedback_items?: FeedbackItem[];
    clarification_options?: StudyRecord['clarification_options'];
    visual_aid?: VisualAid;
    keeper_delegations?: StudyRecord['keeper_delegations'];
  };
  exam_payload?: { graph_id: string; node_id: string; title: string };
  plan_payload?: { graph_id: string; intent: PlanSubmitInput['intent']; days_available?: number };
}

interface BranchOrigin {
  node_id: string;
  checkpoint: Focus['checkpoint'];
}

interface MockState {
  focus: Focus;
  preferences: Preferences;
  graphs: StudyGraph[];
  nodes: StudyNode[];
  routes: StudyRoute[];
  sources: Source[];
  records: StudyRecord[];
  jobs: PendingJob[];
  origins: Record<string, BranchOrigin>;
  checkpoints: Record<string, Focus['checkpoint']>;
  completions: { node_id: string; marked_at: string }[];
  boards: Record<string, NodeBoard>;
  candidates: Candidate[];
  milestones: Milestone[];
  evidences: MasteryEvidence[];
  keeper_activity: Record<string, KeeperActivityItem[]>;
  related_hints: Record<string, RelatedHint[]>;
  misconceptions: Record<string, RecurringMisconception[]>;
  conflicts: Record<string, BranchConflict[]>;
  impacts: Record<string, ImpactTrace[]>;
  normalization_issues: Record<string, NormalizationIssue[]>;
  exam_previews: Record<string, ExamPreview>;
  exam_items: Record<string, ExamItem[]>;
  attempts: Record<string, ExamAttempt>;
  study_checklists: Record<string, { items: StudyChecklistItem[]; note_md: string }>;
  sequence: number;
}

const fixture = examples as unknown as {
  sources: Source[];
  textbook_flow: {
    graph: StudyGraph;
    nodes: StudyNode[];
    routes: StudyRoute[];
    initial_focus: Focus;
    branch: StudyNode;
  };
  goal_flow: {
    graph: StudyGraph;
    milestone: { response: { data: Milestone } };
    candidates: Candidate[];
  };
  blackboard_case: {
    get_board: { response: { data: NodeBoard } };
    keeper_activity?: { response: { data: { items: KeeperActivityItem[] } } };
  };
  keeper_case: {
    related: RelatedHint;
    retracted?: RelatedHint;
  };
  exam_flow: {
    preview: { response: { data: ExamPreview } };
    start: { response: { data: { items: ExamItem[] } } };
    exam_check_erratum?: { output: { item_id: string; reason_md: string; corrected_prompt_md: string } };
  };
  workflows: {
    resume_branch: {
      expected: { result: { reply_md: string; next_step_md: string } };
      alternate: { expected: { result: { reply_md: string; next_step_md: string } } };
    };
  };
};

const STORAGE_KEY = 'xuxue.mock.workspace.v2';
const SETTINGS_KEY = 'xuxue.mock.settings.v1';
const clone = <T,>(value: T): T => structuredClone(value);

function defaultBoardForNode(node: StudyNode): NodeBoard {
  if (node.id === 'node_b' && fixture.blackboard_case?.get_board?.response?.data) {
    return clone(fixture.blackboard_case.get_board.response.data);
  }
  const cards: BoardCard[] = [];
  if (node.reading?.intro_md) {
    cards.push({
      id: `card_${node.id}_intro`,
      card_no: '#1',
      kind: 'excerpt',
      source_ref: node.source_refs[0],
      x: 40,
      y: 36,
      width: 340,
      height: 170,
      z_index: 1,
      content_md: node.reading.intro_md,
      revision: 1,
    });
  }
  cards.push({
    id: `card_${node.id}_note`,
    card_no: `#${cards.length + 1}`,
    kind: 'markdown',
    x: 420,
    y: 36,
    width: 360,
    height: 210,
    z_index: 2,
    content_md: node.kind === 'branch' ? '写下这条支线的推导或疑问…' : '用自己的话总结核心概念（支持 `#M` 符号与 `$公式$`）：\n\n',
    revision: 1,
  });
  return {
    node_id: node.id,
    cards_revision: 1,
    strokes_revision: 1,
    cards,
    connectors:
      cards.length >= 2
        ? [{ id: `conn_${node.id}_1`, from_card_id: cards[0].id, to_card_id: cards[1].id, label: '理解与推导' }]
        : [],
    strokes: [],
    floating_scratchpad: { open: false, content_md: '', strokes: [] },
  };
}

function initialState(): MockState {
  const textbookNodes = fixture.textbook_flow.nodes.filter((node) => node.kind !== 'branch').map(clone);
  const goalGraph: StudyGraph = fixture.goal_flow?.graph
    ? clone(fixture.goal_flow.graph)
    : { id: 'g_goal_demo', mode: 'goal', title: '理解 HTTP 缓存与条件请求', goal: '掌握强缓存与协商缓存的判断流程', status: 'sparse' };

  const goalMilestone: Milestone = {
    id: 'ms_goal_1',
    graph_id: goalGraph.id,
    revision: 1,
    outcome: '能独立画出强缓存与协商缓存（ETag / Last-Modified）的判定流程图',
    status: 'active',
    evidence_refs: [],
    suggested_achieved: false,
  };

  const goalCandidates: Candidate[] = [
    {
      id: 'cand_http_1',
      graph_id: goalGraph.id,
      based_on_refs: [],
      preparation: {
        title: 'Cache-Control 与 max-age 强缓存',
        objectives: [{ id: 'obj_http_1', text: '判断浏览器何时直接命中本地缓存而不发请求' }],
        reading: {
          intro_md: '强缓存命中时浏览器直接返回 200 (from disk/memory cache)，不与源站通信。',
          steps: ['查看响应头 Cache-Control: max-age=N', '对比当前时间与响应生成时间'],
          key_points: ['no-cache 并非不缓存，而是每次需先协商验证'],
          source_refs: [{ kind: 'source', id: 'src_rfc9111', revision: 1, locator: { section: '§5.2.2 max-age' } }],
        },
        activities: [{ id: 'act_http_1', kind: 'explain', objective_ids: ['obj_http_1'], prompt_md: '解释 `no-cache` 与 `no-store` 的区别。', source_refs: [] }],
      },
      reason_md: '理解缓存的第一步是区分“根本不发请求”和“发请求确认”。',
      source_refs: [{ kind: 'source', id: 'src_rfc9111', revision: 1, locator: { section: '§5.2.2 max-age' } }],
      recommended: true,
      status: 'proposed',
    },
    {
      id: 'cand_http_2',
      graph_id: goalGraph.id,
      parent_candidate_id: 'cand_http_1',
      based_on_refs: [],
      preparation: {
        title: 'ETag 与 304 协商缓存',
        objectives: [{ id: 'obj_http_2', text: '说明 If-None-Match 命中时服务器为何返回 304' }],
        reading: {
          intro_md: '强缓存过期后，客户端携带 ETag 发起条件请求；资源未变则返回 304 Not Modified。',
          steps: ['记录响应中的 ETag', '下次请求带上 If-None-Match'],
          key_points: ['304 响应不带消息体，节省带宽'],
          source_refs: [{ kind: 'source', id: 'src_rfc9111', revision: 1, locator: { section: '§4.3 Validation' } }],
        },
        activities: [],
      },
      reason_md: '在强缓存的基础上补齐条件请求与 304 机制。',
      source_refs: [{ kind: 'source', id: 'src_rfc9111', revision: 1, locator: { section: '§4.3 Validation' } }],
      recommended: true,
      status: 'proposed',
    },
  ];

  const boards: Record<string, NodeBoard> = {};
  for (const node of textbookNodes) {
    boards[node.id] = defaultBoardForNode(node);
  }

  const relatedHints: Record<string, RelatedHint[]> = {
    node_b: [
      {
        hint_id: 'suggestion_interval',
        relation_kind: 'analogy',
        target_node_ref: { kind: 'node', id: 'node_b', revision: 1 },
        knowledge_point_id: 'kp_ttl_expiry',
        reason_md: '可以把缓存有效期画成半开区间 [t0, t0 + TTL)，便于看出恰好到期时的边界。',
        source_refs: [{ kind: 'source', id: 'src_mini_book', revision: 1, locator: { section: '缓存与 TTL' } }],
        status: 'suggested',
      },
      {
        hint_id: 'suggestion_wrong_interval',
        relation_kind: 'prerequisite',
        target_node_ref: { kind: 'node', id: 'node_b', revision: 1 },
        knowledge_point_id: 'kp_ttl_expiry',
        reason_md: '曾建议先学半开区间前置。',
        source_refs: [{ kind: 'source', id: 'src_mini_book', revision: 1, locator: { section: '缓存与 TTL' } }],
        status: 'retracted',
        opened: true,
        correction_md: '已复核撤回：理解 DNS TTL 并不强制要求先学抽象区间表示，可直接在时间轴上画起点与终点。',
      },
    ],
  };

  const examPreview: ExamPreview = {
    ...(fixture.exam_flow?.preview?.response?.data ?? {
      duration_seconds: 600,
      allowed_materials: [],
      objectives: [{ id: 'obj_ttl_sources', text: '能结合 TTL 剩余时间和答案来源，说明为什么更新后一次查询仍可能得到旧地址。' }],
      rules_md: '闭卷。开始后连续计时，当前焦点锁定在本场；可确认提前交卷。',
      preview_revision: 1,
    }),
    node_id: 'node_e',
    title: '计算机网络阶段综合自测',
  };

  const examItems: ExamItem[] = (fixture.exam_flow?.start?.response?.data?.items ?? []).map((item) => ({
    ...item,
    explanation_md: '解析器在 12:00:00 缓存了记录，TTL 为 120 秒，因此缓存有效期至 12:02:00。12:01:30 仍在有效期内，解析器不会回源查询，仍会返回旧地址。',
  }));

  return {
    focus: clone(fixture.textbook_flow.initial_focus),
    preferences: {
      proactive_level: 'balanced',
      board_hint_mode: 'sticky',
      auto_distill_board: true,
      board_idle_distill_seconds: 300,
      visual_preference: 'diagrams',
    },
    graphs: [clone(fixture.textbook_flow.graph), goalGraph],
    nodes: textbookNodes,
    routes: fixture.textbook_flow.routes.map(clone),
    sources: [
      ...fixture.sources.map(clone),
      {
        id: 'src_rfc9111',
        revision: 1,
        media_type: 'text/markdown',
        title: 'RFC 9111 · HTTP Caching 节选',
        url: 'https://www.rfc-editor.org/rfc/rfc9111.html',
        sections: [
          { title: '§5.2.2 max-age', excerpt_md: 'max-age 指令表明客户端愿意接受响应时长不超过指定秒数的缓存响应。' },
          { title: '§4.3 Validation', excerpt_md: '当缓存条目过期时，缓存可通过发送包含 If-None-Match 的条件请求向源站验证有效性，未修改则返回 304。' },
        ],
      },
    ],
    records: [],
    jobs: [],
    origins: {},
    checkpoints: { node_a: clone(fixture.textbook_flow.initial_focus.checkpoint) },
    completions: [],
    boards,
    candidates: goalCandidates,
    milestones: [goalMilestone],
    evidences: [],
    keeper_activity: {
      [fixture.textbook_flow.graph.id]: [
        {
          id: 'ka_1',
          kind: 'find_related',
          status: 'completed',
          summary_text: '已把《缓存与 TTL》与「半开区间」时间轴类比关联，并复核撤回了一条不必要的前置建议。',
          created_at: new Date().toISOString(),
          refs: [{ kind: 'source', id: 'src_mini_book', revision: 1, locator: { section: '缓存与 TTL' } }],
        },
      ],
      [goalGraph.id]: [
        {
          id: 'ka_goal_1',
          kind: 'normalize_records',
          status: 'completed',
          summary_text: '已整理 RFC 9111 公开资料摘要，并生成 2 个可采纳学习候选。',
          created_at: new Date().toISOString(),
        },
      ],
    },
    related_hints: relatedHints,
    misconceptions: {
      [fixture.textbook_flow.graph.id]: [
        {
          id: 'misc_ttl_origin',
          concept_md: 'TTL 计时起点混淆（误以为从权威服务器更新时刻开始算）',
          status: 'active',
          occurrences: [
            {
              record_ref: { kind: 'record', id: 'rec_sample_1', revision: 1 },
              node_ref: { kind: 'node', id: 'node_b', revision: 1 },
              category: 'error',
              severity: 'high',
              anchor_quote: 'TTL 从权威数据更新的时刻开始算',
              resolved: false,
            },
          ],
        },
      ],
    },
    conflicts: {
      [fixture.textbook_flow.graph.id]: [
        {
          id: 'conf_dns_cache',
          concept_md: 'DNS 缓存过期后是否立即丢弃',
          status: 'active',
          statements: [
            {
              record_ref: { kind: 'record', id: 'rec_sample_2', revision: 1 },
              node_ref: { kind: 'node', id: 'node_b', revision: 1 },
              excerpt_md: '到期时刻为「取得时刻 + TTL」，到期后需重新查询。',
              applicable_condition_md: '标准教材基础模型（忽略 Serve-Stale 扩展）',
            },
            {
              record_ref: { kind: 'record', id: 'rec_sample_3', revision: 1 },
              node_ref: { kind: 'node', id: 'node_c', revision: 1 },
              excerpt_md: '上游不可达时部分解析器可短时返回过期缓存。',
              applicable_condition_md: '启用 RFC 8767 Serve-Stale 容灾策略时',
            },
          ],
        },
      ],
    },
    impacts: {
      [fixture.textbook_flow.graph.id]: [
        {
          id: 'imp_ttl_1',
          misconception_ref: { kind: 'record', id: 'rec_sample_1', revision: 1 },
          status: 'active',
          affected: [
            {
              node_ref: { kind: 'node', id: 'node_c', revision: 1 },
              knowledge_point_id: 'kp_ttl_expiry',
              relation_kind: 'prerequisite',
              reason_md: '若误判缓存起点，后续「一次网页访问中的时序」的请求次数推导也会出错。',
              record_refs: [{ kind: 'node', id: 'node_c', revision: 1 }],
            },
          ],
        },
      ],
    },
    normalization_issues: {
      [fixture.textbook_flow.graph.id]: [
        {
          id: 'norm_1',
          source_ref: { kind: 'source', id: 'src_mini_book', revision: 1, locator: { section: '缓存与 TTL' } },
          kind: 'duplicate_merged',
          message_md: '已将外部资料《DNS 缓存笔记》与教材「缓存与 TTL」合并为同一知识点 `kp_ttl_expiry`。',
          status: 'open',
        },
      ],
    },
    exam_previews: {
      node_e: examPreview,
    },
    exam_items: {
      node_e: examItems,
    },
    attempts: {},
    study_checklists: {},
    sequence: 1,
  };
}

export class MockStudyApi implements StudyApi {
  private readonly latency: number;

  constructor(options: { latency?: number } = {}) {
    this.latency = options.latency ?? 90;
  }

  private read(): MockState {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) return JSON.parse(saved) as MockState;
    } catch {
      // Corrupt fixture fallback
    }
    const fresh = initialState();
    this.write(fresh);
    return fresh;
  }

  private write(state: MockState) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  getSettings(): { failNextResume: boolean } {
    try {
      const saved = localStorage.getItem(SETTINGS_KEY);
      if (saved) return JSON.parse(saved) as { failNextResume: boolean };
    } catch {
      // Ignore
    }
    return { failNextResume: false };
  }

  setResumeFailure(failNextResume: boolean) {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ failNextResume }));
  }

  reset() {
    this.write(initialState());
    this.setResumeFailure(false);
  }

  private async delay() {
    if (this.latency > 0) await new Promise((resolve) => setTimeout(resolve, this.latency));
  }

  private nextId(state: MockState, prefix: string) {
    state.sequence += 1;
    return `${prefix}_${state.sequence}`;
  }

  private assertFocus(state: MockState, expectedFocusRevision: number) {
    if (state.focus.lock?.kind === 'exam') {
      throw new StudyApiError('EXAM_LOCKED', '当前处于计时自测锁定状态，不能切换焦点或执行普通教学写入。', {
        attempt_id: state.focus.lock.attempt_id,
      });
    }
    if (expectedFocusRevision !== state.focus.revision) {
      throw new StudyApiError('FOCUS_CHANGED', `学习焦点已更新为 v${state.focus.revision}，已保留你的未提交输入。`, {
        focus: state.focus,
      });
    }
  }

  private computeMastery(state: MockState, graphId: string): GraphMasterySummary {
    const graphNodes = state.nodes.filter((n) => n.graph_id === graphId && n.objectives.length > 0 && n.kind !== 'exam');
    const unresolvedFeedbacks = state.records.flatMap((r) => r.feedback_items ?? []).filter((f) => !f.resolved && (f.severity === 'medium' || f.severity === 'high') && (f.category === 'error' || f.category === 'misunderstanding'));

    const indWeight = { unaided: 1.0, with_reference: 0.75, with_hint: 0.0 } as const;
    const demWeight = { recall: 0.6, execute: 0.75, explain: 0.9, transfer: 1.0 } as const;

    const nodeMasteries: NodeMastery[] = graphNodes.map((node) => {
      const objMasteries = node.objectives.map((obj) => {
        const evs = state.evidences.filter((e) => e.objective_id === obj.id);
        const validScores = evs.map((e) => indWeight[e.independence] * demWeight[e.demonstrated]).filter((s) => s > 0);
        const hasGap = unresolvedFeedbacks.some((f) => f.target_record_ref.id && state.records.find((r) => r.id === f.target_record_ref.id)?.node_id === node.id);

        let score = 0;
        let level: MasteryLevel = 'unassessed';
        if (validScores.length > 0) {
          const distinctNodes = new Set(evs.filter((e) => indWeight[e.independence] > 0).map((e) => e.target_node_ref.id)).size;
          const raw = Math.min(1.0, Math.max(...validScores) + 0.05 * Math.min(2, Math.max(0, distinctNodes - 1)));
          score = hasGap ? Math.min(raw, 0.4) : raw;
          if (score < 0.6 || hasGap) level = 'emerging';
          else if (score < 0.85) level = 'proficient';
          else level = 'mastered';
        }
        return {
          objective_id: obj.id,
          objective_text: obj.text,
          score,
          level,
          has_unresolved_gap: hasGap,
          evidences: evs,
        };
      });

      const assessedCount = objMasteries.filter((o) => o.level !== 'unassessed').length;
      const nodeScore = objMasteries.length ? objMasteries.reduce((acc, o) => acc + o.score, 0) / objMasteries.length : 0;
      let nodeLevel: MasteryLevel = 'unassessed';
      if (assessedCount > 0) {
        if (nodeScore < 0.6 || objMasteries.some((o) => o.has_unresolved_gap)) nodeLevel = 'emerging';
        else if (nodeScore < 0.85) nodeLevel = 'proficient';
        else nodeLevel = 'mastered';
      }
      return {
        node_id: node.id,
        node_title: node.title,
        score: nodeScore,
        level: nodeLevel,
        assessed_count: assessedCount,
        total_count: objMasteries.length,
        objectives: objMasteries,
      };
    });

    const totalCount = nodeMasteries.reduce((acc, n) => acc + n.total_count, 0);
    const assessedCount = nodeMasteries.reduce((acc, n) => acc + n.assessed_count, 0);
    const overallScore = totalCount > 0 ? nodeMasteries.reduce((acc, n) => acc + n.score * n.total_count, 0) / totalCount : 0;
    return {
      graph_id: graphId,
      overall_score: overallScore,
      assessed_count: assessedCount,
      total_count: totalCount,
      nodes: nodeMasteries,
    };
  }

  private settleJobs(state: MockState) {
    const now = Date.now();
    let changed = false;
    for (const job of state.jobs) {
      if (job.status === 'succeeded' || job.status === 'failed' || job.status === 'needs_source' || now < job.ready_at) continue;
      changed = true;
      if (job.kind === 'resume_branch') {
        if (this.getSettings().failNextResume) {
          this.setResumeFailure(false);
          job.status = 'failed';
          job.stage = 'verify';
          job.error = { code: 'RESUME_TIMEOUT', message: '支线续学超时。你的支线成果与当前焦点都已保存，可以直接重试。' };
          job.updated_at = new Date(now).toISOString();
          continue;
        }
        const branchRecords = state.records.filter((r) => r.node_id === job.branch_id);
        const latestExplanation = [...branchRecords].reverse().find((r) => r.kind === 'explanation' || r.kind === 'note');
        const usesAlternate = Boolean(latestExplanation?.body_md.includes('10:03:00'));
        const expected = usesAlternate ? fixture.workflows.resume_branch.alternate.expected.result : fixture.workflows.resume_branch.expected.result;
        const usedRef: Ref = latestExplanation
          ? { kind: 'record', id: latestExplanation.id, revision: latestExplanation.revision }
          : { kind: 'node', id: job.branch_id ?? 'node_a', revision: 1 };
        const answerId = this.nextId(state, 'rec');
        state.records.push({
          id: answerId,
          graph_id: state.focus.graph_id,
          node_id: job.node_id ?? state.focus.node_id,
          revision: 1,
          kind: 'answer',
          body_md: `${expected.reply_md}\n\n**下一步**：${expected.next_step_md}`,
          refs: [usedRef],
          created_at: new Date(now).toISOString(),
        });
        // Internal branch_summary (hidden by default in user timeline)
        state.records.push({
          id: this.nextId(state, 'rec'),
          graph_id: state.focus.graph_id,
          node_id: job.node_id ?? state.focus.node_id,
          revision: 1,
          kind: 'branch_summary',
          visibility: 'internal',
          body_md: `已解决：${latestExplanation?.body_md ?? '支线探索完成'}`,
          refs: [usedRef],
          created_at: new Date(now).toISOString(),
        });
        job.status = 'succeeded';
        job.stage = 'done';
        job.result = { record_ref: { kind: 'record', id: answerId, revision: 1 }, used_refs: [usedRef] };
        job.updated_at = new Date(now).toISOString();
      } else if (job.kind === 'teacher_message' && job.reply) {
        const answerId = job.reply.record_id;
        state.records.push({
          id: answerId,
          graph_id: state.focus.graph_id,
          node_id: job.reply.node_id,
          revision: 1,
          kind: 'answer',
          body_md: job.reply.body_md,
          refs: job.reply.refs,
          created_at: new Date(now).toISOString(),
          feedback_items: job.reply.feedback_items,
          clarification_options: job.reply.clarification_options,
          visual_aid: job.reply.visual_aid,
          keeper_delegations: job.reply.keeper_delegations,
        });
        job.status = 'succeeded';
        job.stage = 'done';
        job.result = { record_ref: { kind: 'record', id: answerId, revision: 1 }, used_refs: job.reply.refs };
        job.updated_at = new Date(now).toISOString();
      } else if (job.kind === 'distill_board') {
        const targetNodeId = job.node_id ?? state.focus.node_id;
        const board = state.boards[targetNodeId];
        if (board) {
          const textSummary = board.cards
            .map((c) => `${c.card_no} (${c.kind}): ${c.content_md ?? ''}`)
            .filter(Boolean)
            .join('\n\n');
          const recId = this.nextId(state, 'rec');
          state.records.push({
            id: recId,
            graph_id: state.focus.graph_id,
            node_id: targetNodeId,
            revision: 1,
            kind: 'note',
            body_md: `**Keeper 收黑板整理摘要**\n\n${textSummary || '（黑板手写推导已归档）'}`,
            refs: [{ kind: 'board', id: targetNodeId, revision: board.cards_revision }],
            created_at: new Date(now).toISOString(),
          });
          board.last_distilled_at = new Date(now).toISOString();
          board.last_distilled_revisions = { cards_revision: board.cards_revision, strokes_revision: board.strokes_revision };
          const ka = state.keeper_activity[state.focus.graph_id] ?? [];
          ka.unshift({
            id: this.nextId(state, 'ka'),
            kind: 'distill_board',
            status: 'completed',
            summary_text: `已把黑板上的 ${board.cards.length} 张卡片整理成笔记入库（原黑板保留不变）。`,
            created_at: new Date(now).toISOString(),
            refs: [{ kind: 'record', id: recId, revision: 1 }],
          });
          state.keeper_activity[state.focus.graph_id] = ka;
        }
        job.status = 'succeeded';
        job.stage = 'done';
        job.updated_at = new Date(now).toISOString();
      } else if (job.kind === 'generate_exam' && job.exam_payload) {
        const { graph_id, node_id, title } = job.exam_payload;
        const examNode: StudyNode = {
          id: node_id,
          graph_id,
          revision: 1,
          kind: 'exam',
          title,
          objectives: state.nodes.filter((n) => n.graph_id === graph_id).flatMap((n) => n.objectives).slice(0, 2),
          reading: null,
          activities: [],
          source_refs: [],
        };
        if (!state.nodes.some((n) => n.id === node_id)) state.nodes.push(examNode);
        state.exam_previews[node_id] = {
          node_id,
          title,
          duration_seconds: 600,
          allowed_materials: [],
          objectives: examNode.objectives,
          rules_md: '闭卷。开始后连续计时，焦点锁定在本场；可确认提前交卷。',
          preview_revision: 1,
        };
        state.exam_items[node_id] = [
          {
            id: this.nextId(state, 'item'),
            revision: 1,
            prompt_md: `结合「${title}」的核心概念，说明浏览器或解析器如何判断缓存是否过期并决定是否回源。`,
            objective_ids: examNode.objectives.map((o) => o.id),
            explanation_md: '重点在于区分本地有效期（max-age / TTL）与向源站发起条件验证（ETag / 权威数据）的时机。',
          },
        ];
        job.status = 'succeeded';
        job.stage = 'done';
        job.result = { exam_node_id: node_id };
        job.updated_at = new Date(now).toISOString();
      } else if (job.kind === 'plan' && job.plan_payload) {
        const { graph_id, intent, days_available } = job.plan_payload;
        const graph = state.graphs.find((g) => g.id === graph_id);
        if (intent === 'limited' && typeof days_available === 'number' && days_available < 7) {
          state.study_checklists[graph_id] = {
            note_md: `可用天数 ${days_available} 天（不足 7 天），已按优先学习清单与直接资料安排，不生成冗长主线。`,
            items: [
              { id: 'chk_1', title: '优先掌握核心概念与边界条件', reason_md: '短期内得分与理解性价比最高。', source_refs: [] },
              { id: 'chk_2', title: '完成 1 次计时自测与错题复盘', reason_md: '快速暴露模糊直觉并固化证据。', source_refs: [] },
            ],
          };
          if (graph) graph.status = 'sparse';
        } else {
          const existingNodes = state.nodes.filter((n) => n.graph_id === graph_id);
          if (existingNodes.length === 0) {
            const n1: StudyNode = {
              id: this.nextId(state, 'node'),
              graph_id,
              revision: 1,
              kind: 'mainline',
              title: `${graph?.title ?? '新课程'} · 基础概念与核心模型`,
              objectives: [{ id: this.nextId(state, 'obj'), text: '能用自己的话解释核心概念与边界条件。' }],
              reading: {
                intro_md: '这是由教材目录与导入问卷自动编排的首个主线节点，进入即可直接阅读。',
                steps: ['阅读核心定义', '在黑板上画出关键关系并写一段理解'],
                key_points: ['保持出处可回查，遇到分支疑问可随时开支线。'],
                source_refs: state.sources.slice(0, 1).map((s) => ({ kind: 'source', id: s.id, revision: s.revision, locator: { section: s.sections[0]?.title } })),
              },
              activities: [{ id: this.nextId(state, 'act'), kind: 'explain', objective_ids: [], prompt_md: '用两句话概括本节的核心机制。', source_refs: [] }],
              source_refs: [],
            };
            const n2: StudyNode = {
              id: this.nextId(state, 'node'),
              graph_id,
              revision: 1,
              kind: 'mainline',
              title: `${graph?.title ?? '新课程'} · 进阶应用与综合判断`,
              objectives: [{ id: this.nextId(state, 'obj'), text: '能在具体场景中迁移应用并分析反例。' }],
              reading: {
                intro_md: '在掌握基础模型后，结合具体时序或案例完成综合判断。',
                steps: ['对照反例检查边界', '尝试完成过关练习'],
                key_points: ['前置理解清晰后再做综合题。'],
                source_refs: [],
              },
              activities: [],
              source_refs: [],
            };
            state.nodes.push(n1, n2);
            state.boards[n1.id] = defaultBoardForNode(n1);
            state.boards[n2.id] = defaultBoardForNode(n2);
            state.routes.push({
              id: this.nextId(state, 'route'),
              revision: 1,
              graph_id,
              kind: intent === 'limited' ? 'limited' : 'full',
              title: intent === 'limited' ? `${days_available ?? 7} 天限时路线` : '全书完整路线',
              node_ids: [n1.id, n2.id],
              counted_node_ids: [n1.id, n2.id],
              edges: [{ kind: 'prerequisite', from_node_id: n1.id, to_node_id: n2.id, reason_md: '需先理解基础模型再分析应用反例。' }],
            });
          }
          if (graph) graph.status = 'ready';
        }
        job.status = 'succeeded';
        job.stage = 'publish';
        job.updated_at = new Date(now).toISOString();
      } else {
        job.status = 'succeeded';
        job.stage = 'done';
        job.updated_at = new Date(now).toISOString();
      }
    }
    if (changed) this.write(state);
  }

  async getWorkspace(graphId: string, nodeId?: string): Promise<Workspace> {
    await this.delay();
    const state = this.read();
    this.settleJobs(state);
    const graph = state.graphs.find((g) => g.id === graphId) ?? state.graphs[0];
    const graphNodes = state.nodes.filter((n) => n.graph_id === graph.id);
    if (state.focus.graph_id !== graph.id && graphNodes.length > 0 && !state.focus.lock) {
      // Allow viewing a different graph without breaking g_network focus unless user clicks "在此学习"
    }
    const focusNode = state.nodes.find((n) => n.id === state.focus.node_id) ?? graphNodes[0] ?? state.nodes[0];
    const viewedNode = (nodeId ? state.nodes.find((n) => n.id === nodeId) : undefined) ?? (state.focus.graph_id === graph.id ? focusNode : graphNodes[0]) ?? focusNode;
    const routes = state.routes.filter((r) => r.graph_id === graph.id);
    const completedIds = new Set(state.completions.map((item) => item.node_id));
    const mastery = this.computeMastery(state, graph.id);

    const route_progress = routes.map((route) => {
      const routeNodeMasteries = mastery.nodes.filter((m) => route.counted_node_ids.includes(m.node_id));
      const totalObj = routeNodeMasteries.reduce((acc, m) => acc + m.total_count, 0);
      const assessedObj = routeNodeMasteries.reduce((acc, m) => acc + m.assessed_count, 0);
      const masteryScore = totalObj > 0 ? routeNodeMasteries.reduce((acc, m) => acc + m.score * m.total_count, 0) / totalObj : 0;
      return {
        route_id: route.id,
        completed_count: route.counted_node_ids.filter((id) => completedIds.has(id)).length,
        counted_count: route.counted_node_ids.length,
        mastery_score: masteryScore,
        assessed_count: assessedObj,
        total_objective_count: totalObj,
      };
    });

    // Check branch depth / length gentle reminder
    const activeHints: Workspace['active_hints'] = [];
    if (focusNode?.kind === 'branch') {
      let depth = 1;
      let parentId = focusNode.parent_branch_id;
      while (parentId) {
        depth += 1;
        parentId = state.nodes.find((n) => n.id === parentId)?.parent_branch_id;
      }
      if (depth >= 2) {
        activeHints.push({
          id: 'hint_branch_depth',
          kind: 'remind_return',
          title: '支线已嵌套多层',
          body_md: '当前已进入第 ' + depth + ' 层子支线。如果已弄清当前问题，可以先回主线；若想系统学这门主题，也可以另开一棵学习树。',
          action_label: '先回主线',
        });
      }
    }

    return clone({
      focus: state.focus,
      preferences: state.preferences,
      graphs: state.graphs,
      graph,
      node: viewedNode,
      nodes: graphNodes,
      routes,
      jobs: state.jobs,
      candidates: state.candidates.filter((c) => c.graph_id === graph.id),
      milestones: state.milestones.filter((m) => m.graph_id === graph.id),
      completions: state.completions,
      route_progress,
      mastery_summary: mastery,
      active_hints: activeHints,
      study_checklist: state.study_checklists[graph.id] ?? null,
    });
  }

  async updatePreferences(patch: Partial<Preferences>): Promise<Preferences> {
    await this.delay();
    const state = this.read();
    state.preferences = { ...state.preferences, ...patch };
    this.write(state);
    return clone(state.preferences);
  }

  async listGraphs(): Promise<StudyGraph[]> {
    await this.delay();
    return clone(this.read().graphs);
  }

  async createGraph(input: { mode: 'textbook' | 'goal'; title: string; goal: string; origin_ref?: Ref }): Promise<StudyGraph> {
    await this.delay();
    const state = this.read();
    const graph: StudyGraph = {
      id: this.nextId(state, 'g'),
      mode: input.mode,
      title: input.title,
      goal: input.goal,
      origin_ref: input.origin_ref,
      status: input.mode === 'goal' ? 'sparse' : 'preparing',
    };
    state.graphs.push(graph);
    if (input.mode === 'goal') {
      state.milestones.push({
        id: this.nextId(state, 'ms'),
        graph_id: graph.id,
        revision: 1,
        outcome: `围绕「${input.goal}」完成首个可观察练习或推导作品`,
        status: 'active',
        evidence_refs: [],
      });
      state.candidates.push({
        id: this.nextId(state, 'cand'),
        graph_id: graph.id,
        based_on_refs: [],
        preparation: {
          title: `${input.title} · 起步核心概念`,
          objectives: [{ id: this.nextId(state, 'obj'), text: `用自己的话说明「${input.goal}」的关键机制` }],
          reading: {
            intro_md: `已为你准备围绕「${input.goal}」的起步资料与推导框架，采纳后即可进入黑板工作台学习。`,
            steps: ['阅读引入要点', '在黑板上写出你的第一版理解'],
            key_points: ['支持随时开支线追问前置概念'],
            source_refs: [],
          },
          activities: [],
        },
        reason_md: '作为该目标的直接切入点，前置要求最少。',
        source_refs: [],
        recommended: true,
        status: 'proposed',
      });
    }
    this.write(state);
    return clone(graph);
  }

  async startFocus(nodeId: string, expectedFocusRevision: number, checkpoint?: Focus['checkpoint']) {
    await this.delay();
    const state = this.read();
    this.assertFocus(state, expectedFocusRevision);
    const node = state.nodes.find((n) => n.id === nodeId);
    if (!node) throw new StudyApiError('NOT_FOUND', '没有找到目标节点。');
    state.focus = {
      graph_id: node.graph_id,
      node_id: node.id,
      revision: state.focus.revision + 1,
      checkpoint: checkpoint ?? state.checkpoints[node.id] ?? { section_id: 'reading' },
      lock: null,
    };
    state.checkpoints[node.id] = state.focus.checkpoint;
    this.write(state);
    return clone({ focus: state.focus, node });
  }

  async saveCheckpoint(checkpoint: Focus['checkpoint'], expectedFocusRevision: number) {
    await this.delay();
    const state = this.read();
    this.assertFocus(state, expectedFocusRevision);
    state.focus.checkpoint = { ...state.focus.checkpoint, ...checkpoint };
    state.checkpoints[state.focus.node_id] = state.focus.checkpoint;
    this.write(state);
    return clone(state.focus);
  }

  async createBranch(input: CreateBranchInput) {
    await this.delay();
    const state = this.read();
    this.assertFocus(state, input.expected_focus_revision);
    const parentNode = state.nodes.find((n) => n.id === state.focus.node_id);
    const branchId = this.nextId(state, 'branch');
    const branch: StudyNode = {
      id: branchId,
      graph_id: state.focus.graph_id,
      revision: 1,
      kind: 'branch',
      title: input.title,
      objectives: [{ id: this.nextId(state, 'obj'), text: input.question_md }],
      reading: null,
      activities: [],
      source_refs: input.origin_refs,
      origin_node_ref: { kind: 'node', id: state.focus.node_id, revision: parentNode?.revision ?? 1 },
      origin_refs: input.origin_refs,
      origin_checkpoint: input.checkpoint,
      parent_branch_id: parentNode?.kind === 'branch' ? parentNode.id : input.parent_branch_id,
    };
    state.nodes.push(branch);
    state.boards[branch.id] = defaultBoardForNode(branch);
    state.origins[branch.id] = { node_id: state.focus.node_id, checkpoint: input.checkpoint };
    state.focus = {
      graph_id: state.focus.graph_id,
      node_id: branch.id,
      revision: state.focus.revision + 1,
      checkpoint: { section_id: 'branch_origin' },
      lock: null,
    };
    this.write(state);
    return clone({ branch, focus: state.focus });
  }

  async returnBranch(branchId: string, expectedFocusRevision: number, toMainline = false) {
    await this.delay();
    const state = this.read();
    this.assertFocus(state, expectedFocusRevision);
    let targetOrigin = state.origins[branchId];
    if (!targetOrigin) throw new StudyApiError('NOT_FOUND', '没有找到支线来源。');

    if (toMainline) {
      let cursorId = targetOrigin.node_id;
      while (state.origins[cursorId]) {
        targetOrigin = state.origins[cursorId];
        cursorId = targetOrigin.node_id;
      }
    }

    state.focus = {
      graph_id: state.focus.graph_id,
      node_id: targetOrigin.node_id,
      revision: state.focus.revision + 1,
      checkpoint: clone(targetOrigin.checkpoint),
      lock: null,
    };
    const jobId = this.nextId(state, 'job');
    state.jobs.push({
      id: jobId,
      kind: 'resume_branch',
      status: 'running',
      stage: 'assemble',
      node_id: targetOrigin.node_id,
      branch_id: branchId,
      updated_at: new Date().toISOString(),
      ready_at: Date.now() + 950,
    });
    this.write(state);
    return clone({ focus: state.focus, return_event_id: this.nextId(state, 'ret'), job_id: jobId });
  }

  async setNodeCompletion(nodeId: string, completed: boolean) {
    await this.delay();
    const state = this.read();
    state.completions = state.completions.filter((c) => c.node_id !== nodeId);
    if (completed) {
      state.completions.push({ node_id: nodeId, marked_at: new Date().toISOString() });
    }
    this.write(state);
    return { node_id: nodeId, completed };
  }

  async getBoard(nodeId: string): Promise<NodeBoard> {
    await this.delay();
    const state = this.read();
    if (!state.boards[nodeId]) {
      const node = state.nodes.find((n) => n.id === nodeId);
      state.boards[nodeId] = node ? defaultBoardForNode(node) : { node_id: nodeId, cards_revision: 1, strokes_revision: 1, cards: [], connectors: [], strokes: [] };
      this.write(state);
    }
    return clone(state.boards[nodeId]);
  }

  async saveBoard(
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
    await this.delay();
    const state = this.read();
    const current = state.boards[nodeId] ?? { node_id: nodeId, cards_revision: 1, strokes_revision: 1, cards: [], connectors: [], strokes: [] };
    if (patch.expected_cards_revision !== undefined && patch.expected_cards_revision !== current.cards_revision) {
      throw new StudyApiError('REVISION_CONFLICT', '黑板卡片已在其他位置更新，请刷新后重试。');
    }
    const nextCardsRev = patch.cards !== undefined || patch.connectors !== undefined ? current.cards_revision + 1 : current.cards_revision;
    const nextStrokesRev = patch.strokes !== undefined ? current.strokes_revision + 1 : current.strokes_revision;
    const updated: NodeBoard = {
      ...current,
      cards: patch.cards ?? current.cards,
      connectors: patch.connectors ?? current.connectors,
      strokes: patch.strokes ?? current.strokes,
      floating_scratchpad: patch.floating_scratchpad ?? current.floating_scratchpad,
      cards_revision: nextCardsRev,
      strokes_revision: nextStrokesRev,
    };
    state.boards[nodeId] = updated;
    this.write(state);
    return clone({ board: updated });
  }

  async distillBoard(nodeId: string, force = false) {
    await this.delay();
    const state = this.read();
    const board = state.boards[nodeId];
    if (
      !force &&
      board?.last_distilled_revisions &&
      board.last_distilled_revisions.cards_revision === board.cards_revision &&
      board.last_distilled_revisions.strokes_revision === board.strokes_revision
    ) {
      return { skipped: true };
    }
    const jobId = this.nextId(state, 'job');
    state.jobs.push({
      id: jobId,
      kind: 'distill_board',
      status: 'running',
      stage: 'analyze',
      node_id: nodeId,
      updated_at: new Date().toISOString(),
      ready_at: Date.now() + 500,
    });
    this.write(state);
    return { job_id: jobId };
  }

  async saveRecord(nodeId: string, input: SaveRecordInput) {
    await this.delay();
    const state = this.read();
    this.assertFocus(state, input.expected_focus_revision);
    const sameId = [...state.records].reverse().find((r) => r.node_id === nodeId && r.kind === input.kind);
    const id = sameId?.id ?? this.nextId(state, 'rec');
    const revision = sameId ? sameId.revision + 1 : 1;
    const record: StudyRecord = {
      id,
      graph_id: state.focus.graph_id,
      node_id: nodeId,
      revision,
      kind: input.kind,
      body_md: input.body_md,
      refs: input.refs,
      created_at: new Date().toISOString(),
    };

    // If finish_expression, evaluate mock feedback & evidence
    let jobId: string | undefined;
    if (input.action === 'finish_expression') {
      const targetNode = state.nodes.find((n) => n.id === nodeId);
      const feedbackItems: FeedbackItem[] = [];
      const resolvedRefs: Ref[] = [];

      // Resolve previous feedback if user fixed it
      const prevFeedbacks = state.records.filter((r) => r.node_id === nodeId).flatMap((r) => r.feedback_items ?? []);
      if (input.body_md.includes('权威') && !input.body_md.includes('10:00:00')) {
        feedbackItems.push({
          id: this.nextId(state, 'fb'),
          target_record_ref: { kind: 'record', id, revision },
          target_card_id: input.target_card_id,
          category: 'error',
          severity: 'high',
          anchor_quote: input.body_md.slice(0, 32),
          hint_md: '注意 TTL 是从递归解析器「取得旧记录的时刻」开始算，而不是权威数据更新的时刻。',
          explanation_md: '缓存于 10:00:00 建立，TTL 120s，到期时刻是 10:02:00。',
          refs: [{ kind: 'source', id: 'src_mini_book', revision: 1, locator: { section: '缓存与 TTL' } }],
          resolved: false,
        });
      } else if (input.body_md.trim().length < 18) {
        feedbackItems.push({
          id: this.nextId(state, 'fb'),
          target_record_ref: { kind: 'record', id, revision },
          target_card_id: input.target_card_id,
          category: 'insufficient_basis',
          severity: 'low',
          hint_md: '还缺具体条件（例如解析器取得记录的时刻与 TTL 秒数），暂不判定对错，补充后可再核查。',
          refs: [],
          resolved: false,
        });
      } else {
        for (const fb of prevFeedbacks) {
          if (!fb.resolved) {
            fb.resolved = true;
            fb.resolved_by_ref = { kind: 'record', id, revision };
            resolvedRefs.push(fb.target_record_ref);
          }
        }
        if (targetNode && targetNode.objectives.length > 0) {
          state.evidences.push({
            id: this.nextId(state, 'ev'),
            target_node_ref: { kind: 'node', id: nodeId, revision: targetNode.revision },
            objective_id: targetNode.objectives[0].id,
            record_ref: { kind: 'record', id, revision },
            independence: prevFeedbacks.some((f) => f.severity === 'high') ? 'with_hint' : 'unaided',
            demonstrated: 'explain',
            assessment_md: prevFeedbacks.some((f) => f.severity === 'high')
              ? '按提示修订后表达正确（with_hint 权重为 0，独立做新题可计掌握分）。'
              : '独立用自己的话清晰说明了核心机制。',
          });
        }
      }

      if (feedbackItems.length > 0 || resolvedRefs.length > 0) {
        const fbRecId = this.nextId(state, 'rec');
        state.records.push({
          id: fbRecId,
          graph_id: state.focus.graph_id,
          node_id: nodeId,
          revision: 1,
          kind: 'feedback',
          body_md: feedbackItems.length
            ? `Teacher 已核查 v${revision}，标出 ${feedbackItems.length} 条提示。`
            : `已复核 v${revision}，先前标出的问题已独立收起为「已修正」。`,
          refs: [{ kind: 'record', id, revision }],
          created_at: new Date().toISOString(),
          feedback_items: feedbackItems,
        });
      }
    } else if (input.action === 'save' && state.preferences.proactive_level !== 'quiet' && input.body_md.length >= 60) {
      jobId = this.nextId(state, 'job');
      state.jobs.push({
        id: jobId,
        kind: 'workspace_scan',
        status: 'succeeded',
        stage: 'done',
        node_id: nodeId,
        updated_at: new Date().toISOString(),
        ready_at: Date.now(),
      });
    }

    state.records.push(record);
    this.write(state);
    return { record_ref: { kind: 'record' as const, id, revision }, job_id: jobId };
  }

  async askTeacher(input: TeacherMessageInput) {
    await this.delay();
    const state = this.read();
    this.assertFocus(state, input.expected_focus_revision);
    const focusNodeId = state.focus.node_id;
    const focusNode = state.nodes.find((n) => n.id === focusNodeId);
    const questionId = this.nextId(state, 'rec');
    const questionRefs = input.refs.length ? input.refs : focusNode?.source_refs.slice(0, 1) ?? [];

    state.records.push({
      id: questionId,
      graph_id: state.focus.graph_id,
      node_id: focusNodeId,
      revision: 1,
      kind: 'question',
      body_md: input.message_md,
      refs: questionRefs,
      created_at: new Date().toISOString(),
    });

    const answerId = this.nextId(state, 'rec');
    const jobId = this.nextId(state, 'job');
    const bRef = input.refs.find((r) => r.kind === 'source');

    let replyMd = '';
    let clarificationOptions: StudyRecord['clarification_options'];
    let visualAid: VisualAid | undefined;
    let keeperDelegations: StudyRecord['keeper_delegations'];

    if (input.intent === 'visualize') {
      visualAid = {
        id: this.nextId(state, 'vis'),
        format: 'svg',
        title: `${focusNode?.title ?? '概念'} · 时序示意图`,
        content: `<svg viewBox="0 0 520 150" xmlns="http://www.w3.org/2000/svg" style="width:100%;max-width:520px;background:#faf9f5;border-radius:8px;border:1px solid #d9d4c7"><line x1="40" y1="80" x2="480" y2="80" stroke="#1f2937" stroke-width="2"/><circle cx="90" cy="80" r="6" fill="#0f766e"/><text x="90" y="55" text-anchor="middle" font-size="12" fill="#1f2937">10:00:00 取得缓存</text><circle cx="220" cy="80" r="6" fill="#b45309"/><text x="220" y="112" text-anchor="middle" font-size="12" fill="#b45309">10:00:30 权威更新</text><circle cx="410" cy="80" r="6" fill="#be123c"/><text x="410" y="55" text-anchor="middle" font-size="12" fill="#be123c">10:02:00 TTL 到期</text><rect x="90" y="74" width="320" height="12" fill="#0f766e" opacity="0.18"/></svg>`,
        caption_md: '缓存有效期为从解析器取得记录的时刻（10:00:00）起算的 120 秒，期间权威更新不会主动失效本地缓存。',
        fallback_md: '时间轴：10:00:00 取得缓存 -> 10:00:30 权威更新 -> 10:02:00 TTL 到期。',
        used_refs: questionRefs,
      };
      replyMd = `已为你生成「${visualAid.title}」并保存到当前节点记录中，刷新页面会直接复用。`;
    } else if (input.message_md.includes('懂我意思') || (input.message_md.includes('大概') && !input.clarification_choice_id)) {
      replyMd = '我先顺着你的直觉拆出两种更精确的说法，你可以点选最接近你想法的一项，再由我正式核查：';
      clarificationOptions = [
        { id: 'clar_1', label: '缓存有效期从解析器收到记录时开始倒计时', precise_md: '解析器在收到记录的时刻 T0 开始计时，在 T0 + TTL 之前都直接返回旧缓存。' },
        { id: 'clar_2', label: '权威服务器一旦改了数据，解析器会立刻同步失效', precise_md: '权威数据更新后，递归解析器会立即感知并丢弃旧缓存。' },
      ];
    } else if (input.message_md.includes('Keeper') || input.message_md.includes('关联') || input.message_md.includes('合到')) {
      keeperDelegations = [{ action: 'update_keeper', instruction_md: input.message_md }];
      replyMd = '好的，我已经把你的指令转达给 Keeper 处理，你可以在右侧「Keeper 透明玻璃房」查看实时状态。';
      const ka = state.keeper_activity[state.focus.graph_id] ?? [];
      ka.unshift({
        id: this.nextId(state, 'ka'),
        kind: 'delegation',
        status: 'completed',
        summary_text: `已收到 Teacher 转达指令：「${input.message_md.slice(0, 36)}」并完成归档调整。`,
        created_at: new Date().toISOString(),
      });
      state.keeper_activity[state.focus.graph_id] = ka;
    } else if (input.board_selection) {
      const cardLabels = input.board_selection.card_ids
        .map((cid) => state.boards[focusNodeId]?.cards.find((c) => c.id === cid)?.card_no)
        .filter(Boolean)
        .join('、');
      replyMd = `已收到你套索圈选的黑板区域（涉及卡片 ${cardLabels || '手写区域'}${input.board_selection.include_floating_scratchpad ? '，并附带浮动演算纸' : ''}）。请重点检查起点时刻与 TTL 区间边界是否对齐。`;
    } else if (bRef) {
      replyMd = `对照「${bRef.locator?.section ?? '所选出处'}」，问题仍归于当前焦点「${focusNode?.title ?? focusNodeId}」：缓存期内的请求不会主动回源，因此更新后在 TTL 到期前仍可能读到旧地址。`;
    } else {
      replyMd = `已记录在「${focusNode?.title ?? focusNodeId}」。试着用具体时间点写出「取得记录时刻 + TTL」和「权威更新时刻」，我再帮你核查。`;
    }

    state.jobs.push({
      id: jobId,
      kind: 'teacher_message',
      status: 'running',
      stage: 'analyze',
      node_id: focusNodeId,
      updated_at: new Date().toISOString(),
      ready_at: Date.now() + 650,
      reply: {
        node_id: focusNodeId,
        record_id: answerId,
        body_md: replyMd,
        refs: questionRefs,
        clarification_options: clarificationOptions,
        visual_aid: visualAid,
        keeper_delegations: keeperDelegations,
      },
    });
    this.write(state);
    return { record_ref: { kind: 'record' as const, id: questionId, revision: 1 }, job_id: jobId };
  }

  async listRecords(nodeId: string, includeInternal = false): Promise<StudyRecord[]> {
    await this.delay();
    const state = this.read();
    this.settleJobs(state);
    return clone(
      state.records.filter((r) => r.node_id === nodeId && (includeInternal || r.visibility !== 'internal')),
    );
  }

  async generateVisualAid(nodeId: string, promptMd: string, style?: string) {
    const state = this.read();
    return this.askTeacher({
      message_md: promptMd,
      expected_focus_revision: state.focus.revision,
      refs: [{ kind: 'node', id: nodeId, revision: 1 }],
      intent: 'visualize',
      visual_style: style,
    });
  }

  async getKeeperActivity(graphId: string): Promise<KeeperActivityItem[]> {
    await this.delay();
    const state = this.read();
    this.settleJobs(state);
    return clone(state.keeper_activity[graphId] ?? []);
  }

  async getRelatedHints(nodeId: string): Promise<RelatedHint[]> {
    await this.delay();
    const state = this.read();
    return clone(state.related_hints[nodeId] ?? []);
  }

  async decideSuggestion(suggestionId: string, decision: 'adopt' | 'dismiss', baseRevision?: number) {
    await this.delay();
    const state = this.read();

    // Candidate adoption
    const cand = state.candidates.find((c) => c.id === suggestionId);
    if (cand) {
      cand.status = decision === 'adopt' ? 'adopted' : 'dismissed';
      if (decision === 'adopt') {
        const newNodeId = this.nextId(state, 'node');
        const newNode: StudyNode = {
          id: newNodeId,
          graph_id: cand.graph_id,
          revision: 1,
          kind: 'predicted',
          title: cand.preparation.title,
          objectives: cand.preparation.objectives,
          knowledge_points: cand.preparation.knowledge_points,
          reading: cand.preparation.reading,
          activities: cand.preparation.activities,
          source_refs: cand.source_refs,
        };
        cand.adopted_node_id = newNodeId;
        state.nodes.push(newNode);
        state.boards[newNodeId] = defaultBoardForNode(newNode);
        this.write(state);
        return { status: 'adopted', adopted_node_id: newNodeId };
      }
      this.write(state);
      return { status: 'dismissed' };
    }

    // Related hint dismiss
    for (const hints of Object.values(state.related_hints)) {
      const hint = hints.find((h) => h.hint_id === suggestionId);
      if (hint) {
        hint.status = decision === 'dismiss' ? 'dismissed' : 'suggested';
        this.write(state);
        return { status: hint.status };
      }
    }

    // Memory items dismiss
    for (const list of Object.values(state.misconceptions)) {
      const item = list.find((i) => i.id === suggestionId);
      if (item) {
        item.status = 'dismissed';
        this.write(state);
        return { status: 'dismissed' };
      }
    }
    for (const list of Object.values(state.conflicts)) {
      const item = list.find((i) => i.id === suggestionId);
      if (item) {
        item.status = 'dismissed';
        this.write(state);
        return { status: 'dismissed' };
      }
    }
    for (const list of Object.values(state.impacts)) {
      const item = list.find((i) => i.id === suggestionId);
      if (item) {
        item.status = 'dismissed';
        this.write(state);
        return { status: 'dismissed' };
      }
    }

    void baseRevision;
    this.write(state);
    return { status: decision === 'adopt' ? 'adopted' : 'dismissed' };
  }

  async getMemoryMisconceptions(graphId: string) {
    await this.delay();
    return clone(this.read().misconceptions[graphId] ?? []);
  }

  async getMemoryConflicts(graphId: string) {
    await this.delay();
    return clone(this.read().conflicts[graphId] ?? []);
  }

  async getMemoryImpacts(graphId: string) {
    await this.delay();
    return clone(this.read().impacts[graphId] ?? []);
  }

  async getNormalizationIssues(graphId: string) {
    await this.delay();
    return clone(this.read().normalization_issues[graphId] ?? []);
  }

  async getMastery(graphId: string) {
    await this.delay();
    return clone(this.computeMastery(this.read(), graphId));
  }

  async exportObsidianZip(graphId: string, nodeId?: string): Promise<Blob> {
    await this.delay();
    const state = this.read();
    const graph = state.graphs.find((g) => g.id === graphId) ?? state.graphs[0];
    const nodes = state.nodes.filter((n) => n.graph_id === graph.id && (!nodeId || n.id === nodeId) && n.kind !== 'exam');
    const candidates = state.candidates.filter((c) => c.graph_id === graph.id && c.status === 'proposed');

    const entries: { path: string; content: string }[] = [];
    const mocLines = [
      `---`,
      `graph_id: ${graph.id}`,
      `title: "${graph.title}"`,
      `mode: ${graph.mode}`,
      `---`,
      ``,
      `# ${graph.title}`,
      ``,
      `> 目标：${graph.goal}`,
      ``,
      `## 学习节点`,
      ...nodes.map((n) => `- [[${n.title}]] (${n.kind})`),
      ...(candidates.length ? ['', '## 未采纳灰色候选（Obsidian 中呈现为未解析节点）', ...candidates.map((c) => `- [[${c.preparation.title}]] *(未采纳)*`)] : []),
    ];
    entries.push({ path: `${graph.title}/MOC.md`, content: mocLines.join('\n') });

    for (const node of nodes) {
      const nodeRecords = state.records.filter((r) => r.node_id === node.id && r.visibility !== 'internal');
      const lines = [
        `---`,
        `id: ${node.id}`,
        `revision: ${node.revision}`,
        `kind: ${node.kind}`,
        `---`,
        ``,
        `# ${node.title}`,
        ``,
        ...(node.objectives.length ? ['## 学习目标', ...node.objectives.map((o) => `- ${o.text}`), ''] : []),
        ...(node.reading?.intro_md ? ['## 阅读引入', node.reading.intro_md, ''] : []),
        ...(nodeRecords.length
          ? [
              '## 学习记录',
              ...nodeRecords.map((r) => `### ${r.kind} (v${r.revision})\n${r.visual_aid ? r.visual_aid.fallback_md : r.body_md}\n`),
            ]
          : []),
      ];
      entries.push({ path: `${graph.title}/nodes/${node.title}.md`, content: lines.join('\n') });
    }

    return buildZipBlob(entries);
  }

  async uploadSource(graphId: string, input: SourceUploadInput) {
    await this.delay();
    const state = this.read();
    const id = this.nextId(state, 'src');
    const source: Source = {
      id,
      revision: 1,
      media_type: input.kind === 'url' ? 'text/html' : 'text/markdown',
      title: input.title,
      url: input.url,
      purpose: input.purpose,
      sections: [
        {
          title: input.title,
          excerpt_md: input.body_md?.trim() || `已接收资料「${input.title}」(${input.kind})。`,
        },
      ],
    };
    state.sources.push(source);
    if (input.purpose === 'records') {
      const issues = state.normalization_issues[graphId] ?? [];
      issues.unshift({
        id: this.nextId(state, 'norm'),
        source_ref: { kind: 'source', id, revision: 1, locator: { section: input.title } },
        kind: 'duplicate_merged',
        message_md: `已将「${input.title}」整理为统一 Markdown 记录，并与既有知识点对齐。`,
        status: 'open',
      });
      state.normalization_issues[graphId] = issues;
    }
    this.write(state);
    return { source_ref: { kind: 'source' as const, id, revision: 1, locator: { section: input.title } }, source };
  }

  async requestIntake(
    graphId: string,
    input: { source_refs: Ref[]; goal?: string; intent?: 'full' | 'limited'; days_available?: number; assessment_md?: string },
  ): Promise<IntakeResponse> {
    await this.delay();
    void graphId;
    return {
      summary_md: `已扫描 ${input.source_refs.length || 1} 份材料目录。为避免盲目全书铺开，请确认以下 2 个编排取舍（可跳过或改写）：`,
      questions: [
        {
          id: 'q_scope_priority',
          question_md: '优先深入核心机制，还是先做全局概览？',
          reason_md: '决定主线与核心路线的颗粒度。',
          options: [
            {
              id: 'opt_core_first',
              title_md: '优先主线核心概念（推荐）',
              reason_md: '先打通高频前置概念，扩展细节放在支线或后续章节。',
              focus_md: '优先：基础模型与关键机制',
              defer_md: '暂缓：扩展 RFC 容灾细节',
            },
            {
              id: 'opt_full_order',
              title_md: '按教材章节顺序完整编排',
              reason_md: '适合时间充裕的系统学习。',
              focus_md: '全部章节等权纳入',
              defer_md: '无暂缓项',
            },
          ],
        },
      ],
    };
  }

  async submitPlan(graphId: string, input: PlanSubmitInput) {
    await this.delay();
    const state = this.read();
    const jobId = this.nextId(state, 'job');
    state.jobs.push({
      id: jobId,
      kind: 'plan',
      status: 'running',
      stage: 'parse',
      updated_at: new Date().toISOString(),
      ready_at: Date.now() + 700,
      plan_payload: { graph_id: graphId, intent: input.intent, days_available: input.days_available },
    });
    this.write(state);
    return { job_id: jobId };
  }

  async updateMilestone(milestoneId: string, patch: { base_revision: number; outcome?: string; status?: 'active' | 'achieved' }) {
    await this.delay();
    const state = this.read();
    const ms = state.milestones.find((m) => m.id === milestoneId);
    if (!ms) throw new StudyApiError('NOT_FOUND', '没有找到里程碑。');
    if (patch.base_revision !== ms.revision) throw new StudyApiError('REVISION_CONFLICT', '里程碑版本已变更。');
    ms.revision += 1;
    if (patch.outcome !== undefined) ms.outcome = patch.outcome;
    if (patch.status !== undefined) ms.status = patch.status;

    if (patch.status === 'achieved') {
      const nextMs: Milestone = {
        id: this.nextId(state, 'ms'),
        graph_id: ms.graph_id,
        revision: 1,
        outcome: '下一里程碑：能结合真实案例对比两种缓存失效策略的适用条件',
        status: 'active',
        evidence_refs: [],
      };
      state.milestones.push(nextMs);
      state.candidates.push({
        id: this.nextId(state, 'cand'),
        graph_id: ms.graph_id,
        based_on_refs: [{ kind: 'node', id: ms.id, revision: ms.revision }],
        preparation: {
          title: 'Vary 响应头与多版本缓存',
          objectives: [{ id: this.nextId(state, 'obj'), text: '解释 Vary 如何影响缓存键的匹配' }],
          reading: {
            intro_md: '这是完成上一里程碑后由 Teacher 接续备好的下一批候选。',
            steps: ['观察 Accept-Encoding 与 Vary 的配合'],
            key_points: ['Vary: * 等同于禁止复用'],
            source_refs: [],
          },
          activities: [],
        },
        reason_md: '基于你已达成当前里程碑，顺接下一步高频进阶点。',
        source_refs: [],
        recommended: true,
        status: 'proposed',
      });
    }

    this.write(state);
    return { milestone: clone(ms) };
  }

  async createMerge(graphId: string, input: MergeSubmitInput) {
    await this.delay();
    const state = this.read();
    let targetNodeId = input.target_node_id;
    if (!targetNodeId) {
      targetNodeId = this.nextId(state, 'node');
      const summaryNode: StudyNode = {
        id: targetNodeId,
        graph_id: graphId,
        revision: 1,
        kind: 'summary',
        title: input.new_title?.trim() || '阶段整理汇总',
        objectives: [{ id: this.nextId(state, 'obj'), text: '汇总并对照多条学习记录的结论与出处' }],
        reading: null,
        activities: [],
        source_refs: input.record_refs,
      };
      state.nodes.push(summaryNode);
      state.boards[targetNodeId] = defaultBoardForNode(summaryNode);
    }
    const recId = this.nextId(state, 'rec');
    const selectedTexts = input.record_refs
      .map((ref) => state.records.find((r) => r.id === ref.id)?.body_md ?? `引用 ${ref.id} v${ref.revision}`)
      .join('\n\n---\n\n');
    state.records.push({
      id: recId,
      graph_id: graphId,
      node_id: targetNodeId,
      revision: 1,
      kind: 'merge_summary',
      body_md: `**阶段整理汇总**（保留原记录，仅做结构化归并）：\n\n${selectedTexts}`,
      refs: input.record_refs,
      created_at: new Date().toISOString(),
    });
    this.write(state);
    return { summary_ref: { kind: 'record' as const, id: recId, revision: 1 }, target_node_id: targetNodeId };
  }

  async createExam(graphId: string, input: { node_ids?: string[]; title?: string; objective_ids?: string[] }) {
    await this.delay();
    const state = this.read();
    const examNodeId = this.nextId(state, 'exam');
    const jobId = this.nextId(state, 'job');
    state.jobs.push({
      id: jobId,
      kind: 'generate_exam',
      status: 'running',
      stage: 'assemble',
      updated_at: new Date().toISOString(),
      ready_at: Date.now() + 500,
      exam_payload: {
        graph_id: graphId,
        node_id: examNodeId,
        title: input.title?.trim() || '目标综合自测',
      },
    });
    this.write(state);
    return { job_id: jobId, exam_node_id: examNodeId };
  }

  async getExamPreview(nodeId: string): Promise<ExamPreview> {
    await this.delay();
    const state = this.read();
    const preview = state.exam_previews[nodeId];
    if (!preview) throw new StudyApiError('NOT_FOUND', '没有找到该自测节点的预览信息。');
    const activeAttempt = Object.values(state.attempts).find((a) => a.node_id === nodeId && a.status === 'active');
    return clone({ ...preview, active_attempt_id: activeAttempt?.id });
  }

  async startExam(nodeId: string, previewRevision: number, expectedFocusRevision: number) {
    await this.delay();
    const state = this.read();
    this.assertFocus(state, expectedFocusRevision);
    const preview = state.exam_previews[nodeId];
    if (!preview || preview.preview_revision !== previewRevision) {
      throw new StudyApiError('REVISION_CONFLICT', '自测预览版本已变更。');
    }
    const items = state.exam_items[nodeId] ?? [];
    const now = Date.now();
    const attemptId = this.nextId(state, 'attempt');
    const attempt: ExamAttempt = {
      id: attemptId,
      node_id: nodeId,
      status: 'active',
      question_set_revision: 1,
      started_at: new Date(now).toISOString(),
      deadline_at: new Date(now + preview.duration_seconds * 1000).toISOString(),
      server_time: new Date(now).toISOString(),
      items: items.map(({ id, revision, prompt_md, objective_ids, erratum }) => ({ id, revision, prompt_md, objective_ids, erratum })),
      answers: {},
      allowed_materials: preview.allowed_materials,
      rules_md: preview.rules_md,
      rules_qa: [],
    };
    state.attempts[attemptId] = attempt;
    state.focus = {
      graph_id: state.focus.graph_id,
      node_id: nodeId,
      revision: state.focus.revision + 1,
      checkpoint: { section_id: 'exam_active' },
      lock: { kind: 'exam', attempt_id: attemptId },
    };
    this.write(state);
    return clone({ attempt, focus: state.focus });
  }

  async getAttempt(attemptId: string): Promise<ExamAttempt> {
    await this.delay();
    const state = this.read();
    const attempt = state.attempts[attemptId];
    if (!attempt) throw new StudyApiError('NOT_FOUND', '没有找到该考试场次。');
    if (attempt.status === 'active' && Date.now() >= new Date(attempt.deadline_at).getTime()) {
      attempt.status = 'expired';
      if (state.focus.lock?.attempt_id === attemptId) {
        state.focus.lock = null;
        state.focus.revision += 1;
      }
    }
    if (attempt.status !== 'active') {
      const fullItems = state.exam_items[attempt.node_id] ?? [];
      attempt.items = attempt.items.map((item) => {
        const full = fullItems.find((f) => f.id === item.id);
        return { ...item, solution_md: full?.solution_md, explanation_md: full?.explanation_md };
      });
    }
    attempt.server_time = new Date().toISOString();
    this.write(state);
    return clone(attempt);
  }

  async saveExamAnswer(attemptId: string, itemId: string, bodyMd: string, baseRevision: number) {
    await this.delay();
    const state = this.read();
    const attempt = state.attempts[attemptId];
    if (!attempt) throw new StudyApiError('NOT_FOUND', '场次不存在。');
    if (attempt.status !== 'active') throw new StudyApiError('ATTEMPT_CLOSED', '本场自测已结束，不能再修改答案。');
    const current = attempt.answers[itemId];
    if (current && current.revision !== baseRevision) {
      throw new StudyApiError('REVISION_CONFLICT', '该题在其他标签页已有更新的保存版本。');
    }
    const answer = {
      item_id: itemId,
      body_md: bodyMd,
      revision: (current?.revision ?? 0) + 1,
      saved_at: new Date().toISOString(),
    };
    attempt.answers[itemId] = answer;
    this.write(state);
    return { answer: clone(answer) };
  }

  async reportExamItem(attemptId: string, itemId: string, concernMd: string) {
    await this.delay();
    const state = this.read();
    const attempt = state.attempts[attemptId];
    if (!attempt) throw new StudyApiError('NOT_FOUND', '场次不存在。');
    const item = attempt.items.find((i) => i.id === itemId);
    if (item) {
      item.erratum = {
        revision: (item.erratum?.revision ?? 0) + 1,
        updated_at: new Date().toISOString(),
        message_md: `已复核你的报告（「${concernMd.slice(0, 24)}」）：请补充说明“该解析器不启用 Serve-Stale 扩展策略”。你的已作答内容已完整保留。`,
      };
      item.revision += 1;
    }
    this.write(state);
    return { received: true };
  }

  async askExamRules(attemptId: string, questionMd: string) {
    await this.delay();
    const state = this.read();
    const attempt = state.attempts[attemptId];
    if (!attempt) throw new StudyApiError('NOT_FOUND', '场次不存在。');
    const isAskingSolution = questionMd.includes('答案') || questionMd.includes('怎么做') || questionMd.includes('提示');
    const replyMd = isAskingSolution
      ? '考中不能提供解题提示或参考答案。请按题干已知条件独立作答，交卷后可在复盘区查看完整讲解。'
      : `规则说明：${attempt.rules_md}（考中规则问答仅展示说明正文，不开放教材检索与引用）。`;
    attempt.rules_qa = [...(attempt.rules_qa ?? []), { id: this.nextId(state, 'rqa'), question_md: questionMd, reply_md: replyMd, created_at: new Date().toISOString() }];
    this.write(state);
    return { reply_md: replyMd };
  }

  async submitExam(attemptId: string) {
    await this.delay();
    const state = this.read();
    const attempt = state.attempts[attemptId];
    if (!attempt) throw new StudyApiError('NOT_FOUND', '场次不存在。');
    attempt.status = 'submitted';
    attempt.server_time = new Date().toISOString();
    const fullItems = state.exam_items[attempt.node_id] ?? [];
    attempt.items = attempt.items.map((item) => {
      const full = fullItems.find((f) => f.id === item.id);
      return { ...item, solution_md: full?.solution_md, explanation_md: full?.explanation_md };
    });
    if (state.focus.lock?.attempt_id === attemptId) {
      state.focus.lock = null;
      state.focus.revision += 1;
    }
    this.write(state);
    return clone({ attempt, focus: state.focus });
  }

  async submitExamReview(attemptId: string, expectedFocusRevision: number, messageMd?: string, refs?: Ref[]) {
    await this.delay();
    const state = this.read();
    void expectedFocusRevision;
    const attempt = state.attempts[attemptId];
    if (!attempt) throw new StudyApiError('NOT_FOUND', '场次不存在。');
    const replyMd = messageMd
      ? `关于「${messageMd}」的考后复盘：原交卷版本已冻结保留。你可以点开相关知识节点巩固「取得时刻 + TTL」起点，也可以在此再做一道短变式题。`
      : '复盘已就绪：你可以逐题对照解释，或随时点选关联知识节点查看出处。';
    const recId = this.nextId(state, 'rec');
    state.records.push({
      id: recId,
      graph_id: state.focus.graph_id,
      node_id: attempt.node_id,
      revision: 1,
      kind: 'exam_review',
      body_md: replyMd,
      refs: refs ?? [],
      created_at: new Date().toISOString(),
    });
    this.write(state);
    return {
      reply_md: replyMd,
      refs: refs ?? [{ kind: 'node', id: 'node_b', revision: 1 }],
      followup_prompt_md: '变式短题：若 TTL=60s 且 10:00:50 权威更新，10:01:10 查询会命中旧缓存吗？',
    };
  }

  async getJob(jobId: string): Promise<Job> {
    await this.delay();
    const state = this.read();
    this.settleJobs(state);
    const job = state.jobs.find((item) => item.id === jobId);
    if (!job) throw new StudyApiError('NOT_FOUND', '没有找到对应的后台任务。');
    return clone(job);
  }

  async retryJob(jobId: string, sourceRefs?: Ref[]): Promise<Job> {
    await this.delay();
    const state = this.read();
    void sourceRefs;
    const job = state.jobs.find((item) => item.id === jobId);
    if (!job) throw new StudyApiError('NOT_FOUND', '没有找到可以重试的任务。');
    job.status = 'running';
    job.stage = 'assemble';
    job.error = undefined;
    job.ready_at = Date.now() + 550;
    job.updated_at = new Date().toISOString();
    this.write(state);
    return clone(job);
  }

  async getReference(ref: Ref): Promise<ReferenceContent> {
    await this.delay();
    const state = this.read();
    if (ref.kind === 'source') {
      const source = state.sources.find((item) => item.id === ref.id && item.revision === ref.revision);
      if (!source) throw new StudyApiError('REF_UNAVAILABLE', `没有找到来源 ${ref.id} 的第 ${ref.revision} 版。`);
      const section = source.sections.find((item) => item.title === ref.locator?.section) ?? source.sections[0];
      return { ref, title: source.title, body_md: section?.excerpt_md ?? '', url: source.url, status: 'available' };
    }
    if (ref.kind === 'record') {
      const record = state.records.find((item) => item.id === ref.id && item.revision === ref.revision);
      if (!record) throw new StudyApiError('REF_UNAVAILABLE', `没有找到记录 ${ref.id} 的第 ${ref.revision} 版。`);
      const node = state.nodes.find((item) => item.id === record.node_id);
      return { ref, title: `${node?.title ?? '学习记录'} · ${record.kind}`, body_md: record.body_md, node_id: record.node_id, status: 'available' };
    }
    if (ref.kind === 'node') {
      const node = state.nodes.find((item) => item.id === ref.id && item.revision === ref.revision);
      if (!node) throw new StudyApiError('REF_UNAVAILABLE', `没有找到节点 ${ref.id} 的第 ${ref.revision} 版。`);
      return { ref, title: node.title, body_md: node.reading?.intro_md ?? node.objectives.map((item) => `- ${item.text}`).join('\n'), node_id: node.id, status: 'available' };
    }
    if (ref.kind === 'board') {
      const board = state.boards[ref.id];
      if (!board) throw new StudyApiError('REF_UNAVAILABLE', `没有找到黑板快照 ${ref.id}。`);
      const summary = board.cards.map((c) => `**${c.card_no}** (${c.kind}): ${c.content_md ?? ''}`).join('\n\n');
      return { ref, title: `黑板快照 ${ref.id} (v${ref.revision})`, body_md: summary || '空黑板', status: 'available' };
    }
    throw new StudyApiError('REF_UNAVAILABLE', `暂不支持读取 ${ref.kind} 引用。`);
  }
}
