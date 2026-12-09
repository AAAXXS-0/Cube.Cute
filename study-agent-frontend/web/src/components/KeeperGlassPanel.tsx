import { Activity, AlertTriangle, EyeOff, GitMerge, Link2, Sparkles, Undo2 } from 'lucide-react';
import type {
  BranchConflict,
  ImpactTrace,
  KeeperActivityItem,
  NormalizationIssue,
  RecurringMisconception,
  Ref,
  RelatedHint,
} from '@/types';

interface KeeperGlassPanelProps {
  activities: KeeperActivityItem[];
  relatedHints: RelatedHint[];
  misconceptions: RecurringMisconception[];
  conflicts: BranchConflict[];
  impacts: ImpactTrace[];
  normalizationIssues: NormalizationIssue[];
  onOpenRef: (ref: Ref) => void;
  onDismissItem: (id: string) => void;
}

export function KeeperGlassPanel({
  activities,
  relatedHints,
  misconceptions,
  conflicts,
  impacts,
  normalizationIssues,
  onOpenRef,
  onDismissItem,
}: KeeperGlassPanelProps) {
  const visibleRelated = relatedHints.filter((h) => h.status !== 'dismissed');
  const visibleMisconceptions = misconceptions.filter((m) => m.status !== 'dismissed');
  const visibleConflicts = conflicts.filter((c) => c.status !== 'dismissed');
  const visibleImpacts = impacts.filter((i) => i.status !== 'dismissed');

  return (
    <div className="keeper-glass-panel" aria-label="Keeper 透明玻璃房">
      <div className="keeper-glass-banner">
        <Activity size={15} />
        <div>
          <strong>Keeper 后台状态（只读看板）</strong>
          <span>如需吩咐 Keeper 整理或屏蔽关联，请直接在 Teacher 对话框说明。</span>
        </div>
      </div>

      <section className="keeper-section">
        <h3>近期工作动态</h3>
        {activities.length === 0 ? (
          <p className="keeper-empty">暂无后台整理动态。</p>
        ) : (
          <div className="keeper-list">
            {activities.map((item) => (
              <div key={item.id} className="keeper-card activity-card-item">
                <div className="keeper-card-head">
                  <span className={`status-dot ${item.status}`} />
                  <small>{item.status === 'running' ? '进行中' : '已完成'}</small>
                  <small>{new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit' }).format(new Date(item.created_at))}</small>
                </div>
                <p>{item.summary_text}</p>
                {item.refs && item.refs.length > 0 && (
                  <button type="button" className="micro-btn" onClick={() => onOpenRef(item.refs![0])}>
                    <Link2 size={12} /> 查看记录
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {visibleRelated.length > 0 && (
        <section className="keeper-section">
          <h3>跨课程关联提示</h3>
          <div className="keeper-list">
            {visibleRelated.map((hint) => (
              <div key={hint.hint_id} className={`keeper-card ${hint.status === 'retracted' ? 'is-retracted' : ''}`}>
                <div className="keeper-card-head">
                  <Sparkles size={13} />
                  <strong>{hint.relation_kind}</strong>
                  {hint.status === 'retracted' && <span className="retracted-tag">已撤回</span>}
                  <button type="button" className="icon-tiny" onClick={() => onDismissItem(hint.hint_id)} title="忽略">
                    <EyeOff size={12} />
                  </button>
                </div>
                <p>{hint.reason_md}</p>
                {hint.status === 'retracted' && hint.correction_md && (
                  <div className="correction-box">
                    <Undo2 size={12} />
                    <span>{hint.correction_md}</span>
                  </div>
                )}
                {hint.source_refs[0] && (
                  <button type="button" className="micro-btn" onClick={() => onOpenRef(hint.source_refs[0])}>
                    <Link2 size={12} /> 查看原件
                  </button>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {visibleMisconceptions.length > 0 && (
        <section className="keeper-section">
          <h3>重复误解证据链</h3>
          <div className="keeper-list">
            {visibleMisconceptions.map((m) => (
              <div key={m.id} className="keeper-card">
                <div className="keeper-card-head">
                  <AlertTriangle size={13} />
                  <strong>{m.concept_md}</strong>
                  <button type="button" className="icon-tiny" onClick={() => onDismissItem(m.id)} title="关闭">
                    <EyeOff size={12} />
                  </button>
                </div>
                {m.occurrences.map((occ, i) => (
                  <div key={i} className="keeper-subrow">
                    <span>「{occ.anchor_quote}」({occ.severity})</span>
                    <button type="button" className="micro-btn" onClick={() => onOpenRef(occ.node_ref)}>
                      回看节点
                    </button>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {visibleConflicts.length > 0 && (
        <section className="keeper-section">
          <h3>跨分支说法冲突</h3>
          <div className="keeper-list">
            {visibleConflicts.map((c) => (
              <div key={c.id} className="keeper-card">
                <div className="keeper-card-head">
                  <GitMerge size={13} />
                  <strong>{c.concept_md}</strong>
                  <button type="button" className="icon-tiny" onClick={() => onDismissItem(c.id)} title="关闭">
                    <EyeOff size={12} />
                  </button>
                </div>
                {c.statements.map((st, i) => (
                  <div key={i} className="keeper-conflict-stmt">
                    <p>{st.excerpt_md}</p>
                    {st.applicable_condition_md && <small>适用条件：{st.applicable_condition_md}</small>}
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {visibleImpacts.length > 0 && (
        <section className="keeper-section">
          <h3>误解影响面追溯</h3>
          <div className="keeper-list">
            {visibleImpacts.map((imp) => (
              <div key={imp.id} className="keeper-card">
                <div className="keeper-card-head">
                  <strong>可能受影响的旧内容</strong>
                  <button type="button" className="icon-tiny" onClick={() => onDismissItem(imp.id)} title="关闭">
                    <EyeOff size={12} />
                  </button>
                </div>
                {imp.affected.map((aff, i) => (
                  <div key={i} className="keeper-subrow">
                    <span>{aff.reason_md}</span>
                    <button type="button" className="micro-btn" onClick={() => onOpenRef(aff.node_ref)}>
                      回看
                    </button>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </section>
      )}

      {normalizationIssues.length > 0 && (
        <section className="keeper-section">
          <h3>资料整理与合并记录</h3>
          <div className="keeper-list">
            {normalizationIssues.map((issue) => (
              <div key={issue.id} className="keeper-card">
                <p>{issue.message_md}</p>
                <button type="button" className="micro-btn" onClick={() => onOpenRef(issue.source_ref)}>
                  <Link2 size={12} /> 查看原件
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
