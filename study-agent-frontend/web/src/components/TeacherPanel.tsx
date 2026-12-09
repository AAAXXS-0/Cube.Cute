import type { FormEvent } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  GitBranch,
  Link2,
  MessageCircle,
  PenLine,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import type { BoardSelection, FeedbackItem, RecordKind, Ref, StudyNode, StudyRecord, Workspace } from '@/types';
import { Markdown } from './Markdown';

interface TeacherPanelProps {
  focusNode: StudyNode;
  viewedNode: StudyNode;
  nodes: StudyNode[];
  records: StudyRecord[];
  activeHints: Workspace['active_hints'];
  questionDraft: { value: string; setValue: (v: string) => void; saved: boolean };
  pendingSelection: BoardSelection | null;
  isAsking: boolean;
  onClearSelection: () => void;
  onSubmitQuestion: (e: FormEvent) => void;
  onPickClarification: (optionId: string, preciseMd: string) => void;
  onOpenRef: (ref: Ref) => void;
  onHoverCard?: (cardId: string | null) => void;
  onReturnToMainline?: () => void;
  onForkNewGraph?: () => void;
}

function refLabel(ref: Ref, nodes: StudyNode[]) {
  if (ref.kind === 'source') return ref.locator?.section ?? `教材 ${ref.id}`;
  if (ref.kind === 'node') return nodes.find((node) => node.id === ref.id)?.title ?? `节点 ${ref.id}`;
  if (ref.kind === 'record') return `原记录 ${ref.id.replace(/^rec_/, '')}`;
  if (ref.kind === 'board') return `黑板快照 v${ref.revision}`;
  return `${ref.kind} ${ref.id}`;
}

function FeedbackCard({
  item,
  nodes,
  onOpenRef,
  onHoverCard,
}: {
  item: FeedbackItem;
  nodes: StudyNode[];
  onOpenRef: (ref: Ref) => void;
  onHoverCard?: (cardId: string | null) => void;
}) {
  const categoryLabel: Record<FeedbackItem['category'], string> = {
    error: '理解偏差',
    misunderstanding: '概念误解',
    supplement: '可补充',
    insufficient_basis: '还缺什么',
  };

  return (
    <div
      className={`feedback-item-card cat-${item.category} sev-${item.severity} ${item.resolved ? 'is-resolved' : ''}`}
      onMouseEnter={() => item.target_card_id && onHoverCard?.(item.target_card_id)}
      onMouseLeave={() => onHoverCard?.(null)}
    >
      <div className="feedback-item-head">
        <span className="fb-badge">{categoryLabel[item.category]}</span>
        {item.category !== 'insufficient_basis' && <span className="fb-sev">{item.severity}</span>}
        {item.resolved && (
          <span className="fb-resolved">
            <CheckCircle2 size={12} /> 已修正
          </span>
        )}
      </div>
      {!item.resolved && (
        <>
          {item.anchor_quote && <blockquote className="fb-quote">「{item.anchor_quote}」</blockquote>}
          <p className="fb-hint">{item.hint_md}</p>
          {item.refs.length > 0 && (
            <div className="reference-links">
              {item.refs.map((r) => (
                <button key={`${r.kind}-${r.id}-${r.revision}`} type="button" onClick={() => onOpenRef(r)}>
                  <Link2 size={11} />
                  {refLabel(r, nodes)}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function TeacherPanel({
  focusNode,
  viewedNode,
  nodes,
  records,
  activeHints = [],
  questionDraft,
  pendingSelection,
  isAsking,
  onClearSelection,
  onSubmitQuestion,
  onPickClarification,
  onOpenRef,
  onHoverCard,
  onReturnToMainline,
  onForkNewGraph,
}: TeacherPanelProps) {
  const isBrowsingElsewhere = viewedNode.id !== focusNode.id;

  const label: Record<RecordKind, string> = {
    note: '学习笔记',
    question: '你的问题',
    answer: 'Teacher',
    explanation: '完整表达',
    exercise: '练习',
    feedback: '理解反馈',
    branch_summary: '支线成果',
    merge_summary: '整理',
    exam_review: '复盘',
    imported: '导入资料',
    visual_aid: '图示',
  };

  return (
    <div className="teacher-tab-body">
      {activeHints.length > 0 && (
        <div className="active-hint-stream" aria-label="主动提示流">
          {activeHints.map((hint) => (
            <div key={hint.id} className="active-hint-card">
              <div className="hint-title">
                <AlertCircle size={14} /> <strong>{hint.title}</strong>
              </div>
              <p>{hint.body_md}</p>
              <div className="hint-actions">
                {onReturnToMainline && (
                  <button type="button" className="micro-btn" onClick={onReturnToMainline}>
                    先回主线
                  </button>
                )}
                {onForkNewGraph && (
                  <button type="button" className="micro-btn" onClick={onForkNewGraph}>
                    <GitBranch size={12} /> 另开学习树
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="records-scroll">
        {records.length === 0 ? (
          <div className="timeline-empty">
            <MessageCircle size={25} />
            <strong>从你的第一个问题开始</strong>
            <p>浏览其他节点不会移动学习焦点。你的提问、黑板表达和 Teacher 回复都会留在这里。</p>
          </div>
        ) : (
          <div className="record-timeline">
            {records.map((record) => {
              const isAnswer = record.kind === 'answer';
              return (
                <article key={`${record.id}-${record.revision}`} className={`record-item ${isAnswer ? 'teacher-record' : ''}`}>
                  <div className={`record-avatar ${isAnswer ? 'teacher' : ''}`}>
                    {isAnswer ? <Sparkles size={15} /> : <PenLine size={14} />}
                  </div>
                  <div className="record-body">
                    <div className="record-meta">
                      <strong>{label[record.kind]}</strong>
                      <span>{new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(new Date(record.created_at))}</span>
                      <span>v{record.revision}</span>
                    </div>
                    <Markdown>{record.body_md}</Markdown>

                    {record.visual_aid && (
                      <div className="record-visual-aid">
                        {record.visual_aid.format === 'svg' && (
                          <div dangerouslySetInnerHTML={{ __html: record.visual_aid.content }} />
                        )}
                        {record.visual_aid.format === 'html_sandbox' && (
                          <iframe sandbox="allow-scripts" title={record.visual_aid.title} srcDoc={record.visual_aid.content} className="visual-sandbox-frame" />
                        )}
                        <p className="visual-caption">{record.visual_aid.caption_md}</p>
                      </div>
                    )}

                    {record.clarification_options && record.clarification_options.length > 0 && (
                      <div className="clarification-list">
                        {record.clarification_options.map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            className="clarification-option-btn"
                            onClick={() => onPickClarification(opt.id, opt.precise_md)}
                          >
                            <strong>{opt.label}</strong>
                            <span>{opt.precise_md}</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {record.feedback_items && record.feedback_items.length > 0 && (
                      <div className="feedback-items-stack">
                        {record.feedback_items.map((fb) => (
                          <FeedbackCard key={fb.id} item={fb} nodes={nodes} onOpenRef={onOpenRef} onHoverCard={onHoverCard} />
                        ))}
                      </div>
                    )}

                    {record.keeper_delegations && record.keeper_delegations.length > 0 && (
                      <div className="delegation-pill">已转交 Keeper 后台处理（见 Keeper 玻璃房）</div>
                    )}

                    {record.refs.length > 0 && (
                      <div className="reference-links" aria-label="本条记录的引用">
                        {record.refs.map((ref) => (
                          <button
                            key={`${ref.kind}-${ref.id}-${ref.revision}-${ref.locator?.section ?? ''}`}
                            type="button"
                            onClick={() => onOpenRef(ref)}
                          >
                            <Link2 size={12} />
                            {refLabel(ref, nodes)}
                            <span>v{ref.revision}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>

      <form className="question-composer" onSubmit={onSubmitQuestion}>
        {pendingSelection && (
          <div className="selection-badge">
            <span>已圈选黑板区域（{pendingSelection.card_ids.length} 张卡片）</span>
            <button type="button" onClick={onClearSelection} aria-label="取消圈选">
              <X size={13} />
            </button>
          </div>
        )}
        {isBrowsingElsewhere && (
          <div className="question-context">
            <span>
              提问记在 <strong>{focusNode.title}</strong>
            </span>
            <button
              type="button"
              onClick={() => viewedNode.source_refs[0] && onOpenRef(viewedNode.source_refs[0])}
            >
              <Link2 size={12} />
              引用 {viewedNode.title}
            </button>
          </div>
        )}
        <textarea
          aria-label="向 Teacher 提问"
          value={questionDraft.value}
          onChange={(event) => questionDraft.setValue(event.target.value)}
          placeholder={
            isBrowsingElsewhere
              ? `就「${viewedNode.title}」问一点什么…`
              : '向 Teacher 提问，或说「帮我让 Keeper 把刚整理的笔记合到上一节」…'
          }
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
              event.preventDefault();
              if (questionDraft.value.trim()) {
                onSubmitQuestion(event as unknown as FormEvent);
              }
            }
          }}
        />
        <div className="composer-footer">
          <span>{questionDraft.saved ? '草稿已保留' : '保存中'} · Ctrl ↵</span>
          <button
            className="send-button"
            type="submit"
            aria-label="发送问题"
            disabled={isAsking || !questionDraft.value.trim()}
          >
            {isAsking ? <span className="spinner" /> : <Send size={17} />}
          </button>
        </div>
      </form>
    </div>
  );
}
