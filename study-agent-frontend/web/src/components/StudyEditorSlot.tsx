import { useEffect, useRef, useState } from 'react';
import { AtSign, Check, Sigma } from 'lucide-react';
import type { Ref } from '@/types';
import { Markdown } from './Markdown';

export type EditorMode = 'standalone' | 'card' | 'exam';

export interface ExternalReferenceCandidate {
  id: string;
  label: string;
  preview: string;
  ref: Ref;
}

export interface EditorHighlight {
  id: string;
  quote: string;
  severity: 'low' | 'medium' | 'high';
  category?: 'supplement' | 'misunderstanding' | 'error' | 'insufficient_basis';
  resolved?: boolean;
}

export interface StudyEditorSlotProps {
  markdown: string;
  mode?: EditorMode;
  placeholder?: string;
  highlights?: readonly EditorHighlight[];
  externalReferences?: (keyword: string) => Promise<readonly ExternalReferenceCandidate[]>;
  onSelectExternalReference?: (candidate: ExternalReferenceCandidate) => void;
  onHighlightClick?: (highlightId: string) => void;
  onChange?: (markdown: string) => void;
  onFinishExpression?: (markdown: string) => void;
  onBlur?: (markdown: string) => void;
  readOnly?: boolean;
}

const MATH_SYMBOLS = [
  { label: '∀', insert: '∀' },
  { label: '∃', insert: '∃' },
  { label: '∈', insert: '∈' },
  { label: '⇒', insert: '⇒' },
  { label: '≤', insert: '≤' },
  { label: '≥', insert: '≥' },
  { label: '≠', insert: '≠' },
  { label: '∑', insert: '∑' },
  { label: '∫', insert: '∫' },
  { label: '分数', insert: '$\\frac{a}{b}$' },
  { label: '区间', insert: '$[t_0, t_0 + \\text{TTL})$' },
];

export function StudyEditorSlot({
  markdown,
  mode = 'card',
  placeholder = '写下你的理解、推导或公式（支持 #M 插入符号，@ 引用，Ctrl+Shift+Enter 提交核查）',
  highlights = [],
  externalReferences,
  onSelectExternalReference,
  onHighlightClick,
  onChange,
  onFinishExpression,
  onBlur,
  readOnly = false,
}: StudyEditorSlotProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(markdown);
  const [showMathMenu, setShowMathMenu] = useState(false);
  const [refCandidates, setRefCandidates] = useState<readonly ExternalReferenceCandidate[]>([]);
  const [showRefMenu, setShowRefMenu] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setDraft(markdown);
  }, [markdown]);

  const insertAtCursor = (snippet: string) => {
    const el = textareaRef.current;
    if (!el) {
      const next = draft + snippet;
      setDraft(next);
      onChange?.(next);
      return;
    }
    const start = el.selectionStart ?? draft.length;
    const end = el.selectionEnd ?? draft.length;
    const next = draft.slice(0, start) + snippet + draft.slice(end);
    setDraft(next);
    onChange?.(next);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(start + snippet.length, start + snippet.length);
    });
  };

  const handleTextChange = async (value: string) => {
    setDraft(value);
    onChange?.(value);
    if (value.endsWith('#M') || value.endsWith('#m')) {
      setShowMathMenu(true);
    }
    const atMatch = value.match(/@([^\s@]*)$/);
    if (atMatch && externalReferences && mode !== 'exam') {
      const list = await externalReferences(atMatch[1]);
      setRefCandidates(list);
      setShowRefMenu(list.length > 0);
    } else {
      setShowRefMenu(false);
    }
  };

  const activeHighlights = highlights.filter((h) => !h.resolved);

  if (!editing && !readOnly) {
    return (
      <div
        className="study-editor-static"
        role="button"
        tabIndex={0}
        onClick={() => setEditing(true)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setEditing(true);
          }
        }}
        title="点击进入编辑"
      >
        {draft.trim() ? <Markdown>{draft}</Markdown> : <p className="editor-placeholder">{placeholder}</p>}
        {activeHighlights.length > 0 && (
          <div className="editor-highlight-strip">
            {activeHighlights.map((h) => (
              <button
                key={h.id}
                type="button"
                className={`highlight-pill sev-${h.severity}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onHighlightClick?.(h.id);
                }}
              >
                {h.quote ? `「${h.quote.slice(0, 18)}…」` : '查看反馈'}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={`study-editor-active mode-${mode}`}>
      <div className="editor-micro-toolbar">
        <button type="button" className="micro-btn" onMouseDown={(e) => e.preventDefault()} onClick={() => setShowMathMenu((v) => !v)} title="数学符号 #M">
          <Sigma size={13} /> #M 符号
        </button>
        {mode !== 'exam' && externalReferences && (
          <button
            type="button"
            className="micro-btn"
            onMouseDown={(e) => e.preventDefault()}
            onClick={async () => {
              const list = await externalReferences('');
              setRefCandidates(list);
              setShowRefMenu((v) => !v);
            }}
            title="引用卡片或教材 @"
          >
            <AtSign size={13} /> @ 引用
          </button>
        )}
        {mode === 'card' && onFinishExpression && (
          <button
            type="button"
            className="micro-btn finish"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onFinishExpression(draft)}
            title="Ctrl+Shift+Enter 提交核查"
          >
            <Check size={13} /> 这段写完了
          </button>
        )}
        <button
          type="button"
          className="micro-btn done"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            setEditing(false);
            setShowMathMenu(false);
            setShowRefMenu(false);
            onBlur?.(draft);
          }}
        >
          完成编辑
        </button>
      </div>

      {showMathMenu && (
        <div className="editor-popover math-popover" onMouseDown={(e) => e.preventDefault()}>
          {MATH_SYMBOLS.map((sym) => (
            <button
              key={sym.label}
              type="button"
              onClick={() => {
                const cleaned = draft.endsWith('#M') || draft.endsWith('#m') ? draft.slice(0, -2) : draft;
                setDraft(cleaned);
                insertAtCursor(sym.insert);
                setShowMathMenu(false);
              }}
            >
              {sym.label}
            </button>
          ))}
        </div>
      )}

      {showRefMenu && refCandidates.length > 0 && (
        <div className="editor-popover ref-popover" onMouseDown={(e) => e.preventDefault()}>
          {refCandidates.map((cand) => (
            <button
              key={cand.id}
              type="button"
              onClick={() => {
                const cleaned = draft.replace(/@([^\s@]*)$/, '');
                setDraft(cleaned);
                insertAtCursor(` ${cand.label} `);
                onSelectExternalReference?.(cand);
                setShowRefMenu(false);
              }}
            >
              <strong>{cand.label}</strong>
              <small>{cand.preview}</small>
            </button>
          ))}
        </div>
      )}

      <textarea
        ref={textareaRef}
        autoFocus={!readOnly}
        readOnly={readOnly}
        className="study-editor-textarea"
        value={draft}
        placeholder={placeholder}
        onChange={(e) => void handleTextChange(e.target.value)}
        onBlur={() => {
          setEditing(false);
          setShowMathMenu(false);
          setShowRefMenu(false);
          onBlur?.(draft);
        }}
        onKeyDown={(e) => {
          if (mode === 'card' && (e.ctrlKey || e.metaKey) && e.shiftKey && e.key === 'Enter') {
            e.preventDefault();
            onFinishExpression?.(draft);
          }
        }}
      />
    </div>
  );
}
