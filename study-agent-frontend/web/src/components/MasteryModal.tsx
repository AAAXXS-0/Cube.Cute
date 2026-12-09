import { AlertTriangle, Award, CheckCircle2, Link2, X } from 'lucide-react';
import type { GraphMasterySummary, MasteryLevel, Ref } from '@/types';

const LEVEL_LABEL: Record<MasteryLevel, string> = {
  unassessed: '未评估',
  emerging: '初步掌握 / 存疑',
  proficient: '基本掌握',
  mastered: '独立掌握',
};

export function MasteryModal({
  mastery,
  onClose,
  onOpenRef,
}: {
  mastery: GraphMasterySummary;
  onClose: () => void;
  onOpenRef: (ref: Ref) => void;
}) {
  return (
    <div className="dialog-layer" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="mastery-dialog" role="dialog" aria-modal="true" aria-labelledby="mastery-dialog-title">
        <div className="dialog-head">
          <div>
            <span className="reading-kicker">DETERMINISTIC MASTERY</span>
            <h2 id="mastery-dialog-title">
              <Award size={20} /> 掌握度与目标证据清单
            </h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="mastery-overview-bar">
          <div>
            <strong>{Math.round(mastery.overall_score * 100)}%</strong>
            <span>总体掌握度</span>
          </div>
          <div>
            <strong>
              已验证 {mastery.assessed_count} / {mastery.total_count} 个目标
            </strong>
            <span>with_hint 权重恒为 0；中/高级未解决误解封顶 40%</span>
          </div>
        </div>

        <div className="mastery-nodes-list">
          {mastery.nodes.map((node) => (
            <div key={node.node_id} className="mastery-node-card">
              <div className="mastery-node-head">
                <strong>{node.node_title}</strong>
                <span className={`mastery-pill level-${node.level}`}>
                  {LEVEL_LABEL[node.level]} · {Math.round(node.score * 100)}%（已验证 {node.assessed_count}/{node.total_count}）
                </span>
              </div>
              <ul className="mastery-objectives">
                {node.objectives.map((obj) => (
                  <li key={obj.objective_id} className="mastery-objective-row">
                    <div className="obj-top">
                      <span>{obj.objective_text}</span>
                      <span className={`mastery-pill level-${obj.level}`}>
                        {LEVEL_LABEL[obj.level]} {Math.round(obj.score * 100)}%
                      </span>
                    </div>
                    {obj.has_unresolved_gap && (
                      <div className="obj-gap-warn">
                        <AlertTriangle size={13} /> 存在未解决的中/高级误解，掌握分已封顶 40%
                      </div>
                    )}
                    {obj.evidences.length > 0 && (
                      <div className="obj-evidences">
                        {obj.evidences.map((ev) => (
                          <div key={ev.id} className="evidence-chip">
                            <CheckCircle2 size={12} />
                            <span>
                              {ev.independence} · {ev.demonstrated}：{ev.assessment_md}
                            </span>
                            <button type="button" className="micro-btn" onClick={() => onOpenRef(ev.record_ref)}>
                              <Link2 size={11} /> 原记录
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
