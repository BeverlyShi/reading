/**
 * ConclusionCard 编辑基元（BEV-294 / PR6）。从 ConclusionCardNode.tsx 拆出。
 * 就地编辑用的通用小组件：自适应 textarea、就地文本、hover 操作条、行内新增、子级版式菜单、模板草稿行。
 */
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import type { CanvasArchetype, NodeOrigin } from '@/services/canvasService';

/** origin 记账：用户改过 AI 内容 → 'user-edited'；手加的保持 'user'。 */
export const editedOrigin = (prev: NodeOrigin | null | undefined): NodeOrigin =>
  prev === 'user' ? 'user' : 'user-edited';

/** 自适应高度 textarea（就地编辑用）：初始高度 = 原文高度，输入随内容伸缩，不塌缩成单行。 */
export function AutoGrowTextarea({ value, onChange, onCommit, onCancel, className }: {
  value: string;
  onChange: (v: string) => void;
  onCommit: () => void;
  onCancel: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const ta = ref.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${ta.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      autoFocus
      rows={1}
      value={value}
      onChange={e => onChange(e.target.value)}
      onPointerDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
      onFocus={e => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
      onKeyDown={e => {
        e.stopPropagation();
        // 卡片文字是单段语义：Enter 提交（不换行）、Esc 取消
        if (e.key === 'Enter') { e.preventDefault(); onCommit(); }
        if (e.key === 'Escape') onCancel();
      }}
      onBlur={onCommit}
      className={(className ?? '') + ' nodrag block w-full resize-none overflow-hidden rounded-md border border-[var(--canvas-accent)] bg-[var(--canvas-node)] px-1 py-0.5 -mx-1 outline-none'}
    />
  );
}

/** 就地编辑文本：编辑态点击变自适应输入框（保持原文换行版式），Enter 提交、Esc 取消、失焦提交。非编辑态纯展示。
 *  text 为空时显示灰色占位（模板骨架字段）；autoEdit=true 时挂载即进入输入态（模板首字段自动聚焦）。 */
export function EditableText({ text, editing, onSave, className, placeholder, autoEdit }: {
  text: string;
  editing: boolean;
  onSave: (next: string) => void;
  className?: string;
  placeholder?: string;
  autoEdit?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(autoEdit ? text : null); // null = 未进入输入态
  if (!editing) return <span className={className}>{text}</span>;
  if (draft === null) {
    return (
      <span
        className={(className ?? '')
          + ' nodrag cursor-text rounded-sm px-0.5 -mx-0.5 hover:bg-[var(--canvas-accent-soft)]'
          + (!text ? ' font-normal text-[var(--canvas-sum)]' : '')}
        title="点击编辑"
        onPointerDown={e => e.stopPropagation()}
        onClick={e => { e.stopPropagation(); setDraft(text); }}
      >{text || placeholder || '（空）'}</span>
    );
  }
  const commit = () => {
    const v = draft.trim();
    if (v && v !== text) onSave(v);
    setDraft(null);
  };
  return (
    <AutoGrowTextarea value={draft} onChange={setDraft} onCommit={commit} onCancel={() => setDraft(null)} className={className} />
  );
}

/** 编辑态 hover 操作条：＋同级 / ＋子级 / 删除（按能力显隐）。
 *  悬浮胶囊（绝对定位、不占排版位）：正文占满整行，hover 所在行（group/relative）时浮现在右上角。 */
export function EditOps({ onAddSibling, onAddChild, onDelete }: {
  onAddSibling?: () => void;
  onAddChild?: () => void;
  onDelete?: () => void;
}) {
  const btn = 'nodrag flex-none rounded px-1 py-0.5 text-[10px] font-bold leading-none hover:bg-[var(--canvas-accent-soft)]';
  return (
    <div className="pointer-events-none absolute -top-1 right-0 z-10 flex items-center gap-0.5 rounded-lg border border-[var(--canvas-rule)] bg-[var(--canvas-node)]/95 px-1 py-0.5 opacity-0 shadow-sm backdrop-blur-[2px] transition-opacity group-hover:pointer-events-auto group-hover:opacity-100">
      {onAddSibling && (
        <button type="button" title="在下方加同级" className={btn + ' text-[var(--canvas-accent)]'}
          onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onAddSibling(); }}>＋同级</button>
      )}
      {onAddChild && (
        <button type="button" title="加子级" className={btn + ' text-[var(--canvas-accent)]'}
          onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onAddChild(); }}>＋子级</button>
      )}
      {onDelete && (
        <button type="button" title="删除" aria-label="删除" className={btn + ' text-danger hover:bg-danger/10'}
          onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onDelete(); }}>
          <X className="h-3 w-3" />
        </button>
      )}
    </div>
  );
}

/** 行内新增输入：Enter 提交（非空）、Esc/失焦取消。 */
export function InlineAdd({ placeholder, onSubmit, onCancel }: {
  placeholder: string;
  onSubmit: (text: string) => void;
  onCancel: () => void;
}) {
  const [val, setVal] = useState('');
  return (
    <input
      autoFocus
      value={val}
      placeholder={placeholder}
      onChange={e => setVal(e.target.value)}
      onPointerDown={e => e.stopPropagation()}
      onClick={e => e.stopPropagation()}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Enter' && val.trim()) { onSubmit(val.trim()); setVal(''); }
        if (e.key === 'Escape') onCancel();
      }}
      onBlur={onCancel}
      className="nodrag my-1 w-full rounded-md border border-[var(--canvas-accent)] bg-[var(--canvas-node)] px-2 py-1 text-xs outline-none placeholder:text-[var(--canvas-sum)]"
    />
  );
}

/** 子级版式菜单（嵌套矩阵过滤：host 是 chain → 不出 chain）。 */
const SUB_LAYOUT_OPTIONS: Array<{ key: CanvasArchetype; label: string }> = [
  { key: 'points', label: '要点列表' },
  { key: 'chain', label: '链路' },
  { key: 'contrast', label: '对比' },
  { key: 'metric', label: '指标' },
  { key: 'unit', label: '术语' },
];

export function LayoutPicker({ hostIsChain, onPick, onCancel }: {
  hostIsChain: boolean;
  onPick: (layout: CanvasArchetype) => void;
  onCancel: () => void;
}) {
  const opts = SUB_LAYOUT_OPTIONS.filter(o => !(hostIsChain && o.key === 'chain'));
  return (
    <div className="nodrag my-1 flex flex-wrap items-center gap-1" onPointerDown={e => e.stopPropagation()}>
      <span className="text-[10px] font-bold text-[var(--canvas-sum)]">子级版式：</span>
      {opts.map(o => (
        <button key={o.key} type="button"
          className="rounded-full bg-[var(--canvas-accent-soft)] px-2 py-0.5 text-[10px] font-bold text-[var(--canvas-accent-title)] hover:opacity-80"
          onClick={e => { e.stopPropagation(); onPick(o.key); }}>{o.label}</button>
      ))}
      <button type="button" className="rounded-full px-1.5 py-0.5 text-[10px] text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)]"
        onClick={e => { e.stopPropagation(); onCancel(); }}>取消</button>
    </div>
  );
}

/** 模板草稿行（BEV-294 / PR6 v3）：以最终版式渲染的占位行，自动进入输入态；
 *  填写提交 → onCommit 落库；没填（空提交 / 失焦 / Esc）→ onCancel 无痕撤销。 */
export function DraftRow({ marker, placeholder, onCommit, onCancel }: {
  marker: ReactNode;
  placeholder: string;
  onCommit: (text: string) => void;
  onCancel: () => void;
}) {
  const [val, setVal] = useState('');
  const done = () => {
    const v = val.trim();
    if (v) onCommit(v); else onCancel();
  };
  return (
    <div className="flex items-start gap-2 py-1.5">
      {marker}
      <div className="min-w-0 flex-1 text-xs leading-snug text-[var(--canvas-body)]">
        <AutoGrowTextarea value={val} onChange={setVal} onCommit={done} onCancel={onCancel} className="placeholder:text-[var(--canvas-sum)]" />
        <div className="mt-0.5 text-[10px] text-[var(--canvas-sum)]">{placeholder} · Enter 保存，未填写自动撤销</div>
      </div>
    </div>
  );
}
