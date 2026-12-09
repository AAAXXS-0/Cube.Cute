import { useState } from 'react';
import { GitMerge, X } from 'lucide-react';
import type { MergeSubmitInput, Ref, StudyNode, StudyRecord } from '@/types';

export function MergeDialog({
  nodes,
  records,
  onClose,
  onSubmit,
  isSubmitting,
}: {
  nodes: StudyNode[];
  records: StudyRecord[];
  onClose: () => void;
  onSubmit: (input: MergeSubmitInput) => void;
  isSubmitting: boolean;
}) {
  const [selectedIds, setSelectedIds] = useState<string[]>(() => records.slice(0, 2).map((r) => r.id));
  const [destination, setDestination] = useState<'existing' | 'new'>('new');
  const [targetNodeId, setTargetNodeId] = useState(nodes[0]?.id ?? '');
  const [newTitle, setNewTitle] = useState('阶段整理汇总');

  const toggleId = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleSubmit = () => {
    const refs: Ref[] = selectedIds
      .map((id) => records.find((r) => r.id === id))
      .filter((r): r is StudyRecord => Boolean(r))
      .map((r) => ({ kind: 'record', id: r.id, revision: r.revision }));
    onSubmit({
      record_refs: refs,
      ...(destination === 'existing' ? { target_node_id: targetNodeId } : { new_title: newTitle }),
    });
  };

  return (
    <div className="dialog-layer" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="branch-dialog" role="dialog" aria-modal="true" aria-labelledby="merge-dialog-title">
        <div className="dialog-head">
          <h2 id="merge-dialog-title">
            <GitMerge size={18} /> 手动整理合并记录
          </h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>
        <p>选中的原始记录都会保留各自版本与出处，仅生成一份新的汇总记录。</p>

        <div className="merge-record-list">
          {records.length === 0 ? (
            <p className="keeper-empty">当前节点暂无学习记录，可以先保存几段笔记或问答后再整理。</p>
          ) : (
            records.map((r) => (
              <label key={r.id} className="merge-record-item">
                <input type="checkbox" checked={selectedIds.includes(r.id)} onChange={() => toggleId(r.id)} />
                <span>
                  <strong>
                    {r.kind} (v{r.revision})
                  </strong>
                  <small>{r.body_md.slice(0, 64)}</small>
                </span>
              </label>
            ))
          )}
        </div>

        <div className="merge-dest-group">
          <label>
            <input type="radio" checked={destination === 'new'} onChange={() => setDestination('new')} />
            新建阶段整理节点
          </label>
          <label>
            <input type="radio" checked={destination === 'existing'} onChange={() => setDestination('existing')} />
            整理到已有节点
          </label>
        </div>

        {destination === 'new' ? (
          <label>
            新整理节点标题
            <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} />
          </label>
        ) : (
          <label>
            选择目标节点
            <select value={targetNodeId} onChange={(e) => setTargetNodeId(e.target.value)}>
              {nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.title}
                </option>
              ))}
            </select>
          </label>
        )}

        <div className="dialog-actions">
          <button type="button" className="button ghost" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="button primary"
            disabled={isSubmitting || selectedIds.length === 0}
            onClick={handleSubmit}
          >
            {isSubmitting ? '正在整理…' : '生成整理汇总'}
          </button>
        </div>
      </section>
    </div>
  );
}
