import { useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import {
  ArrowRight,
  Eraser,
  Highlighter,
  Lasso,
  Link2,
  Maximize2,
  MousePointer,
  PenTool,
  Pin,
  Plus,
  StickyNote,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  BoardCard,
  BoardHintMode,
  BoardSelection,
  BoardStroke,
  FeedbackItem,
  NodeBoard,
  Ref,
} from '@/types';
import { Markdown } from './Markdown';
import { StudyEditorSlot } from './StudyEditorSlot';
import type { EditorHighlight, ExternalReferenceCandidate } from './StudyEditorSlot';

type CanvasTool = 'select' | 'pen' | 'connect' | 'lasso';

interface BlackboardCanvasProps {
  board: NodeBoard;
  boardHintMode: BoardHintMode;
  feedbackItems: FeedbackItem[];
  highlightedCardId?: string | null;
  onChangeBoard: (patch: {
    cards?: BoardCard[];
    connectors?: NodeBoard['connectors'];
    strokes?: BoardStroke[];
    floating_scratchpad?: NodeBoard['floating_scratchpad'];
  }) => void;
  onFinishCardExpression: (card: BoardCard, markdown: string) => void;
  onAskSelection: (selection: BoardSelection) => void;
  onOpenRef: (ref: Ref) => void;
  onHighlightClick?: (feedbackId: string) => void;
  externalReferences?: (keyword: string) => Promise<readonly ExternalReferenceCandidate[]>;
}

export function BlackboardCanvas({
  board,
  boardHintMode,
  feedbackItems,
  highlightedCardId,
  onChangeBoard,
  onFinishCardExpression,
  onAskSelection,
  onOpenRef,
  onHighlightClick,
  externalReferences,
}: BlackboardCanvasProps) {
  const [tool, setTool] = useState<CanvasTool>('select');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [connectFromId, setConnectFromId] = useState<string | null>(null);
  const [expandedStickyIds, setExpandedStickyIds] = useState<Record<string, boolean>>({});
  const [activeStroke, setActiveStroke] = useState<BoardStroke | null>(null);
  const [lassoRect, setLassoRect] = useState<{ startX: number; startY: number; x: number; y: number; width: number; height: number } | null>(null);

  const dragRef = useRef<{
    type: 'card' | 'pan';
    cardId?: string;
    startClientX: number;
    startClientY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);

  const toCanvasCoords = (clientX: number, clientY: number) => {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect) return { x: 0, y: 0 };
    return {
      x: (clientX - rect.left - pan.x) / zoom,
      y: (clientY - rect.top - pan.y) / zoom,
    };
  };

  const handleCanvasPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget && tool === 'select') return;
    if (tool === 'pen') {
      const pt = toCanvasCoords(e.clientX, e.clientY);
      setActiveStroke({ id: `stroke_${Date.now()}`, color: '#b45309', width: 2.5, points: [pt] });
      return;
    }
    if (tool === 'lasso') {
      const pt = toCanvasCoords(e.clientX, e.clientY);
      setLassoRect({ startX: pt.x, startY: pt.y, x: pt.x, y: pt.y, width: 0, height: 0 });
      return;
    }
    if (tool === 'select') {
      dragRef.current = {
        type: 'pan',
        startClientX: e.clientX,
        startClientY: e.clientY,
        origX: pan.x,
        origY: pan.y,
      };
    }
  };

  const handleCanvasPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (activeStroke && tool === 'pen') {
      const pt = toCanvasCoords(e.clientX, e.clientY);
      setActiveStroke((prev) => (prev ? { ...prev, points: [...prev.points, pt] } : null));
      return;
    }
    if (lassoRect && tool === 'lasso') {
      const pt = toCanvasCoords(e.clientX, e.clientY);
      setLassoRect({
        ...lassoRect,
        x: Math.min(lassoRect.startX, pt.x),
        y: Math.min(lassoRect.startY, pt.y),
        width: Math.abs(pt.x - lassoRect.startX),
        height: Math.abs(pt.y - lassoRect.startY),
      });
      return;
    }
    const drag = dragRef.current;
    if (!drag) return;
    const dx = e.clientX - drag.startClientX;
    const dy = e.clientY - drag.startClientY;
    if (drag.type === 'pan') {
      setPan({ x: drag.origX + dx, y: drag.origY + dy });
    } else if (drag.type === 'card' && drag.cardId) {
      const nextCards = board.cards.map((c) =>
        c.id === drag.cardId ? { ...c, x: Math.round(drag.origX + dx / zoom), y: Math.round(drag.origY + dy / zoom) } : c,
      );
      onChangeBoard({ cards: nextCards });
    }
  };

  const handleCanvasPointerUp = () => {
    if (activeStroke && tool === 'pen') {
      if (activeStroke.points.length > 1) {
        onChangeBoard({ strokes: [...board.strokes, activeStroke] });
      }
      setActiveStroke(null);
    }
    if (lassoRect && tool === 'lasso') {
      if (lassoRect.width > 16 && lassoRect.height > 16) {
        const hitCards = board.cards.filter(
          (c) =>
            c.x < lassoRect.x + lassoRect.width &&
            c.x + c.width > lassoRect.x &&
            c.y < lassoRect.y + lassoRect.height &&
            c.y + c.height > lassoRect.y,
        );
        onAskSelection({
          region: { x: Math.round(lassoRect.x), y: Math.round(lassoRect.y), width: Math.round(lassoRect.width), height: Math.round(lassoRect.height) },
          card_ids: hitCards.map((c) => c.id),
          include_floating_scratchpad: Boolean(board.floating_scratchpad?.open && board.floating_scratchpad.content_md.trim()),
        });
      }
      setLassoRect(null);
      setTool('select');
    }
    dragRef.current = null;
  };

  const addCard = (kind: BoardCard['kind']) => {
    const nextNo = `#${board.cards.length + 1}`;
    const newCard: BoardCard = {
      id: `card_${Date.now()}`,
      card_no: nextNo,
      kind,
      x: Math.round(80 - pan.x / zoom + (board.cards.length % 4) * 32),
      y: Math.round(120 - pan.y / zoom + (board.cards.length % 4) * 28),
      width: 340,
      height: 185,
      z_index: board.cards.length + 1,
      content_md: kind === 'scratchpad' ? '演算步骤：\n' : '',
      revision: 1,
    };
    onChangeBoard({ cards: [...board.cards, newCard] });
  };

  const removeCard = (cardId: string) => {
    onChangeBoard({
      cards: board.cards.filter((c) => c.id !== cardId),
      connectors: board.connectors.filter((conn) => conn.from_card_id !== cardId && conn.to_card_id !== cardId),
    });
  };

  const handleCardClickForConnect = (cardId: string) => {
    if (tool !== 'connect') return;
    if (!connectFromId) {
      setConnectFromId(cardId);
      return;
    }
    if (connectFromId !== cardId) {
      onChangeBoard({
        connectors: [
          ...board.connectors,
          { id: `conn_${Date.now()}`, from_card_id: connectFromId, to_card_id: cardId, label: '关联' },
        ],
      });
    }
    setConnectFromId(null);
    setTool('select');
  };

  const scratchpad = board.floating_scratchpad ?? { open: false, content_md: '', strokes: [] };

  const pinScratchpadToBoard = () => {
    if (!scratchpad.content_md.trim()) return;
    const newCard: BoardCard = {
      id: `card_sp_${Date.now()}`,
      card_no: `#${board.cards.length + 1}`,
      kind: 'scratchpad',
      x: 160,
      y: 260,
      width: 320,
      height: 170,
      z_index: board.cards.length + 1,
      content_md: scratchpad.content_md,
      revision: 1,
    };
    onChangeBoard({
      cards: [...board.cards, newCard],
      floating_scratchpad: { open: false, content_md: '', strokes: [] },
    });
  };

  const allStrokes = activeStroke ? [...board.strokes, activeStroke] : board.strokes;

  return (
    <div className="blackboard-wrapper">
      <div className="blackboard-toolbar" role="toolbar" aria-label="黑板工具栏">
        <div className="tool-group">
          <button type="button" className={`tool-btn ${tool === 'select' ? 'active' : ''}`} onClick={() => setTool('select')} title="选择与拖拽卡片">
            <MousePointer size={15} /> 选择
          </button>
          <button type="button" className={`tool-btn ${tool === 'pen' ? 'active' : ''}`} onClick={() => setTool('pen')} title="自由画笔涂画（不触发主动扫描）">
            <PenTool size={15} /> 画笔
          </button>
          <button type="button" className={`tool-btn ${tool === 'connect' ? 'active' : ''}`} onClick={() => { setTool('connect'); setConnectFromId(null); }} title="卡片连线">
            <ArrowRight size={15} /> 连线
          </button>
          <button type="button" className={`tool-btn ${tool === 'lasso' ? 'active' : ''}`} onClick={() => setTool('lasso')} title="套索圈选向 Teacher 提问">
            <Lasso size={15} /> 套索提问
          </button>
          {board.strokes.length > 0 && (
            <button type="button" className="tool-btn" onClick={() => onChangeBoard({ strokes: [] })} title="清除手写笔迹">
              <Eraser size={15} /> 清笔迹
            </button>
          )}
        </div>

        <div className="tool-group">
          <button type="button" className="tool-btn" onClick={() => addCard('markdown')}>
            <Plus size={15} /> 公式/笔记卡
          </button>
          <button type="button" className="tool-btn" onClick={() => addCard('scratchpad')}>
            <Plus size={15} /> 演算卡
          </button>
          <button
            type="button"
            className={`tool-btn ${scratchpad.open ? 'active' : ''}`}
            onClick={() => onChangeBoard({ floating_scratchpad: { ...scratchpad, open: !scratchpad.open } })}
          >
            <Highlighter size={15} /> 浮动演算纸
          </button>
        </div>

        <div className="tool-group zoom-group">
          <button type="button" className="tool-btn icon-only" onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))} aria-label="缩小黑板">
            <ZoomOut size={15} />
          </button>
          <span className="zoom-label">{Math.round(zoom * 100)}%</span>
          <button type="button" className="tool-btn icon-only" onClick={() => setZoom((z) => Math.min(2.0, Number((z + 0.15).toFixed(2))))} aria-label="放大黑板">
            <ZoomIn size={15} />
          </button>
          <button type="button" className="tool-btn icon-only" onClick={() => { setZoom(1); setPan({ x: 0, y: 0 }); }} aria-label="重置视图">
            <Maximize2 size={14} />
          </button>
        </div>
      </div>

      {tool === 'connect' && (
        <div className="canvas-hint-bar">
          {connectFromId ? '请点击目标卡片完成箭头连线' : '请点击起点卡片'}
        </div>
      )}
      {tool === 'lasso' && (
        <div className="canvas-hint-bar">在黑板上拖动框选区域与卡片，松开后直接向 Teacher 提问</div>
      )}

      <div
        ref={canvasRef}
        className={`blackboard-canvas tool-${tool}`}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerUp}
      >
        <div className="blackboard-viewport" style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: '0 0' }}>
          {/* Connector Arrows SVG */}
          <svg className="board-connectors-layer" width="2400" height="1600">
            <defs>
              <marker id="board-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
                <path d="M0,0 L8,4 L0,8 Z" fill="#64748b" />
              </marker>
            </defs>
            {board.connectors.map((conn) => {
              const from = board.cards.find((c) => c.id === conn.from_card_id);
              const to = board.cards.find((c) => c.id === conn.to_card_id);
              if (!from || !to) return null;
              const x1 = from.x + from.width / 2;
              const y1 = from.y + from.height / 2;
              const x2 = to.x + to.width / 2;
              const y2 = to.y + to.height / 2;
              return (
                <g key={conn.id}>
                  <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#64748b" strokeWidth="2" markerEnd="url(#board-arrow)" />
                  {conn.label && (
                    <text x={(x1 + x2) / 2} y={(y1 + y2) / 2 - 6} textAnchor="middle" className="connector-label">
                      {conn.label}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>

          {/* Cards */}
          {board.cards.map((card) => {
            const cardFeedbacks = feedbackItems.filter((f) => !f.resolved && f.target_card_id === card.id);
            const highlights: EditorHighlight[] = cardFeedbacks.map((f) => ({
              id: f.id,
              quote: f.anchor_quote ?? '',
              severity: f.severity,
              category: f.category,
              resolved: f.resolved,
            }));
            const isHighlighted = highlightedCardId === card.id;
            const kindLabel: Record<BoardCard['kind'], string> = {
              text: '文字卡',
              markdown: '公式/笔记',
              excerpt: '教材摘录',
              image: '图片卡',
              scratchpad: '演算纸',
              visual_aid: '图示/动画',
            };

            return (
              <div
                key={card.id}
                className={`board-card kind-${card.kind} ${isHighlighted ? 'is-highlighted' : ''} ${connectFromId === card.id ? 'is-connecting' : ''}`}
                style={{ left: card.x, top: card.y, width: card.width, minHeight: card.height, zIndex: card.z_index }}
                onClick={() => handleCardClickForConnect(card.id)}
              >
                <div
                  className="board-card-header"
                  onPointerDown={(e) => {
                    if (tool !== 'select') return;
                    e.stopPropagation();
                    dragRef.current = {
                      type: 'card',
                      cardId: card.id,
                      startClientX: e.clientX,
                      startClientY: e.clientY,
                      origX: card.x,
                      origY: card.y,
                    };
                  }}
                >
                  <span className="card-no-badge">{card.card_no}</span>
                  <span className="card-kind-tag">{kindLabel[card.kind]}</span>
                  <div className="card-header-actions">
                    {card.source_ref && (
                      <button type="button" className="icon-tiny" onClick={() => onOpenRef(card.source_ref!)} title="查看出处">
                        <Link2 size={13} />
                      </button>
                    )}
                    <button type="button" className="icon-tiny" onClick={() => removeCard(card.id)} title="移除卡片">
                      <Trash2 size={13} />
                    </button>
                  </div>
                </div>

                <div className="board-card-body">
                  {card.kind === 'excerpt' ? (
                    <div className="excerpt-content">
                      <Markdown>{card.content_md ?? ''}</Markdown>
                    </div>
                  ) : card.kind === 'visual_aid' && card.visual_aid ? (
                    <div className="visual-aid-card">
                      {card.visual_aid.format === 'svg' && (
                        <div dangerouslySetInnerHTML={{ __html: card.visual_aid.content }} />
                      )}
                      {card.visual_aid.format === 'html_sandbox' && (
                        <iframe sandbox="allow-scripts" title={card.visual_aid.title} srcDoc={card.visual_aid.content} className="visual-sandbox-frame" />
                      )}
                      {card.visual_aid.format === 'mermaid' && <pre className="mermaid-pre">{card.visual_aid.content}</pre>}
                      <p className="visual-caption">{card.visual_aid.caption_md}</p>
                    </div>
                  ) : (
                    <StudyEditorSlot
                      mode="card"
                      markdown={card.content_md ?? ''}
                      highlights={highlights}
                      externalReferences={externalReferences}
                      onHighlightClick={onHighlightClick}
                      onFinishExpression={(md) => onFinishCardExpression(card, md)}
                      onBlur={(md) => {
                        if (md !== (card.content_md ?? '')) {
                          onChangeBoard({
                            cards: board.cards.map((c) => (c.id === card.id ? { ...c, content_md: md, revision: c.revision + 1 } : c)),
                          });
                        }
                      }}
                    />
                  )}
                </div>

                {/* Sticky Notes in sticky mode */}
                {boardHintMode === 'sticky' && cardFeedbacks.length > 0 && (
                  <div className="sticky-notes-anchor">
                    {cardFeedbacks.map((fb) => {
                      const expanded = Boolean(expandedStickyIds[fb.id]);
                      return (
                        <div key={fb.id} className={`sticky-note sev-${fb.severity}`}>
                          <button
                            type="button"
                            className="sticky-note-toggle"
                            onClick={() => setExpandedStickyIds((prev) => ({ ...prev, [fb.id]: !expanded }))}
                          >
                            <StickyNote size={13} />
                            <span>{fb.category === 'insufficient_basis' ? '还缺条件' : fb.category === 'error' ? '待修正' : '提示'}</span>
                          </button>
                          {expanded && (
                            <div className="sticky-note-body">
                              <p>{fb.hint_md}</p>
                              {fb.refs[0] && (
                                <button type="button" className="sticky-ref-btn" onClick={() => onOpenRef(fb.refs[0])}>
                                  查看依据
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}

          {/* Freehand Strokes Layer */}
          <svg className="board-strokes-layer" width="2400" height="1600">
            {allStrokes.map((stroke) => {
              const d = stroke.points.map((pt, idx) => `${idx === 0 ? 'M' : 'L'} ${pt.x} ${pt.y}`).join(' ');
              return <path key={stroke.id} d={d} stroke={stroke.color} strokeWidth={stroke.width} fill="none" strokeLinecap="round" strokeLinejoin="round" />;
            })}
            {lassoRect && (
              <rect
                x={lassoRect.x}
                y={lassoRect.y}
                width={lassoRect.width}
                height={lassoRect.height}
                fill="rgba(15, 118, 110, 0.08)"
                stroke="#0f766e"
                strokeWidth="2"
                strokeDasharray="6 4"
              />
            )}
          </svg>
        </div>

        {/* Floating Scratchpad */}
        {scratchpad.open && (
          <section className="floating-scratchpad" aria-label="浮动演算纸" onPointerDown={(e) => e.stopPropagation()}>
            <header className="scratchpad-header">
              <strong>浮动演算纸</strong>
              <div className="scratchpad-actions">
                <button
                  type="button"
                  className="micro-btn"
                  onClick={pinScratchpadToBoard}
                  disabled={!scratchpad.content_md.trim()}
                  title="钉为黑板演算纸卡"
                >
                  <Pin size={12} /> 钉到黑板
                </button>
                <button
                  type="button"
                  className="micro-btn"
                  onClick={() => onChangeBoard({ floating_scratchpad: { ...scratchpad, content_md: '', strokes: [] } })}
                >
                  清空
                </button>
                <button
                  type="button"
                  className="micro-btn"
                  onClick={() => onChangeBoard({ floating_scratchpad: { ...scratchpad, open: false } })}
                >
                  收起
                </button>
              </div>
            </header>
            <textarea
              className="scratchpad-textarea"
              value={scratchpad.content_md}
              placeholder="随手草稿或时间轴演算，提问时会自动附带…"
              onChange={(e) => onChangeBoard({ floating_scratchpad: { ...scratchpad, content_md: e.target.value } })}
            />
          </section>
        )}
      </div>
    </div>
  );
}
