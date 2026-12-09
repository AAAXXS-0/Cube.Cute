import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  Award,
  BookMarked,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Download,
  FileText,
  GitBranch,
  GitMerge,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Sparkles,
  StickyNote,
  Wand2,
} from 'lucide-react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { studyApi, StudyApiError } from '@/api';
import { BlackboardCanvas } from '@/components/BlackboardCanvas';
import { GraphNavigator } from '@/components/GraphNavigator';
import { JobBanner } from '@/components/JobBanner';
import { KeeperGlassPanel } from '@/components/KeeperGlassPanel';
import { Markdown } from '@/components/Markdown';
import { MasteryModal } from '@/components/MasteryModal';
import { MergeDialog } from '@/components/MergeDialog';
import { ReferenceViewerTab } from '@/components/ReferenceViewerTab';
import type { ExternalReferenceCandidate } from '@/components/StudyEditorSlot';
import { TeacherPanel } from '@/components/TeacherPanel';
import type {
  BoardCard,
  BoardSelection,
  BoardStroke,
  Job,
  NodeBoard,
  ProactiveLevel,
  Ref,
} from '@/types';

function useLocalDraft(key: string) {
  const storageKey = `xuxue.draft.${key}`;
  const [values, setValues] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(true);
  const value = values[storageKey] ?? localStorage.getItem(storageKey) ?? '';

  const updateValue = (next: string) => {
    localStorage.setItem(storageKey, next);
    setValues((current) => ({ ...current, [storageKey]: next }));
    setSaved(false);
  };

  useEffect(() => {
    if (saved) return;
    const timer = window.setTimeout(() => setSaved(true), 250);
    return () => window.clearTimeout(timer);
  }, [storageKey, value, saved]);

  return { value, setValue: updateValue, saved, storageKey };
}

type RightTab = 'teacher' | 'keeper' | 'reference';

export function WorkspacePage() {
  const { graphId = 'g_network' } = useParams();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedNodeId = searchParams.get('node') ?? undefined;
  const queryClient = useQueryClient();

  const [routeId, setRouteId] = useState('');
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [rightTab, setRightTab] = useState<RightTab>('teacher');
  const [readingCollapsed, setReadingCollapsed] = useState(false);
  const [reference, setReference] = useState<Ref | null>(null);
  const [activeJobId, setActiveJobId] = useState<string>();
  const [branchOpen, setBranchOpen] = useState(false);
  const [branchTitle, setBranchTitle] = useState('');
  const [branchQuestion, setBranchQuestion] = useState('');
  const [masteryOpen, setMasteryOpen] = useState(false);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [pendingSelection, setPendingSelection] = useState<BoardSelection | null>(null);
  const [highlightedCardId, setHighlightedCardId] = useState<string | null>(null);
  const [toast, setToast] = useState('');

  const openReference = useCallback((ref: Ref) => {
    setReference(ref);
    setRightOpen(true);
    setRightTab('reference');
  }, []);

  const workspaceQuery = useQuery({
    queryKey: ['workspace', graphId, requestedNodeId ?? 'focus'],
    queryFn: () => studyApi.getWorkspace(graphId, requestedNodeId),
  });
  const workspace = workspaceQuery.data;
  const focusNode = workspace?.nodes.find((n) => n.id === workspace.focus.node_id) ?? workspace?.nodes[0];
  const viewedNode = workspace?.node ?? focusNode;
  const focusId = focusNode?.id ?? 'loading';
  const viewedId = viewedNode?.id ?? focusId;

  useEffect(() => {
    if (workspace?.routes.length && !workspace.routes.some((r) => r.id === routeId)) {
      setRouteId(workspace.routes[0].id);
    }
  }, [workspace?.routes, routeId]);

  const questionDraft = useLocalDraft(`question:${focusId}`);

  const recordsQuery = useQuery({
    queryKey: ['records', focusId],
    queryFn: () => studyApi.listRecords(focusId),
    enabled: Boolean(focusNode),
  });

  const boardQuery = useQuery({
    queryKey: ['board', viewedId],
    queryFn: () => studyApi.getBoard(viewedId),
    enabled: Boolean(viewedNode),
  });

  const keeperActivityQuery = useQuery({
    queryKey: ['keeper-activity', graphId],
    queryFn: () => studyApi.getKeeperActivity(graphId),
  });

  const relatedHintsQuery = useQuery({
    queryKey: ['related-hints', focusId],
    queryFn: () => studyApi.getRelatedHints(focusId),
    enabled: Boolean(focusNode),
  });

  const misconceptionsQuery = useQuery({
    queryKey: ['memory-misconceptions', graphId],
    queryFn: () => studyApi.getMemoryMisconceptions(graphId),
  });

  const conflictsQuery = useQuery({
    queryKey: ['memory-conflicts', graphId],
    queryFn: () => studyApi.getMemoryConflicts(graphId),
  });

  const impactsQuery = useQuery({
    queryKey: ['memory-impacts', graphId],
    queryFn: () => studyApi.getMemoryImpacts(graphId),
  });

  const normIssuesQuery = useQuery({
    queryKey: ['norm-issues', graphId],
    queryFn: () => studyApi.getNormalizationIssues(graphId),
  });

  const latestAvailableJob = useMemo(() => {
    if (!workspace || !focusNode) return undefined;
    return workspace.jobs.filter((job) => job.node_id === focusNode.id && job.status !== 'succeeded').at(-1);
  }, [workspace, focusNode]);

  const jobId = activeJobId ?? latestAvailableJob?.id;
  const jobQuery = useQuery({
    queryKey: ['job', jobId],
    queryFn: () => studyApi.getJob(jobId!),
    enabled: Boolean(jobId),
    refetchInterval: (query) => (query.state.data?.status === 'running' || query.state.data?.status === 'queued' ? 250 : false),
  });
  const visibleJob: Job | undefined = jobQuery.data ?? latestAvailableJob;

  useEffect(() => {
    if (visibleJob?.status === 'succeeded') {
      void queryClient.invalidateQueries({ queryKey: ['records', focusId] });
      void queryClient.invalidateQueries({ queryKey: ['workspace'] });
      void queryClient.invalidateQueries({ queryKey: ['keeper-activity', graphId] });
    }
  }, [visibleJob?.status, focusId, graphId, queryClient]);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 3400);
    return () => window.clearTimeout(timer);
  }, [toast]);

  const invalidateAll = async () => {
    await queryClient.invalidateQueries({ queryKey: ['workspace'] });
    await queryClient.invalidateQueries({ queryKey: ['records'] });
    await queryClient.invalidateQueries({ queryKey: ['board'] });
    await queryClient.invalidateQueries({ queryKey: ['keeper-activity', graphId] });
  };

  const browse = (nodeId: string) => {
    setSearchParams(nodeId === focusId ? {} : { node: nodeId });
  };

  const prefMutation = useMutation({
    mutationFn: studyApi.updatePreferences.bind(studyApi),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['workspace'] });
    },
  });

  const focusMutation = useMutation({
    mutationFn: (nodeId: string) => studyApi.startFocus(nodeId, workspace!.focus.revision),
    onSuccess: async ({ focus }) => {
      setActiveJobId(undefined);
      browse(focus.node_id);
      await invalidateAll();
      setToast('学习焦点已切换，原节点黑板与记录均已保留。');
    },
  });

  const completionMutation = useMutation({
    mutationFn: ({ nodeId, completed }: { nodeId: string; completed: boolean }) => studyApi.setNodeCompletion(nodeId, completed),
    onSuccess: async ({ node_id, completed }) => {
      if (completed && workspace?.preferences.auto_distill_board) {
        const res = await studyApi.distillBoard(node_id);
        if (res.job_id) setActiveJobId(res.job_id);
      }
      await invalidateAll();
      setToast(completed ? '已标记完成（独立掌握度仍按证据计算）。' : '已取消完成标记。');
    },
  });

  const boardMutation = useMutation({
    mutationFn: (patch: {
      cards?: BoardCard[];
      connectors?: NodeBoard['connectors'];
      strokes?: BoardStroke[];
      floating_scratchpad?: NodeBoard['floating_scratchpad'];
    }) => studyApi.saveBoard(viewedId, patch),
    onSuccess: ({ board }) => {
      queryClient.setQueryData(['board', viewedId], board);
    },
  });

  const distillMutation = useMutation({
    mutationFn: () => studyApi.distillBoard(viewedId, true),
    onSuccess: ({ job_id }) => {
      if (job_id) setActiveJobId(job_id);
      setToast('Keeper 正在后台将黑板推导整理成干净 Markdown 笔记…');
    },
  });

  const visualizeMutation = useMutation({
    mutationFn: () => studyApi.generateVisualAid(focusId, `为「${focusNode?.title ?? '当前概念'}」生成直观示意图`),
    onSuccess: ({ job_id }) => {
      setActiveJobId(job_id);
      setRightOpen(true);
      setRightTab('teacher');
      setToast('正在生成概念示意图…');
    },
  });

  const askMutation = useMutation({
    mutationFn: (override?: { message: string; clarificationId?: string }) => {
      const refs =
        viewedNode && focusNode && viewedNode.id !== focusNode.id
          ? [{ kind: 'node', id: viewedNode.id, revision: viewedNode.revision } as Ref, ...viewedNode.source_refs]
          : [];
      return studyApi.askTeacher({
        message_md: override?.message ?? questionDraft.value,
        expected_focus_revision: workspace!.focus.revision,
        refs,
        intent: 'ask',
        board_selection: pendingSelection ?? undefined,
        clarification_choice_id: override?.clarificationId,
      });
    },
    onSuccess: async ({ job_id }) => {
      setActiveJobId(job_id);
      setPendingSelection(null);
      questionDraft.setValue('');
      localStorage.removeItem(questionDraft.storageKey);
      await queryClient.invalidateQueries({ queryKey: ['records', focusId] });
      await queryClient.invalidateQueries({ queryKey: ['workspace'] });
    },
  });

  const saveExpressionMutation = useMutation({
    mutationFn: ({ bodyMd, action, cardId }: { bodyMd: string; action: 'save' | 'finish_expression'; cardId?: string }) =>
      studyApi.saveRecord(focusId, {
        kind: action === 'save' ? 'note' : 'explanation',
        body_md: bodyMd,
        refs: viewedNode && viewedNode.id !== focusId ? viewedNode.source_refs : focusNode?.source_refs ?? [],
        action,
        expected_focus_revision: workspace!.focus.revision,
        target_card_id: cardId,
      }),
    onSuccess: async ({ record_ref, job_id }, vars) => {
      if (job_id) setActiveJobId(job_id);
      await invalidateAll();
      setToast(
        vars.action === 'finish_expression'
          ? `已提交核查（v${record_ref.revision}），请查看便利贴或 Teacher 反馈。`
          : `已保存为 v${record_ref.revision}。`,
      );
    },
  });

  const branchMutation = useMutation({
    mutationFn: () => {
      const records = recordsQuery.data ?? [];
      const lastQuestion = [...records].reverse().find((r) => r.kind === 'question');
      const originRefs = lastQuestion
        ? [{ kind: 'record', id: lastQuestion.id, revision: lastQuestion.revision } as Ref]
        : [{ kind: 'node', id: focusId, revision: focusNode!.revision } as Ref];
      return studyApi.createBranch({
        expected_focus_revision: workspace!.focus.revision,
        title: branchTitle,
        question_md: branchQuestion,
        origin_refs: originRefs,
        checkpoint: {
          section_id: workspace!.focus.checkpoint.section_id ?? 'reading',
          ...(lastQuestion ? { record_ref: { kind: 'record', id: lastQuestion.id, revision: lastQuestion.revision } as Ref } : {}),
        },
      });
    },
    onSuccess: async ({ branch }) => {
      setBranchOpen(false);
      setActiveJobId(undefined);
      setSearchParams({ node: branch.id });
      await invalidateAll();
      setToast('已进入支线，支持继续嵌套开子支线。');
    },
  });

  const returnMutation = useMutation({
    mutationFn: (toMainline: boolean) => studyApi.returnBranch(focusId, workspace!.focus.revision, toMainline),
    onSuccess: async ({ job_id }) => {
      setActiveJobId(job_id);
      setSearchParams({});
      await invalidateAll();
      setToast('已恢复原学习位置，正在接续本次支线成果。');
    },
  });

  const retryMutation = useMutation({
    mutationFn: (id: string) => studyApi.retryJob(id),
    onSuccess: async (job) => {
      setActiveJobId(job.id);
      await queryClient.invalidateQueries({ queryKey: ['job', job.id] });
    },
  });

  const mergeMutation = useMutation({
    mutationFn: (input: Parameters<typeof studyApi.createMerge>[1]) => studyApi.createMerge(graphId, input),
    onSuccess: async () => {
      setMergeOpen(false);
      await invalidateAll();
      setToast('已完成手动整理汇总，原记录均已保留。');
    },
  });

  const createExamMutation = useMutation({
    mutationFn: () => studyApi.createExam(graphId, { title: `${workspace?.graph.title ?? '本图'}综合自测` }),
    onSuccess: async ({ job_id, exam_node_id }) => {
      setActiveJobId(job_id);
      await invalidateAll();
      if (exam_node_id) {
        setTimeout(() => {
          void invalidateAll();
          navigate(`/exam/${graphId}/${exam_node_id}`);
        }, 650);
      }
      setToast('正在出题（考前隐藏题面与解析）…');
    },
  });

  const handleExportZip = async () => {
    const blob = await studyApi.exportObsidianZip(graphId);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${workspace?.graph.title ?? 'study-vault'}.zip`;
    a.click();
    URL.revokeObjectURL(url);
    setToast('已导出 Obsidian Vault (.zip)，解压即可直接打开知识图谱。');
  };

  const pinViewedAsExcerptCard = () => {
    if (!focusNode || !viewedNode || !boardQuery.data) return;
    const excerptText = viewedNode.reading?.intro_md ?? viewedNode.objectives.map((o) => o.text).join('\n');
    const focusBoardPromise = studyApi.getBoard(focusNode.id);
    void focusBoardPromise.then(async (focusBoard) => {
      const newCard: BoardCard = {
        id: `card_excerpt_${Date.now()}`,
        card_no: `#${focusBoard.cards.length + 1}`,
        kind: 'excerpt',
        source_ref: viewedNode.source_refs[0] ?? { kind: 'node', id: viewedNode.id, revision: viewedNode.revision },
        x: 60 + (focusBoard.cards.length % 3) * 40,
        y: 260,
        width: 320,
        height: 165,
        z_index: focusBoard.cards.length + 1,
        content_md: `**来自「${viewedNode.title}」**：\n${excerptText}`,
        revision: 1,
      };
      await studyApi.saveBoard(focusNode.id, { cards: [...focusBoard.cards, newCard] });
      await queryClient.invalidateQueries({ queryKey: ['board', focusNode.id] });
      browse(focusNode.id);
      setToast(`已将「${viewedNode.title}」贴为引用卡到 ${focusNode.title} 的黑板。`);
    });
  };

  const externalReferences = useCallback(
    async (keyword: string): Promise<readonly ExternalReferenceCandidate[]> => {
      const cards = boardQuery.data?.cards ?? [];
      const cardCandidates: ExternalReferenceCandidate[] = cards.map((c) => ({
        id: c.id,
        label: `@${c.card_no}`,
        preview: (c.content_md ?? '').slice(0, 42) || c.kind,
        ref: c.source_ref ?? c.record_ref ?? { kind: 'board', id: viewedId, revision: boardQuery.data?.cards_revision ?? 1, locator: { card_id: c.id } },
      }));
      const sourceCandidates: ExternalReferenceCandidate[] = (viewedNode?.source_refs ?? []).map((sr, i) => ({
        id: `src_${i}`,
        label: `@${sr.locator?.section ?? '教材原文'}`,
        preview: `v${sr.revision}`,
        ref: sr,
      }));
      const all = [...cardCandidates, ...sourceCandidates];
      if (!keyword.trim()) return all;
      const lower = keyword.toLowerCase();
      return all.filter((item) => item.label.toLowerCase().includes(lower) || item.preview.toLowerCase().includes(lower));
    },
    [boardQuery.data, viewedId, viewedNode?.source_refs],
  );

  if (workspaceQuery.isPending) {
    return (
      <main className="workspace-loading">
        <span className="loading-mark">续</span>
        <span className="spinner" />
        <p>正在恢复你的学习位置与节点黑板…</p>
      </main>
    );
  }
  if (workspaceQuery.isError || !workspace || !focusNode || !viewedNode) {
    return (
      <main className="workspace-loading">
        <h1>工作台暂时没有打开</h1>
        <p>{workspaceQuery.error?.message ?? '样例节点不完整。'}</p>
        <button className="button primary" onClick={() => void workspaceQuery.refetch()}>
          重新加载
        </button>
      </main>
    );
  }

  const isBrowsingElsewhere = viewedNode.id !== focusNode.id;
  const isBranch = focusNode.kind === 'branch';
  const isNestedBranch = Boolean(focusNode.parent_branch_id);
  const isCompleted = workspace.completions.some((c) => c.node_id === viewedNode.id);
  const allFeedbackItems = (recordsQuery.data ?? []).flatMap((r) => r.feedback_items ?? []);
  const activeRouteProgress = workspace.route_progress.find((p) => p.route_id === routeId) ?? workspace.route_progress[0];
  const masteryPct = Math.round((workspace.mastery_summary?.overall_score ?? 0) * 100);
  const keeperBadgeCount =
    (relatedHintsQuery.data?.filter((h) => h.status !== 'dismissed').length ?? 0) +
    (misconceptionsQuery.data?.filter((m) => m.status !== 'dismissed').length ?? 0) +
    (conflictsQuery.data?.filter((c) => c.status !== 'dismissed').length ?? 0);

  const actionError =
    askMutation.error ??
    saveExpressionMutation.error ??
    focusMutation.error ??
    branchMutation.error ??
    returnMutation.error;

  const submitQuestion = (event: FormEvent) => {
    event.preventDefault();
    if (!questionDraft.value.trim()) return;
    askMutation.mutate(undefined);
  };

  return (
    <main className="workspace-page page-enter">
      {/* Top Global Status Bar */}
      <section className="workspace-topbar" aria-label="工作台状态栏">
        <div className="topbar-left">
          <button type="button" className="icon-button" onClick={() => setLeftOpen((v) => !v)} title="折叠/展开学习图">
            {leftOpen ? <PanelLeftClose size={17} /> : <PanelLeftOpen size={17} />}
          </button>

          <select
            className="graph-switch-select"
            aria-label="切换学习图"
            value={workspace.graph.id}
            onChange={(e) => navigate(`/workspace/${e.target.value}`)}
          >
            {workspace.graphs.map((g) => (
              <option key={g.id} value={g.id}>
                {g.title} ({g.mode === 'textbook' ? '教材' : '目标'})
              </option>
            ))}
          </select>

          <button type="button" className="focus-capsule" onClick={() => browse(focusNode.id)} title="点击回到当前焦点">
            <span className="focus-dot" />
            <span>焦点：{focusNode.title}</span>
            <small>v{workspace.focus.revision}</small>
          </button>
        </div>

        <div className="topbar-center">
          {activeRouteProgress && (
            <div className="micro-metric">
              <span>推进 {activeRouteProgress.completed_count}/{activeRouteProgress.counted_count}</span>
            </div>
          )}
          <button type="button" className="micro-metric mastery-btn" onClick={() => setMasteryOpen(true)}>
            <Award size={14} />
            <span>
              掌握度 {masteryPct}% · 已验证 {workspace.mastery_summary?.assessed_count ?? 0}/{workspace.mastery_summary?.total_count ?? 0}
            </span>
          </button>
        </div>

        <div className="topbar-right">
          <select
            className="pref-select"
            aria-label="主动提示频率"
            value={workspace.preferences.proactive_level}
            onChange={(e) => prefMutation.mutate({ proactive_level: e.target.value as ProactiveLevel })}
          >
            <option value="quiet">安静</option>
            <option value="balanced">适中</option>
            <option value="active">积极</option>
          </select>

          <button
            type="button"
            className={`pref-toggle ${workspace.preferences.board_hint_mode === 'sticky' ? 'active' : ''}`}
            onClick={() =>
              prefMutation.mutate({
                board_hint_mode: workspace.preferences.board_hint_mode === 'sticky' ? 'sidebar' : 'sticky',
              })
            }
            title="切换便利贴 / 纯净黑板模式"
          >
            <StickyNote size={14} />
            {workspace.preferences.board_hint_mode === 'sticky' ? '便利贴' : '纯净黑板'}
          </button>

          <label className="auto-distill-toggle" title="停笔或离开节点时自动收黑板">
            <input
              type="checkbox"
              checked={workspace.preferences.auto_distill_board}
              onChange={(e) => prefMutation.mutate({ auto_distill_board: e.target.checked })}
            />
            <span>自动收黑板</span>
          </label>

          <button type="button" className="button ghost compact" onClick={() => setMergeOpen(true)} title="手动整理记录">
            <GitMerge size={14} /> 整理
          </button>

          <button type="button" className="button ghost compact" onClick={() => createExamMutation.mutate()} title="发起综合自测">
            <ClipboardCheck size={14} /> 自测
          </button>

          <button type="button" className="button ghost compact" onClick={() => void handleExportZip()} title="导出 Obsidian Vault (.zip)">
            <Download size={14} /> Obsidian
          </button>

          <button type="button" className="icon-button" onClick={() => setRightOpen((v) => !v)} title="折叠/展开右侧栏">
            {rightOpen ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}
          </button>
        </div>
      </section>

      {visibleJob && (
        <JobBanner job={visibleJob} retrying={retryMutation.isPending} onRetry={() => retryMutation.mutate(visibleJob.id)} />
      )}
      {actionError && (
        <div className="action-error" role="alert">
          <strong>{actionError instanceof StudyApiError ? actionError.code : 'ACTION_FAILED'}</strong>
          <span>{actionError.message}</span>
          <button
            onClick={() => {
              askMutation.reset();
              saveExpressionMutation.reset();
              focusMutation.reset();
              branchMutation.reset();
              returnMutation.reset();
            }}
          >
            知道了
          </button>
        </div>
      )}

      {/* Three-Zone Collapsible Grid */}
      <div className={`workspace-grid ${!leftOpen ? 'left-collapsed' : ''} ${!rightOpen ? 'right-collapsed' : ''}`}>
        {leftOpen && (
          <GraphNavigator
            nodes={workspace.nodes}
            routes={workspace.routes}
            candidates={workspace.candidates}
            completions={workspace.completions}
            progress={workspace.route_progress}
            focusNodeId={focusNode.id}
            viewedNodeId={viewedNode.id}
            selectedRouteId={routeId}
            onRouteChange={setRouteId}
            onBrowse={browse}
            onAdoptCandidate={(id) => void studyApi.decideSuggestion(id, 'adopt').then(() => invalidateAll())}
          />
        )}

        {/* Center: Node Blackboard + Collapsible Reading Header */}
        <section className="center-blackboard-pane" aria-label="节点黑板工作区">
          {isBrowsingElsewhere && (
            <div className="browsing-banner">
              <span>
                正在查看 <strong>{viewedNode.title}</strong>（学习焦点仍在 <strong>{focusNode.title}</strong>）
              </span>
              <div className="browsing-banner-actions">
                <button type="button" className="button ghost compact" onClick={pinViewedAsExcerptCard}>
                  贴为引用卡到 A
                </button>
                <button
                  type="button"
                  className="button primary compact"
                  onClick={() => focusMutation.mutate(viewedNode.id)}
                  disabled={focusMutation.isPending}
                >
                  切焦到 {viewedNode.title} <ArrowRight size={13} />
                </button>
                <button type="button" className="button ghost compact" onClick={() => browse(focusNode.id)}>
                  回 {focusNode.title}
                </button>
              </div>
            </div>
          )}

          {/* Collapsible Thin Reading & Objective Bar */}
          <header className="node-reading-strip">
            <div className="reading-strip-head">
              <div className="reading-strip-title">
                <span className="reading-kicker">{viewedNode.kind.toUpperCase()} · v{viewedNode.revision}</span>
                <h1>{viewedNode.title}</h1>
                <span className="reading-goal-inline">{viewedNode.objectives[0]?.text}</span>
              </div>
              <div className="reading-strip-actions">
                {viewedNode.kind === 'exam' && (
                  <button
                    type="button"
                    className="button primary compact"
                    onClick={() => navigate(`/exam/${graphId}/${viewedNode.id}`)}
                  >
                    <ClipboardCheck size={14} /> 进入自测预览
                  </button>
                )}
                <button
                  type="button"
                  className={`button compact ${isCompleted ? 'secondary' : 'ghost'}`}
                  onClick={() => completionMutation.mutate({ nodeId: viewedNode.id, completed: !isCompleted })}
                >
                  <CheckCircle2 size={14} /> {isCompleted ? '已完成' : '标记完成'}
                </button>
                {isBranch ? (
                  <>
                    <button
                      type="button"
                      className="button return-button compact"
                      onClick={() => returnMutation.mutate(false)}
                      disabled={returnMutation.isPending}
                    >
                      <ArrowLeft size={14} /> 返回上一层
                    </button>
                    {isNestedBranch && (
                      <button
                        type="button"
                        className="button ghost compact"
                        onClick={() => returnMutation.mutate(true)}
                        disabled={returnMutation.isPending}
                      >
                        直回主线
                      </button>
                    )}
                  </>
                ) : null}
                <button
                  type="button"
                  className="button branch-button compact"
                  onClick={() => {
                    setBranchTitle(`深入：${focusNode.title}`);
                    setBranchQuestion(questionDraft.value || '梳理当前卡点的前置条件');
                    setBranchOpen(true);
                  }}
                >
                  <GitBranch size={14} /> 由此开支线
                </button>
                <button
                  type="button"
                  className="icon-tiny"
                  onClick={() => setReadingCollapsed((v) => !v)}
                  title={readingCollapsed ? '展开阅读引入' : '收起阅读引入'}
                >
                  {readingCollapsed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
                </button>
              </div>
            </div>

            {!readingCollapsed && viewedNode.reading && (
              <div className="reading-strip-body">
                <div className="reading-intro-compact">
                  <BookMarked size={16} />
                  <Markdown>{viewedNode.reading.intro_md}</Markdown>
                </div>
                <div className="reading-strip-meta">
                  {viewedNode.source_refs.map((ref) => (
                    <button
                      type="button"
                      className="source-pill-btn"
                      key={`${ref.id}-${ref.locator?.section}`}
                      onClick={() => openReference(ref)}
                    >
                      <FileText size={13} /> {ref.locator?.section ?? '教材原文'} (v{ref.revision})
                    </button>
                  ))}
                  {viewedNode.activities.map((act) => (
                    <span key={act.id} className="activity-inline-pill">
                      练习：{act.prompt_md}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </header>

          {/* Main Blackboard Canvas */}
          {boardQuery.data ? (
            <BlackboardCanvas
              board={boardQuery.data}
              boardHintMode={workspace.preferences.board_hint_mode}
              feedbackItems={allFeedbackItems}
              highlightedCardId={highlightedCardId}
              onChangeBoard={(patch) => boardMutation.mutate(patch)}
              onFinishCardExpression={(card, md) =>
                saveExpressionMutation.mutate({ bodyMd: md, action: 'finish_expression', cardId: card.id })
              }
              onAskSelection={(selection) => {
                setPendingSelection(selection);
                setRightOpen(true);
                setRightTab('teacher');
                setToast('已圈选黑板区域，请在右侧向 Teacher 提问。');
              }}
              onOpenRef={openReference}
              onHighlightClick={() => {
                setRightOpen(true);
                setRightTab('teacher');
              }}
              externalReferences={externalReferences}
            />
          ) : (
            <div className="board-loading">正在加载节点黑板…</div>
          )}

          {/* Bottom Light Action Bar */}
          <footer className="blackboard-bottom-bar">
            <span className="board-rev-info">
              黑板卡片 v{boardQuery.data?.cards_revision ?? 1} · 画笔 v{boardQuery.data?.strokes_revision ?? 1}
            </span>
            <div className="bottom-bar-actions">
              <button
                type="button"
                className="button ghost compact"
                onClick={() => {
                  const firstMd = boardQuery.data?.cards.find((c) => c.kind === 'markdown' || c.kind === 'text')?.content_md ?? '';
                  if (firstMd.trim()) saveExpressionMutation.mutate({ bodyMd: firstMd, action: 'save' });
                }}
              >
                保存
              </button>
              <button
                type="button"
                className="button primary compact"
                onClick={() => {
                  const card = boardQuery.data?.cards.find((c) => c.kind === 'markdown' || c.kind === 'text');
                  if (card?.content_md?.trim()) {
                    saveExpressionMutation.mutate({ bodyMd: card.content_md, action: 'finish_expression', cardId: card.id });
                  }
                }}
              >
                <Check size={14} /> 这段写完了
              </button>
              <button
                type="button"
                className="button secondary compact"
                onClick={() => distillMutation.mutate()}
                disabled={distillMutation.isPending}
              >
                <Sparkles size={14} /> 帮我整理成笔记
              </button>
              <button
                type="button"
                className="button ghost compact"
                onClick={() => visualizeMutation.mutate()}
                disabled={visualizeMutation.isPending}
              >
                <Wand2 size={14} /> 画张图 / 做个动画
              </button>
            </div>
          </footer>
        </section>

        {/* Right Panel: 3 Tabs (Teacher / Keeper Glass House / Reference Viewer) */}
        {rightOpen && (
          <aside className="right-tabs-panel" aria-label="右侧协作面板">
            <div className="right-tabs-bar" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'teacher'}
                className={`right-tab-btn ${rightTab === 'teacher' ? 'active' : ''}`}
                onClick={() => setRightTab('teacher')}
              >
                Teacher
                {allFeedbackItems.filter((f) => !f.resolved).length > 0 && (
                  <span className="tab-badge">{allFeedbackItems.filter((f) => !f.resolved).length}</span>
                )}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'keeper'}
                className={`right-tab-btn ${rightTab === 'keeper' ? 'active' : ''}`}
                onClick={() => setRightTab('keeper')}
              >
                Keeper
                {keeperBadgeCount > 0 && <span className="tab-badge">{keeperBadgeCount}</span>}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={rightTab === 'reference'}
                className={`right-tab-btn ${rightTab === 'reference' ? 'active' : ''}`}
                onClick={() => setRightTab('reference')}
              >
                引用与原件
              </button>
            </div>

            {rightTab === 'teacher' && (
              <TeacherPanel
                focusNode={focusNode}
                viewedNode={viewedNode}
                nodes={workspace.nodes}
                records={recordsQuery.data ?? []}
                activeHints={workspace.active_hints}
                questionDraft={questionDraft}
                pendingSelection={pendingSelection}
                isAsking={askMutation.isPending}
                onClearSelection={() => setPendingSelection(null)}
                onSubmitQuestion={submitQuestion}
                onPickClarification={(id, preciseMd) => askMutation.mutate({ message: preciseMd, clarificationId: id })}
                onOpenRef={openReference}
                onHoverCard={(cid) => setHighlightedCardId(cid)}
                onReturnToMainline={isBranch ? () => returnMutation.mutate(true) : undefined}
                onForkNewGraph={() => navigate('/prepare/goal')}
              />
            )}

            {rightTab === 'keeper' && (
              <KeeperGlassPanel
                activities={keeperActivityQuery.data ?? []}
                relatedHints={relatedHintsQuery.data ?? []}
                misconceptions={misconceptionsQuery.data ?? []}
                conflicts={conflictsQuery.data ?? []}
                impacts={impactsQuery.data ?? []}
                normalizationIssues={normIssuesQuery.data ?? []}
                onOpenRef={openReference}
                onDismissItem={(id) =>
                  void studyApi.decideSuggestion(id, 'dismiss').then(() => {
                    void queryClient.invalidateQueries({ queryKey: ['related-hints', focusId] });
                    void queryClient.invalidateQueries({ queryKey: ['memory-misconceptions', graphId] });
                    void queryClient.invalidateQueries({ queryKey: ['memory-conflicts', graphId] });
                    void queryClient.invalidateQueries({ queryKey: ['memory-impacts', graphId] });
                  })
                }
              />
            )}

            {rightTab === 'reference' && (
              <ReferenceViewerTab reference={reference} onClear={() => setReference(null)} />
            )}
          </aside>
        )}
      </div>

      {/* Create Branch Modal */}
      {branchOpen && (
        <div className="dialog-layer" onMouseDown={(e) => { if (e.target === e.currentTarget) setBranchOpen(false); }}>
          <section className="branch-dialog" role="dialog" aria-modal="true" aria-labelledby="branch-dialog-title">
            <div className="dialog-icon"><GitBranch size={23} /></div>
            <span className="reading-kicker">NEW BRANCH</span>
            <h2 id="branch-dialog-title">从「{focusNode.title}」开一条支线</h2>
            <p>会保存当前问题与出发断点。支线支持继续嵌套，返回后仍从这里接续。</p>
            <label>
              支线名称
              <input autoFocus value={branchTitle} onChange={(e) => setBranchTitle(e.target.value)} />
            </label>
            <label>
              想弄清什么
              <textarea value={branchQuestion} onChange={(e) => setBranchQuestion(e.target.value)} />
            </label>
            <div className="dialog-actions">
              <button className="button ghost" onClick={() => setBranchOpen(false)}>留在原处</button>
              <button
                className="button primary"
                onClick={() => branchMutation.mutate()}
                disabled={branchMutation.isPending || !branchTitle.trim() || !branchQuestion.trim()}
              >
                <GitBranch size={15} /> {branchMutation.isPending ? '正在创建' : '创建并进入支线'}
              </button>
            </div>
          </section>
        </div>
      )}

      {masteryOpen && workspace.mastery_summary && (
        <MasteryModal
          mastery={workspace.mastery_summary}
          onClose={() => setMasteryOpen(false)}
          onOpenRef={(ref) => {
            setMasteryOpen(false);
            openReference(ref);
          }}
        />
      )}

      {mergeOpen && (
        <MergeDialog
          nodes={workspace.nodes}
          records={recordsQuery.data ?? []}
          onClose={() => setMergeOpen(false)}
          onSubmit={(input) => mergeMutation.mutate(input)}
          isSubmitting={mergeMutation.isPending}
        />
      )}

      {toast && (
        <div className="toast" role="status">
          <Check size={16} />
          {toast}
        </div>
      )}
    </main>
  );
}
