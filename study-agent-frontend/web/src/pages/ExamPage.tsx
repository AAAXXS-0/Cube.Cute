import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  Clock,
  Flag,
  Lock,
  Send,
  ShieldAlert,
} from 'lucide-react';
import { Link, useParams } from 'react-router-dom';
import { studyApi } from '@/api';
import { Markdown } from '@/components/Markdown';
import { StudyEditorSlot } from '@/components/StudyEditorSlot';

function formatCountdown(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export function ExamPage() {
  const { graphId = 'g_network', nodeId = 'node_e' } = useParams();
  const queryClient = useQueryClient();

  const [attemptId, setAttemptId] = useState<string | undefined>();
  const [confirmStartOpen, setConfirmStartOpen] = useState(false);
  const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
  const [localAnswers, setLocalAnswers] = useState<Record<string, string>>({});
  const [reportItemId, setReportItemId] = useState<string | null>(null);
  const [reportText, setReportText] = useState('');
  const [rulesQuestion, setRulesQuestion] = useState('');
  const [reviewQuestion, setReviewQuestion] = useState('');
  const [reviewReply, setReviewReply] = useState<{ reply_md: string; followup_prompt_md?: string } | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  const [toast, setToast] = useState('');

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(''), 3200);
    return () => window.clearTimeout(t);
  }, [toast]);

  const workspaceQuery = useQuery({
    queryKey: ['workspace', graphId, nodeId],
    queryFn: () => studyApi.getWorkspace(graphId, nodeId),
  });

  const previewQuery = useQuery({
    queryKey: ['exam-preview', nodeId],
    queryFn: () => studyApi.getExamPreview(nodeId),
  });

  useEffect(() => {
    if (previewQuery.data?.active_attempt_id && !attemptId) {
      setAttemptId(previewQuery.data.active_attempt_id);
    }
  }, [previewQuery.data?.active_attempt_id, attemptId]);

  const attemptQuery = useQuery({
    queryKey: ['exam-attempt', attemptId],
    queryFn: () => studyApi.getAttempt(attemptId!),
    enabled: Boolean(attemptId),
  });

  const attempt = attemptQuery.data;

  // Calibrated countdown from server_time & deadline_at
  useEffect(() => {
    if (!attempt || attempt.status !== 'active') return;
    const serverOffset = new Date(attempt.server_time).getTime() - Date.now();
    const update = () => {
      const now = Date.now() + serverOffset;
      const diff = (new Date(attempt.deadline_at).getTime() - now) / 1000;
      setRemainingSeconds(Math.max(0, diff));
      if (diff <= 0) {
        void queryClient.invalidateQueries({ queryKey: ['exam-attempt', attempt.id] });
      }
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [attempt, queryClient]);

  const startMutation = useMutation({
    mutationFn: () =>
      studyApi.startExam(nodeId, previewQuery.data!.preview_revision, workspaceQuery.data!.focus.revision),
    onSuccess: async ({ attempt: started }) => {
      setConfirmStartOpen(false);
      setAttemptId(started.id);
      await queryClient.invalidateQueries({ queryKey: ['workspace'] });
    },
  });

  const saveAnswerMutation = useMutation({
    mutationFn: ({ itemId, bodyMd }: { itemId: string; bodyMd: string }) => {
      const baseRev = attempt?.answers[itemId]?.revision ?? 0;
      return studyApi.saveExamAnswer(attempt!.id, itemId, bodyMd, baseRev);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['exam-attempt', attemptId] });
      setToast('本题作答已保存。');
    },
  });

  const reportMutation = useMutation({
    mutationFn: ({ itemId, concern }: { itemId: string; concern: string }) =>
      studyApi.reportExamItem(attempt!.id, itemId, concern),
    onSuccess: async () => {
      setReportItemId(null);
      setReportText('');
      await queryClient.invalidateQueries({ queryKey: ['exam-attempt', attemptId] });
      setToast('已插队复核该题并发布勘误更新，你的已作答内容已保留。');
    },
  });

  const rulesMutation = useMutation({
    mutationFn: () => studyApi.askExamRules(attempt!.id, rulesQuestion),
    onSuccess: async () => {
      setRulesQuestion('');
      await queryClient.invalidateQueries({ queryKey: ['exam-attempt', attemptId] });
    },
  });

  const submitMutation = useMutation({
    mutationFn: () => studyApi.submitExam(attempt!.id),
    onSuccess: async () => {
      setConfirmSubmitOpen(false);
      await queryClient.invalidateQueries({ queryKey: ['exam-attempt', attemptId] });
      await queryClient.invalidateQueries({ queryKey: ['workspace'] });
      setToast('已交卷，进入考后复盘。');
    },
  });

  const reviewMutation = useMutation({
    mutationFn: () =>
      studyApi.submitExamReview(attempt!.id, workspaceQuery.data!.focus.revision, reviewQuestion),
    onSuccess: (data) => {
      setReviewQuestion('');
      setReviewReply(data);
    },
  });

  if (previewQuery.isPending) {
    return (
      <main className="workspace-loading">
        <span className="spinner" />
        <p>正在加载自测信息…</p>
      </main>
    );
  }

  const preview = previewQuery.data;
  if (!preview) {
    return (
      <main className="workspace-loading">
        <h1>未找到自测节点</h1>
        <Link to={`/workspace/${graphId}`} className="button primary">
          返回工作台
        </Link>
      </main>
    );
  }

  return (
    <main className="exam-page page-enter">
      <header className="exam-topbar">
        <div className="exam-topbar-left">
          {(!attempt || attempt.status !== 'active') && (
            <Link to={`/workspace/${graphId}`} className="back-link">
              <ArrowLeft size={16} /> 返回工作台
            </Link>
          )}
          <h1>{preview.title}</h1>
        </div>
        {attempt && attempt.status === 'active' && (
          <div className="exam-topbar-right">
            <span className="focus-lock-pill">
              <Lock size={14} /> 焦点已锁定本场
            </span>
            <span className={`countdown-pill ${remainingSeconds < 60 ? 'urgent' : ''}`}>
              <Clock size={15} /> {formatCountdown(remainingSeconds)}
            </span>
            <button type="button" className="button primary compact" onClick={() => setConfirmSubmitOpen(true)}>
              交卷
            </button>
          </div>
        )}
      </header>

      {/* Phase 1: Preview */}
      {!attempt && (
        <section className="exam-preview-card">
          <span className="reading-kicker">EXAM PREVIEW · REV {preview.preview_revision}</span>
          <h2>考前须知（试题已隐藏）</h2>
          <div className="exam-meta-grid">
            <div>
              <small>考试时长</small>
              <strong>{Math.round(preview.duration_seconds / 60)} 分钟（连续计时）</strong>
            </div>
            <div>
              <small>开闭卷条件</small>
              <strong>{preview.allowed_materials.length ? '允许指定资料' : '闭卷'}</strong>
            </div>
          </div>
          <p className="exam-rules-box">{preview.rules_md}</p>
          <div className="exam-objectives-box">
            <strong>考查目标</strong>
            <ul>
              {preview.objectives.map((o) => (
                <li key={o.id}>{o.text}</li>
              ))}
            </ul>
          </div>
          <button type="button" className="button primary" onClick={() => setConfirmStartOpen(true)}>
            准备好了，进入确认
          </button>
        </section>
      )}

      {/* Phase 2: Active Exam */}
      {attempt && attempt.status === 'active' && (
        <div className="exam-active-grid">
          <div className="exam-items-col">
            {attempt.items.map((item, idx) => {
              const savedAns = attempt.answers[item.id];
              const currentText = localAnswers[item.id] ?? savedAns?.body_md ?? '';
              return (
                <section key={item.id} className="exam-item-card">
                  <div className="exam-item-head">
                    <strong>
                      第 {idx + 1} 题 · v{item.revision}
                    </strong>
                    <div className="exam-item-actions">
                      <span className="save-state">
                        {savedAns ? `已保存 v${savedAns.revision}` : '未保存'}
                      </span>
                      <button
                        type="button"
                        className="micro-btn"
                        onClick={() => {
                          setReportItemId(item.id);
                          setReportText('');
                        }}
                      >
                        <Flag size={12} /> 报告错题/歧义
                      </button>
                    </div>
                  </div>

                  <div className="exam-prompt">
                    <Markdown>{item.prompt_md}</Markdown>
                  </div>

                  {item.erratum && (
                    <div className="erratum-banner">
                      <AlertTriangle size={15} />
                      <div>
                        <strong>题面勘误（v{item.erratum.revision}）</strong>
                        <p>{item.erratum.message_md}</p>
                      </div>
                    </div>
                  )}

                  <StudyEditorSlot
                    mode="exam"
                    markdown={currentText}
                    placeholder="在此输入你的解答（自测模式仅保留纯本地 Markdown 与公式快捷键，已禁用 AI 续写与审查）"
                    onChange={(md) => setLocalAnswers((prev) => ({ ...prev, [item.id]: md }))}
                    onBlur={(md) => {
                      setLocalAnswers((prev) => ({ ...prev, [item.id]: md }));
                    }}
                  />

                  <div className="exam-item-footer">
                    <button
                      type="button"
                      className="button secondary compact"
                      disabled={saveAnswerMutation.isPending}
                      onClick={() => saveAnswerMutation.mutate({ itemId: item.id, bodyMd: currentText })}
                    >
                      <Check size={14} /> 保存本题作答
                    </button>
                  </div>
                </section>
              );
            })}
          </div>

          <aside className="exam-rules-sidebar">
            <h3>
              <ShieldAlert size={16} /> 考中规则问答
            </h3>
            <p className="rules-note">仅回答规则与题面确认；求助解题思路只返回鼓励与规则说明。</p>
            <div className="rules-qa-list">
              {(attempt.rules_qa ?? []).map((qa) => (
                <div key={qa.id} className="rules-qa-item">
                  <strong>问：{qa.question_md}</strong>
                  <p>{qa.reply_md}</p>
                </div>
              ))}
            </div>
            <div className="rules-composer">
              <textarea
                rows={2}
                value={rulesQuestion}
                placeholder="询问考试规则…"
                onChange={(e) => setRulesQuestion(e.target.value)}
              />
              <button
                type="button"
                className="button secondary compact"
                disabled={!rulesQuestion.trim() || rulesMutation.isPending}
                onClick={() => rulesMutation.mutate()}
              >
                <Send size={13} /> 发送规则问题
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Phase 3: Post-Exam Review */}
      {attempt && attempt.status !== 'active' && (
        <div className="exam-review-layout">
          <div className="review-banner">
            <strong>{attempt.status === 'expired' ? '考试已到时自动冻结交卷' : '已正式交卷'}</strong>
            <span>原提交答卷已冻结保留，可逐题查看解析或回到相关知识节点。</span>
          </div>

          {attempt.items.map((item, idx) => (
            <section key={item.id} className="exam-item-card review-mode">
              <strong>第 {idx + 1} 题</strong>
              <Markdown>{item.prompt_md}</Markdown>
              <div className="submitted-answer-box">
                <small>你的提交答卷（v{attempt.answers[item.id]?.revision ?? 0}）</small>
                <p>{attempt.answers[item.id]?.body_md || '（未作答）'}</p>
              </div>
              {item.explanation_md && (
                <div className="explanation-box">
                  <small>参考讲解</small>
                  <Markdown>{item.explanation_md}</Markdown>
                </div>
              )}
            </section>
          ))}

          <section className="prep-card">
            <h3>考后讲题与复测</h3>
            {reviewReply && (
              <div className="review-reply-box">
                <p>{reviewReply.reply_md}</p>
                {reviewReply.followup_prompt_md && (
                  <div className="followup-box">
                    <strong>{reviewReply.followup_prompt_md}</strong>
                  </div>
                )}
              </div>
            )}
            <div className="prep-row">
              <input
                value={reviewQuestion}
                placeholder="针对错题向 Teacher 追问，或请求一道变式短题…"
                onChange={(e) => setReviewQuestion(e.target.value)}
              />
              <button
                type="button"
                className="button primary compact"
                disabled={reviewMutation.isPending}
                onClick={() => reviewMutation.mutate()}
              >
                发起考后复盘提问
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Confirm Start Dialog */}
      {confirmStartOpen && (
        <div className="dialog-layer">
          <section className="branch-dialog" role="dialog" aria-modal="true">
            <h2>确认开始计时？</h2>
            <p>点击「开始计时」后将立即解锁试题、锁定当前焦点并开始 {Math.round(preview.duration_seconds / 60)} 分钟连续倒计时。</p>
            <div className="dialog-actions">
              <button type="button" className="button ghost" onClick={() => setConfirmStartOpen(false)}>
                再看看
              </button>
              <button type="button" className="button primary" onClick={() => startMutation.mutate()} disabled={startMutation.isPending}>
                开始计时
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Confirm Submit Dialog */}
      {confirmSubmitOpen && (
        <div className="dialog-layer">
          <section className="branch-dialog" role="dialog" aria-modal="true">
            <h2>确认提前交卷？</h2>
            <p>交卷后将冻结当前所有已保存的作答并进入考后复盘。</p>
            <div className="dialog-actions">
              <button type="button" className="button ghost" onClick={() => setConfirmSubmitOpen(false)}>
                继续作答
              </button>
              <button type="button" className="button primary" onClick={() => submitMutation.mutate()} disabled={submitMutation.isPending}>
                确认交卷
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Report Item Dialog */}
      {reportItemId && (
        <div className="dialog-layer">
          <section className="branch-dialog" role="dialog" aria-modal="true">
            <h2>报告疑似错题或歧义</h2>
            <p>系统将把该题插队至后台验题队列最前，已写答案不会丢失。</p>
            <textarea
              rows={3}
              value={reportText}
              placeholder="请简述题干条件缺失或歧义之处…"
              onChange={(e) => setReportText(e.target.value)}
            />
            <div className="dialog-actions">
              <button type="button" className="button ghost" onClick={() => setReportItemId(null)}>
                取消
              </button>
              <button
                type="button"
                className="button primary"
                disabled={!reportText.trim() || reportMutation.isPending}
                onClick={() => reportMutation.mutate({ itemId: reportItemId, concern: reportText })}
              >
                提交报告
              </button>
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
