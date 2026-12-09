import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ClipboardCheck,
  Compass,
  FileUp,
  Plus,
  Sparkles,
} from 'lucide-react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { studyApi } from '@/api';
import { JobBanner } from '@/components/JobBanner';
import type { IntakeResponse, Ref, SourceUploadInput, VisualPreference } from '@/types';

export function PreparationPage({ mode }: { mode: 'textbook' | 'goal' }) {
  const textbook = mode === 'textbook';
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();

  const initialGraphId = searchParams.get('graphId') ?? '';
  const [activeGraphId, setActiveGraphId] = useState(initialGraphId);

  const graphsQuery = useQuery({
    queryKey: ['graphs'],
    queryFn: () => studyApi.listGraphs(),
    enabled: !textbook && !activeGraphId,
  });

  useEffect(() => {
    if (!textbook && !activeGraphId && graphsQuery.data) {
      const existingGoal = graphsQuery.data.find((g) => g.mode === 'goal');
      if (existingGoal) setActiveGraphId(existingGoal.id);
    }
  }, [textbook, activeGraphId, graphsQuery.data]);

  // Form states
  const [title, setTitle] = useState(textbook ? '计算机网络精读' : '深入理解 HTTP 缓存');
  const [goal, setGoal] = useState(textbook ? '掌握 DNS 解析与缓存 TTL 机制' : '能独立画出强缓存与协商缓存判定流程');
  const [intent, setIntent] = useState<'full' | 'limited'>('full');
  const [daysAvailable, setDaysAvailable] = useState<string>('');
  const [visualPref, setVisualPref] = useState<VisualPreference>('diagrams');

  // Source upload states
  const [sourceKind, setSourceKind] = useState<SourceUploadInput['kind']>('raw_text');
  const [sourcePurpose, setSourcePurpose] = useState<SourceUploadInput['purpose']>('textbook');
  const [sourceTitle, setSourceTitle] = useState('自编短教材：缓存与 TTL');
  const [sourceBody, setSourceBody] = useState('DNS 资源记录的 TTL 以秒表示，到期时刻为「取得时刻 + 当时的 TTL」。');
  const [sourceUrl, setSourceUrl] = useState('');
  const [uploadedRefs, setUploadedRefs] = useState<Ref[]>([]);

  // Intake questionnaire
  const [intake, setIntake] = useState<IntakeResponse | null>(null);
  const [intakeAnswers, setIntakeAnswers] = useState<Record<string, string>>({});
  const [activeJobId, setActiveJobId] = useState<string>();
  const [toast, setToast] = useState('');

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(''), 3200);
    return () => window.clearTimeout(t);
  }, [toast]);

  const workspaceQuery = useQuery({
    queryKey: ['workspace', activeGraphId || 'g_network'],
    queryFn: () => studyApi.getWorkspace(activeGraphId || 'g_network'),
    enabled: Boolean(activeGraphId),
  });

  const normIssuesQuery = useQuery({
    queryKey: ['norm-issues', activeGraphId],
    queryFn: () => studyApi.getNormalizationIssues(activeGraphId),
    enabled: Boolean(activeGraphId),
  });

  const jobQuery = useQuery({
    queryKey: ['job', activeJobId],
    queryFn: () => studyApi.getJob(activeJobId!),
    enabled: Boolean(activeJobId),
    refetchInterval: (q) => (q.state.data?.status === 'running' || q.state.data?.status === 'queued' ? 250 : false),
  });

  useEffect(() => {
    if (jobQuery.data?.status === 'succeeded') {
      void queryClient.invalidateQueries({ queryKey: ['workspace'] });
      void queryClient.invalidateQueries({ queryKey: ['graphs'] });
      if (jobQuery.data.result?.exam_node_id && activeGraphId) {
        navigate(`/exam/${activeGraphId}/${String(jobQuery.data.result.exam_node_id)}`);
      }
    }
  }, [jobQuery.data, queryClient, activeGraphId, navigate]);

  const ensureGraphId = async () => {
    if (activeGraphId) return activeGraphId;
    const g = await studyApi.createGraph({ mode, title, goal });
    setActiveGraphId(g.id);
    setSearchParams({ graphId: g.id });
    return g.id;
  };

  const uploadMutation = useMutation({
    mutationFn: async () => {
      const gid = await ensureGraphId();
      return studyApi.uploadSource(gid, {
        kind: sourceKind,
        purpose: sourcePurpose,
        title: sourceTitle,
        url: sourceKind === 'url' ? sourceUrl : undefined,
        body_md: sourceBody,
      });
    },
    onSuccess: async ({ source_ref }) => {
      setUploadedRefs((prev) => [...prev, source_ref]);
      await queryClient.invalidateQueries({ queryKey: ['norm-issues'] });
      setToast(`已上传资料「${sourceTitle}」(${sourcePurpose})`);
    },
  });

  const intakeMutation = useMutation({
    mutationFn: async () => {
      const gid = await ensureGraphId();
      return studyApi.requestIntake(gid, {
        source_refs: uploadedRefs,
        goal,
        intent,
        days_available: daysAvailable ? Number(daysAvailable) : undefined,
      });
    },
    onSuccess: (data) => {
      setIntake(data);
      const defaults: Record<string, string> = {};
      data.questions.forEach((q) => {
        if (q.options[0]) defaults[q.id] = q.options[0].id;
      });
      setIntakeAnswers(defaults);
    },
  });

  const planMutation = useMutation({
    mutationFn: async () => {
      const gid = await ensureGraphId();
      const days = daysAvailable ? Number(daysAvailable) : undefined;
      return studyApi.submitPlan(gid, {
        intent: textbook ? intent : days ? 'limited' : 'goal',
        source_refs: uploadedRefs,
        days_available: days,
        intake_answers: intakeAnswers,
        visual_preference: visualPref,
      });
    },
    onSuccess: ({ job_id }) => {
      setActiveJobId(job_id);
      setToast('已提交编排任务，离开页面也会在后台继续执行。');
    },
  });

  const adoptMutation = useMutation({
    mutationFn: (candId: string) => studyApi.decideSuggestion(candId, 'adopt'),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['workspace'] });
      setToast('已采纳候选为正式学习节点！');
    },
  });

  const dismissMutation = useMutation({
    mutationFn: (candId: string) => studyApi.decideSuggestion(candId, 'dismiss'),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['workspace'] });
    },
  });

  const milestoneAchievedMutation = useMutation({
    mutationFn: ({ id, rev }: { id: string; rev: number }) =>
      studyApi.updateMilestone(id, { base_revision: rev, status: 'achieved' }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['workspace'] });
      setToast('已确认当前里程碑达成！Teacher 已生成下一项里程碑与新候选。');
    },
  });

  const createExamMutation = useMutation({
    mutationFn: async () => {
      const gid = await ensureGraphId();
      return studyApi.createExam(gid, { title: `${title} · 综合自测` });
    },
    onSuccess: ({ job_id }) => {
      setActiveJobId(job_id);
      setToast('正在按目标临时出题…');
    },
  });

  const ws = workspaceQuery.data;
  const activeMilestone = ws?.milestones.find((m) => m.status === 'active');
  const achievedMilestones = ws?.milestones.filter((m) => m.status === 'achieved') ?? [];
  const candidates = ws?.candidates ?? [];
  const checklist = ws?.study_checklist;

  return (
    <main className="preparation-page-full page-enter">
      <div className="prep-topbar">
        <Link to="/graphs" className="back-link">
          <ArrowLeft size={16} /> 返回学习图
        </Link>
        {activeGraphId && (
          <Link to={`/workspace/${activeGraphId}`} className="button primary compact">
            进入工作台 <ArrowRight size={14} />
          </Link>
        )}
      </div>

      <header className="prep-hero">
        <div className="preparation-icon">{textbook ? <BookOpen size={28} /> : <Compass size={28} />}</div>
        <div>
          <span className="hero-index">{textbook ? 'F2 · TEXTBOOK INTAKE' : 'F2 · GOAL EXPLORATION'}</span>
          <h1>{textbook ? '从教材导入，编排完整路线' : '从目标开始，自由采纳与里程碑闭环'}</h1>
        </div>
      </header>

      {jobQuery.data && (
        <JobBanner
          job={jobQuery.data}
          retrying={false}
          onRetry={() => void studyApi.retryJob(jobQuery.data.id).then((j) => setActiveJobId(j.id))}
        />
      )}

      <div className="prep-grid">
        {/* Left column: Intake & Plan Form */}
        <section className="prep-card">
          <h2>1. 设定目标与期限</h2>
          <label>
            学习图标题
            <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            核心学习目标
            <textarea value={goal} onChange={(e) => setGoal(e.target.value)} rows={2} />
          </label>

          <div className="prep-row">
            {textbook && (
              <label>
                学习模式
                <select value={intent} onChange={(e) => setIntent(e.target.value as 'full' | 'limited')}>
                  <option value="full">系统学习（全书 + 核心路线）</option>
                  <option value="limited">限时冲刺 / 备考</option>
                </select>
              </label>
            )}
            <label>
              可用天数（7 天门槛）
              <input
                type="number"
                min={1}
                placeholder="留空不限；<7天出优先清单"
                value={daysAvailable}
                onChange={(e) => setDaysAvailable(e.target.value)}
              />
            </label>
          </div>

          <label>
            图示/动画偏好
            <select value={visualPref} onChange={(e) => setVisualPref(e.target.value as VisualPreference)}>
              <option value="none">关闭（纯文字与公式）</option>
              <option value="diagrams">静态 Mermaid / SVG 图示</option>
              <option value="interactive">交互式沙箱动画</option>
            </select>
          </label>

          {!textbook && (
            <div className="prep-actions-row">
              <button
                type="button"
                className="button primary"
                onClick={() => planMutation.mutate()}
                disabled={planMutation.isPending}
              >
                <Sparkles size={15} /> {daysAvailable && Number(daysAvailable) < 7 ? '生成限时优先清单' : '创建/更新目标规划'}
              </button>
              <button
                type="button"
                className="button secondary"
                onClick={() => createExamMutation.mutate()}
                disabled={createExamMutation.isPending}
              >
                <ClipboardCheck size={15} /> 发起综合自测
              </button>
            </div>
          )}
        </section>

        {/* Source Upload & Normalization */}
        <section className="prep-card">
          <h2>2. 上传资料 / 资料整理（可选）</h2>
          <div className="prep-row">
            <label>
              资料形式
              <select value={sourceKind} onChange={(e) => setSourceKind(e.target.value as SourceUploadInput['kind'])}>
                <option value="raw_text">纯文本 / 笔记片段</option>
                <option value="file">教材文件（PDF/Word/EPUB/MD）</option>
                <option value="url">网页 URL</option>
                <option value="chat_log">聊天记录</option>
              </select>
            </label>
            <label>
              用途
              <select value={sourcePurpose} onChange={(e) => setSourcePurpose(e.target.value as SourceUploadInput['purpose'])}>
                <option value="textbook">主教材</option>
                <option value="assessment">考核/真题范围</option>
                <option value="supplement">补充参考</option>
                <option value="records">资料整理（只入库不建节点）</option>
              </select>
            </label>
          </div>
          <label>
            资料标题
            <input value={sourceTitle} onChange={(e) => setSourceTitle(e.target.value)} />
          </label>
          {sourceKind === 'url' ? (
            <label>
              网页地址
              <input value={sourceUrl} onChange={(e) => setSourceUrl(e.target.value)} placeholder="https://..." />
            </label>
          ) : (
            <label>
              内容正文 / 摘要
              <textarea value={sourceBody} onChange={(e) => setSourceBody(e.target.value)} rows={3} />
            </label>
          )}
          <div className="prep-actions-row">
            <button type="button" className="button secondary" onClick={() => uploadMutation.mutate()} disabled={uploadMutation.isPending}>
              <FileUp size={15} /> 提交资料 ({uploadedRefs.length})
            </button>
            {textbook && (
              <button type="button" className="button primary" onClick={() => intakeMutation.mutate()} disabled={intakeMutation.isPending}>
                生成一次性导入问卷
              </button>
            )}
          </div>

          {(normIssuesQuery.data?.length ?? 0) > 0 && (
            <div className="norm-issues-box">
              <strong>资料整理与存疑回查</strong>
              {normIssuesQuery.data!.map((issue) => (
                <div key={issue.id} className="norm-issue-row">
                  <span>{issue.message_md}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Textbook One-Time Intake Questionnaire */}
      {textbook && intake && (
        <section className="prep-card intake-card">
          <h2>3. 一次性导入问卷（不产生学习记录，可跳过或改写）</h2>
          <p>{intake.summary_md}</p>
          {intake.questions.map((q) => (
            <div key={q.id} className="intake-question">
              <strong>{q.question_md}</strong>
              <small>{q.reason_md}</small>
              <div className="intake-options">
                {q.options.map((opt) => (
                  <label key={opt.id} className={`intake-opt ${intakeAnswers[q.id] === opt.id ? 'selected' : ''}`}>
                    <input
                      type="radio"
                      name={q.id}
                      checked={intakeAnswers[q.id] === opt.id}
                      onChange={() => setIntakeAnswers((prev) => ({ ...prev, [q.id]: opt.id }))}
                    />
                    <div>
                      <strong>{opt.title_md}</strong>
                      <p>{opt.reason_md}</p>
                      <small>
                        {opt.focus_md} · {opt.defer_md}
                      </small>
                    </div>
                  </label>
                ))}
              </div>
            </div>
          ))}
          <button type="button" className="button primary" onClick={() => planMutation.mutate()} disabled={planMutation.isPending}>
            <Check size={15} /> 确认问卷并开始后台编排
          </button>
        </section>
      )}

      {/* Goal Mode: Study Checklist (<7 days) OR Milestone + Candidates */}
      {!textbook && checklist && (
        <section className="prep-card">
          <h2>限时优先学习清单（不足 7 天）</h2>
          <p>{checklist.note_md}</p>
          <ul className="checklist-items">
            {checklist.items.map((item) => (
              <li key={item.id}>
                <strong>{item.title}</strong>
                <span>{item.reason_md}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {!textbook && (activeMilestone || candidates.length > 0) && (
        <div className="prep-grid">
          {activeMilestone && (
            <section className="prep-card milestone-card">
              <span className="reading-kicker">ACTIVE MILESTONE · v{activeMilestone.revision}</span>
              <h2>当前里程碑</h2>
              <p className="milestone-outcome">{activeMilestone.outcome}</p>
              <button
                type="button"
                className="button primary"
                disabled={milestoneAchievedMutation.isPending}
                onClick={() => milestoneAchievedMutation.mutate({ id: activeMilestone.id, rev: activeMilestone.revision })}
              >
                <CheckCircle2 size={15} /> 确认达成并立下一项里程碑
              </button>
              {achievedMilestones.length > 0 && (
                <div className="achieved-list">
                  <small>已达成 {achievedMilestones.length} 项历史里程碑</small>
                </div>
              )}
            </section>
          )}

          <section className="prep-card">
            <h2>可采纳候选节点（{candidates.filter((c) => c.status === 'proposed').length} 个待选）</h2>
            <div className="candidate-cards-stack">
              {candidates.map((cand) => (
                <div key={cand.id} className={`candidate-card status-${cand.status}`}>
                  <div className="candidate-head">
                    <span className="suggestion-tag">建议</span>
                    <strong>{cand.preparation.title}</strong>
                    <span className="cand-status">{cand.status === 'adopted' ? '已采纳' : cand.status === 'dismissed' ? '已忽略' : '待决定'}</span>
                  </div>
                  <p>{cand.reason_md}</p>
                  {cand.status === 'proposed' && (
                    <div className="prep-actions-row">
                      <button type="button" className="button primary compact" onClick={() => adoptMutation.mutate(cand.id)}>
                        <Plus size={14} /> 采纳到学习图
                      </button>
                      <button type="button" className="button ghost compact" onClick={() => dismissMutation.mutate(cand.id)}>
                        暂不采纳
                      </button>
                    </div>
                  )}
                  {cand.status === 'adopted' && activeGraphId && (
                    <Link to={`/workspace/${activeGraphId}?node=${cand.adopted_node_id ?? ''}`} className="micro-btn">
                      去该节点学习 <ArrowRight size={12} />
                    </Link>
                  )}
                </div>
              ))}
            </div>
          </section>
        </div>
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
