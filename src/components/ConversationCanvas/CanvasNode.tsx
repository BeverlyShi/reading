/**
 * CanvasNode.tsx — 画布上的节点（簇内 / 游离）富卡片 + 卡内就地编辑（BEV-153）
 *
 * 展示（BEV-153 统一）：
 * - 所有节点都用「钴蓝头」：左侧钴蓝色条 + 钴蓝淡底标题栏 + 圆点 + 钴蓝标题（point/concept 一致）。
 * - 「一句话摘要」常驻：折叠/展开都显示在标题下方；展开按钮（chevron）只收放它下方的积木。
 * - 仅「有积木」的节点才出现展开按钮；纯标题的论点节点无 chevron。
 * - 展开态：积木分区（text/list/table/timeline/quote，各带小标题 + 类型标签）+「来自对话」溯源入口。
 *
 * 编辑（BEV-153 卡内就地编辑，editable=true）：
 * - 拖动 vs 编辑分工：**整卡可拖/单击选中，字段双击才进入编辑**（EditableText），
 *   失焦/Enter/Esc 提交落库（onSaveNode）。避免「处处可编辑、无处可拖」。
 * - 悬停卡片底部浮出「＋ 添加内容」→ 选类型 → 追加一个积木（自动升格核心概念 + 展开）。
 * - 每个积木可删；列表/表格/时间线可加项/行/列。删整节点走 hover 工具条或 Delete 键。
 * - 仅「编辑态字段」与按钮加 `nodrag`，其余区域保持可拖；新建节点标题 autoEdit 即点即命名。
 */

import { memo, useEffect, useRef, useState, Fragment, type MouseEvent as ReactMouseEvent } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import {
  AlignLeft, BookOpen, ChevronRight, Clock, CornerDownRight, Layers, List, MessageSquareText,
  Plus, Quote, Table2, Trash2, X, type LucideIcon,
} from 'lucide-react';
import type { NodeDetail, Section } from '@/services/canvasService';
import type { MergeMember, FusedSection } from './canvasMergeView';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';

export interface CanvasNodeData {
  label: string;
  /** 富节点详情；null/缺省 = 旧节点，回退小标签 */
  detail?: NodeDetail | null;
  /** 展开态（由上层组件 state 驱动，不落库） */
  expanded?: boolean;
  /** 所属簇是否有对话来源（source_message_id 非空），决定「来自对话」入口是否显示 */
  hasSource?: boolean;
  /** 选中态（BEV-153 自管：elementsSelectable=false 下 RF 的 selected 恒 false，故经 data 透传） */
  selected?: boolean;
  /** 开启卡内就地编辑（BEV-153） */
  editable?: boolean;
  /** 刚新建的节点：挂载即聚焦标题（右键新建 / 把手拖出建点的即时命名） */
  autoFocusTitle?: boolean;
  onToggleExpand?: (id: string) => void;
  onJumpToSource?: (id: string) => void;
  /** S5 BEV-132：从本节点发起「深入追问」（hover 工具条触发） */
  onAskFollowup?: (id: string) => void;
  /** BEV-248：从本节点「看原文」→ 召回左侧阅读面板进原书这一处（hover 工具条触发） */
  onReadOrigin?: (id: string) => void;
  /** 编辑落库：写回整节点 label + detail（node_source 置 user） */
  onSaveNode?: (id: string, label: string, detail: NodeDetail) => void;
  /** 删除整节点 */
  onDeleteNode?: (id: string) => void;
  /** 进入编辑时选中本节点（驱动选中环） */
  onSelect?: (id: string) => void;
  /** 加入第一个积木后，确保本节点展开 */
  onEnsureExpanded?: (id: string) => void;
  /** 合并卡元数据（BEV-204）：count>1 时本卡是合并卡——带 ×N 角标、来源列表、融合积木 */
  merge?: { count: number; members: MergeMember[]; fused: FusedSection[] };
  /** 来源列表「拆出」：把某成员移出合并组 */
  onUnmergeMember?: (id: string) => void;
  /** 来源列表「设为主」：把某成员设为合并组代表 */
  onSetMergePrimary?: (id: string) => void;
  /** 侧面标记数（BEV-204-B facet）：本卡被几条「同一实体不同侧面」建议牵涉 → 卡上标「另N处也讲到」 */
  crossRef?: number;
  [key: string]: unknown;
}
export type CanvasRFNode = Node<CanvasNodeData, 'canvasNode'>;

// 四边连线把手（BEV-213）：四条边各一个，命中区为贴边窄带（边缘任意处可抓拉线），
// 视觉是居中小圆点——hover 卡片时渐显作「四边可拉」提示，连线/悬停时放大高亮为主色。
// connectionMode=Loose 下单把手即可收发，故四个都用 type="source"，由 id 记录是哪条边
// （'top'|'right'|'bottom'|'left'），供连线锚定「拉出边 / 落下边」。
const SIDE_POS: Record<'top' | 'right' | 'bottom' | 'left', Position> = {
  top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left,
};
export const EDGE_HANDLE_SIDES = ['top', 'right', 'bottom', 'left'] as const;
export type EdgeHandleSide = (typeof EDGE_HANDLE_SIDES)[number];

function EdgeHandles() {
  return (
    <>
      {EDGE_HANDLE_SIDES.map(side => {
        const horizontal = side === 'top' || side === 'bottom';
        return (
          <Handle
            key={side}
            id={side}
            type="source"
            position={SIDE_POS[side]}
            className={
              'group/h !rounded-none !border-0 !bg-transparent flex items-center justify-center ' +
              (horizontal ? '!h-3.5 !w-[55%] ' : '!w-3.5 !h-[45%] ')
            }
          >
            <span
              className="pointer-events-none h-2 w-2 rounded-full border border-background bg-[var(--canvas-handle)] opacity-0 transition-all duration-150 group-hover:opacity-100 group-hover:bg-[var(--canvas-accent)] group-hover/h:!h-2.5 group-hover/h:!w-2.5 group-hover/h:!bg-[var(--canvas-accent)]"
            />
          </Handle>
        );
      })}
    </>
  );
}

// 5 积木类型标签（方案 3）：去彩虹——统一中性灰底，靠左侧钴蓝小图标区分类型。
const TYPE_META: Record<Section['type'], { tag: string; Icon: LucideIcon }> = {
  text:     { tag: '文本',   Icon: AlignLeft },
  list:     { tag: '清单',   Icon: List },
  table:    { tag: '对比表', Icon: Table2 },
  timeline: { tag: '时间线', Icon: Clock },
  quote:    { tag: '引用',   Icon: Quote },
};
const TYPE_ORDER: Section['type'][] = ['text', 'list', 'table', 'timeline', 'quote'];

function defaultSection(type: Section['type']): Section {
  switch (type) {
    case 'text':     return { type: 'text', title: '', body: '' };
    case 'list':     return { type: 'list', title: '', items: [''] };
    case 'table':    return { type: 'table', title: '', headers: ['列 1', '列 2'], rows: [['', '']] };
    case 'timeline': return { type: 'timeline', title: '', items: [{ time: '', label: '' }] };
    case 'quote':    return { type: 'quote', title: '', body: '', source: '' };
  }
}

/**
 * EditableText — 默认普通文本（整卡可拖）；双击才进入编辑（聚焦+全选），失焦/Enter/Esc 提交。
 * 编辑态加 nodrag + pointerDown stopPropagation，让选字不触发画布拖拽；非编辑态不拦截，整卡可拖。
 * autoEdit：新建节点的标题挂载即进入编辑，便于立刻命名。
 */
export function EditableText({
  value, placeholder, onCommit, className = '', singleLine = false, autoEdit = false, onEditStart,
}: {
  value: string;
  placeholder?: string;
  onCommit: (v: string) => void;
  className?: string;
  singleLine?: boolean;
  autoEdit?: boolean;
  onEditStart?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(autoEdit);

  // 进入编辑：灌入当前值、聚焦并全选
  useEffect(() => {
    if (!editing) return;
    const el = ref.current;
    if (!el) return;
    el.textContent = value;
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const commit = () => {
    const text = ref.current?.textContent ?? '';
    setEditing(false);
    if (text !== value) onCommit(text);
  };

  const enterEdit = (e: ReactMouseEvent) => {
    e.stopPropagation(); // 双击编辑：阻断冒泡到画布（避免缩放/选中抖动）
    if (!editing) { onEditStart?.(); setEditing(true); }
  };

  if (!editing) {
    return (
      <div
        onDoubleClick={enterEdit}
        title="双击编辑"
        className={'whitespace-pre-wrap break-words rounded-[5px] px-1 -mx-1 ' + className}
      >
        {value || <span className="text-[var(--canvas-sum)]">{placeholder}</span>}
      </div>
    );
  }
  return (
    <div
      ref={ref}
      contentEditable
      suppressContentEditableWarning
      className={'nodrag cursor-text whitespace-pre-wrap break-words rounded-[5px] px-1 -mx-1 outline-none bg-[var(--canvas-accent-soft)] ring-1 ring-[var(--canvas-accent)] ' + className}
      onPointerDown={e => e.stopPropagation()}
      onKeyDown={e => {
        if (singleLine && e.key === 'Enter') { e.preventDefault(); commit(); }
        else if (e.key === 'Escape') { e.preventDefault(); commit(); }
      }}
      onBlur={commit}
    />
  );
}

const ADD_ROW_CLS =
  'nodrag mt-1 rounded-[5px] px-1.5 py-0.5 text-[11px] text-[var(--canvas-accent-title)] hover:bg-[var(--canvas-accent-tint)]';

// ── 各类型积木的内容编辑器 ────────────────────────────────────────────────
function SectionBodyEditor({ section, onChange }: { section: Section; onChange: (s: Section) => void }) {
  switch (section.type) {
    case 'text':
      return (
        <EditableText
          value={section.body} placeholder="输入正文…"
          onCommit={body => onChange({ ...section, body })}
          className="leading-relaxed text-[var(--canvas-body)]"
        />
      );
    case 'list':
      return (
        <div>
          <ul className="flex flex-col gap-1">
            {section.items.map((it, i) => (
              <li key={i} className="group/li relative flex items-start gap-1.5 pl-3 before:absolute before:left-0.5 before:top-[8px] before:h-1 before:w-1 before:rounded-full before:bg-[var(--canvas-accent)]">
                <EditableText
                  value={it} placeholder="清单项…" singleLine
                  onCommit={v => { const items = [...section.items]; items[i] = v; onChange({ ...section, items }); }}
                  className="flex-1 leading-snug text-[var(--canvas-body)]"
                />
                <button
                  type="button"
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => { e.stopPropagation(); const items = section.items.filter((_, k) => k !== i); onChange({ ...section, items: items.length ? items : [''] }); }}
                  className="nodrag mt-0.5 flex-none text-[var(--canvas-sum)] opacity-0 transition-opacity group-hover/li:opacity-100 hover:text-destructive"
                ><X className="h-3 w-3" /></button>
              </li>
            ))}
          </ul>
          <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onChange({ ...section, items: [...section.items, ''] }); }} className={ADD_ROW_CLS}>＋ 清单项</button>
        </div>
      );
    case 'table':
      return (
        <div>
          <table className="w-full border-collapse text-[11px]">
            <thead>
              <tr>
                {section.headers.map((h, c) => (
                  <th key={c} className="bg-[var(--canvas-th)] px-1.5 py-1 text-left align-top font-semibold text-[var(--canvas-sum)] first:rounded-tl-md last:rounded-tr-md">
                    <EditableText value={h} singleLine placeholder="表头" onCommit={v => { const headers = [...section.headers]; headers[c] = v; onChange({ ...section, headers }); }} className="font-semibold" />
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {section.rows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((cell, ci) => (
                    <td key={ci} className="border-t border-[var(--canvas-rule)] px-1.5 py-1 align-top text-[var(--canvas-body)]">
                      <EditableText value={cell} singleLine placeholder="…" onCommit={v => { const rows = section.rows.map(row => [...row]); rows[ri][ci] = v; onChange({ ...section, rows }); }} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex gap-1.5">
            <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onChange({ ...section, rows: [...section.rows, section.headers.map(() => '')] }); }} className={ADD_ROW_CLS}>＋ 行</button>
            <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onChange({ ...section, headers: [...section.headers, `列 ${section.headers.length + 1}`], rows: section.rows.map(r => [...r, '']) }); }} className={ADD_ROW_CLS}>＋ 列</button>
          </div>
        </div>
      );
    case 'timeline':
      return (
        <div>
          <div className="flex flex-col">
            {section.items.map((it, i) => (
              <div key={i} className="group/tl relative pb-2.5 pl-5 last:pb-0 before:absolute before:left-[3.5px] before:top-1 before:bottom-0 before:w-px before:bg-[var(--canvas-rule)] last:before:hidden after:absolute after:left-0 after:top-[3px] after:h-[9px] after:w-[9px] after:rounded-full after:border-2 after:border-[var(--canvas-accent)] after:bg-[var(--canvas-node)]">
                <EditableText value={it.time} singleLine placeholder="时间" onCommit={v => { const items = section.items.map(x => ({ ...x })); items[i].time = v; onChange({ ...section, items }); }} className="text-[11px] font-semibold text-[var(--canvas-accent-title)]" />
                <EditableText value={it.label} placeholder="发生了什么…" onCommit={v => { const items = section.items.map(x => ({ ...x })); items[i].label = v; onChange({ ...section, items }); }} className="text-[11px] leading-snug text-[var(--canvas-body)]" />
                <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); const items = section.items.filter((_, k) => k !== i); onChange({ ...section, items: items.length ? items : [{ time: '', label: '' }] }); }} className="nodrag absolute right-0 top-0 text-[var(--canvas-sum)] opacity-0 transition-opacity group-hover/tl:opacity-100 hover:text-destructive"><X className="h-3 w-3" /></button>
              </div>
            ))}
          </div>
          <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onChange({ ...section, items: [...section.items, { time: '', label: '' }] }); }} className={ADD_ROW_CLS}>＋ 时间节点</button>
          <div className="mt-1 flex items-start gap-1.5 pl-1 text-[11px] leading-snug text-[var(--canvas-accent-title)]">
            <span className="flex-none font-bold" aria-hidden>↺</span>
            <EditableText
              value={section.loop ?? ''} placeholder="回环说明（可选）"
              onCommit={v => { const loop = v.trim(); onChange(loop ? { ...section, loop } : { ...section, loop: undefined }); }}
              className="flex-1"
            />
          </div>
        </div>
      );
    case 'quote':
      return (
        <div className="rounded-r-lg border-l-2 border-[var(--canvas-accent)] bg-[var(--canvas-accent-soft)] px-3 py-2">
          <EditableText value={section.body} placeholder="引用原文…" onCommit={body => onChange({ ...section, body })} className="italic leading-relaxed text-[var(--canvas-body)]" />
          <EditableText value={section.source ?? ''} singleLine placeholder="— 出处（可选）" onCommit={v => onChange({ ...section, source: v })} className="mt-1 text-right text-[10px] not-italic text-[var(--canvas-sum)]" />
        </div>
      );
  }
}

function SectionEditor({ section, onChange, onRemove }: { section: Section; onChange: (s: Section) => void; onRemove: () => void }) {
  const { tag, Icon } = TYPE_META[section.type];
  return (
    <div className="group/sec relative py-3 text-xs first:pt-1">
      <div className="mb-2 flex items-center gap-2">
        <EditableText
          value={section.title} placeholder="小标题（可选）" singleLine
          onCommit={title => onChange({ ...section, title })}
          className="max-w-[150px] text-[12.5px] font-semibold text-[var(--canvas-title)]"
        />
        <span className="ml-auto inline-flex flex-none items-center gap-1 rounded-md bg-[var(--canvas-chip-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--canvas-chip-tx)]">
          <Icon className="h-2.5 w-2.5 text-[var(--canvas-accent)]" /> {tag}
        </span>
        <button
          type="button"
          onPointerDown={e => e.stopPropagation()}
          onClick={e => { e.stopPropagation(); onRemove(); }}
          className="nodrag flex-none text-[var(--canvas-sum)] opacity-0 transition-opacity group-hover/sec:opacity-100 hover:text-destructive"
        ><X className="h-3.5 w-3.5" /></button>
      </div>
      <SectionBodyEditor section={section} onChange={onChange} />
    </div>
  );
}

/** BEV-297：时间线积木的链末回环说明（循环因果），只读/编辑态共用视觉。 */
function TimelineLoopNote({ text }: { text: string }) {
  return (
    <div className="mt-0.5 flex items-start gap-1.5 pl-5 text-[11px] leading-snug text-[var(--canvas-accent-title)]">
      <span className="flex-none font-bold" aria-hidden>↺</span>
      <span className="flex-1">{text}</span>
    </div>
  );
}

// 只读积木（旧/非编辑态用不到了，但保留以防 editable=false 的调用）
function SectionBody({ section }: { section: Section }) {
  switch (section.type) {
    case 'text':
      return <p className="leading-relaxed text-[var(--canvas-body)] whitespace-pre-wrap">{section.body}</p>;
    case 'list':
      return (
        <ul className="flex flex-col gap-1.5">
          {section.items.map((it, i) => (
            <li key={i} className="relative pl-4 leading-snug text-[var(--canvas-body)] before:absolute before:left-0.5 before:top-[7px] before:h-1 before:w-1 before:rounded-full before:bg-[var(--canvas-accent)]">{it}</li>
          ))}
        </ul>
      );
    case 'table':
      return (
        <table className="w-full border-collapse text-[11px]">
          <thead><tr>{section.headers.map((h, i) => <th key={i} className="bg-[var(--canvas-th)] px-2 py-1.5 text-left font-semibold text-[var(--canvas-sum)] first:rounded-tl-md last:rounded-tr-md">{h}</th>)}</tr></thead>
          <tbody>{section.rows.map((r, ri) => <tr key={ri}>{r.map((c, ci) => <td key={ci} className="border-t border-[var(--canvas-rule)] px-2 py-1.5 align-top text-[var(--canvas-body)]">{c}</td>)}</tr>)}</tbody>
        </table>
      );
    case 'timeline':
      return (
        <div className="flex flex-col">
          {section.items.map((it, i) => (
            <div key={i} className="relative pb-3 pl-5 last:pb-0 before:absolute before:left-[3.5px] before:top-1 before:bottom-0 before:w-px before:bg-[var(--canvas-rule)] last:before:hidden after:absolute after:left-0 after:top-[3px] after:h-[9px] after:w-[9px] after:rounded-full after:border-2 after:border-[var(--canvas-accent)] after:bg-[var(--canvas-node)]">
              {it.time && <div className="text-[11px] font-semibold text-[var(--canvas-accent-title)]">{it.time}</div>}
              <div className="text-[11px] leading-snug text-[var(--canvas-body)]">{it.label}</div>
            </div>
          ))}
          {section.loop && <TimelineLoopNote text={section.loop} />}
        </div>
      );
    case 'quote':
      return (
        <div className="rounded-r-lg border-l-2 border-[var(--canvas-accent)] bg-[var(--canvas-accent-soft)] px-3 py-2">
          <p className="italic leading-relaxed text-[var(--canvas-body)] whitespace-pre-wrap">{section.body}</p>
          {section.source && <div className="mt-1.5 text-right text-[10px] not-italic text-[var(--canvas-sum)]">{section.source}</div>}
        </div>
      );
  }
}
function SectionBlock({ section }: { section: Section }) {
  const { tag, Icon } = TYPE_META[section.type];
  return (
    <div className="py-3 text-xs first:pt-1">
      <div className="mb-2 flex items-center gap-2">
        {section.title && <span className="text-[12.5px] font-semibold text-[var(--canvas-title)]">{section.title}</span>}
        <span className="ml-auto inline-flex items-center gap-1 rounded-md bg-[var(--canvas-chip-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--canvas-chip-tx)]">
          <Icon className="h-2.5 w-2.5 text-[var(--canvas-accent)]" /> {tag}
        </span>
      </div>
      <SectionBody section={section} />
    </div>
  );
}

/**
 * BEV-295/297 子话题详情面板阅读件：只读渲染一张统一卡片（'card' 簇）的成员节点——
 * 结论（label）+ 摘要 + 积木分区，样式与画布上 CanvasNode 的只读态一致。
 * 供 SubtopicDetailPanel 使用（面板内不需要拖拽/编辑/把手，故独立成纯展示组件）。
 */
export function CanvasNodeReadContent({ label, detail }: { label: string; detail: NodeDetail | null }) {
  return (
    <div className="mb-4 overflow-hidden rounded-xl border border-[var(--canvas-node-bd)] border-l-[3px] border-l-[var(--canvas-accent)] bg-[var(--canvas-node)] shadow-[var(--canvas-shadow)] last:mb-0">
      <div className="flex items-center gap-2 border-b border-[var(--canvas-node-bd)] bg-[var(--canvas-accent-tint)] px-3 py-2">
        <span className="h-2 w-2 flex-none rounded-full bg-[var(--canvas-accent)]" />
        <span className="min-w-0 flex-1 text-[13px] font-semibold leading-snug text-[var(--canvas-accent-title)]">{label}</span>
      </div>
      {!!detail?.summary && (
        <div className="px-3 pt-2 pb-2 text-xs leading-relaxed text-[var(--canvas-sum)]">
          <p>{detail.summary}</p>
        </div>
      )}
      {!!detail?.sections.length && (
        <div className="divide-y divide-[var(--canvas-rule)] px-3 pb-1">
          {detail.sections.map((s, i) => <SectionBlock key={i} section={s} />)}
        </div>
      )}
    </div>
  );
}

// 卡内「＋ 添加内容」：默认隐藏，悬停卡片浮出；点开内联展开 5 种类型供选。
function AddSection({ onAdd }: { onAdd: (t: Section['type']) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      {!open ? (
        <button
          type="button"
          onPointerDown={e => e.stopPropagation()}
          onClick={e => { e.stopPropagation(); setOpen(true); }}
          className="nodrag flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-[var(--canvas-node-bd)] py-1.5 text-[12px] text-[var(--canvas-accent-title)] transition-colors hover:border-[var(--canvas-accent)] hover:bg-[var(--canvas-accent-tint)]"
        ><Plus className="h-3.5 w-3.5" /> 添加内容</button>
      ) : (
        <div className="rounded-lg border border-[var(--canvas-node-bd)] bg-[var(--canvas-node)] p-1 shadow-[var(--canvas-shadow)]">
          {TYPE_ORDER.map(t => {
            const { tag, Icon } = TYPE_META[t];
            return (
              <button
                key={t}
                type="button"
                onPointerDown={e => e.stopPropagation()}
                onClick={e => { e.stopPropagation(); onAdd(t); setOpen(false); }}
                className="nodrag flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[12px] text-[var(--canvas-body)] hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]"
              ><Icon className="h-3 w-3 text-[var(--canvas-accent)]" /> {tag}</button>
            );
          })}
          <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); setOpen(false); }} className="nodrag w-full rounded-md px-2 py-1 text-center text-[11px] text-[var(--canvas-sum)] hover:bg-[var(--canvas-chip-bg)]">取消</button>
        </div>
      )}
    </div>
  );
}

// hover 工具条：看原文 + 深入追问 + 删除（浮于节点上方）
function NodeTools({ id, onReadOrigin, onAsk, onDelete }: { id: string; onReadOrigin?: (id: string) => void; onAsk?: (id: string) => void; onDelete?: (id: string) => void }) {
  if (!onReadOrigin && !onAsk && !onDelete) return null;
  return (
    <div className="nodrag absolute bottom-full right-0 z-10 pb-1.5 opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-hover:pointer-events-auto">
      <div className="flex items-center gap-0.5 rounded-lg border border-border bg-card p-0.5 shadow-md">
        {onReadOrigin && (
          <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onReadOrigin(id); }} className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--canvas-accent-title)] hover:bg-[var(--canvas-accent-tint)]">
            <BookOpen className="h-3 w-3" /> 看原文
          </button>
        )}
        {onAsk && (
          <button type="button" onClick={e => { e.stopPropagation(); onAsk(id); }} className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-anchor hover:bg-anchor/10">
            <CornerDownRight className="h-3 w-3" /> 深入追问
          </button>
        )}
        {onDelete && (
          <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onDelete(id); }} className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-destructive hover:bg-destructive/10">
            <Trash2 className="h-3 w-3" /> 删除
          </button>
        )}
      </div>
    </div>
  );
}

// ×N 角标 + 来源列表浮层（BEV-204）：点角标展开成员（主标记 / 来自第几次 / 设为主 / 拆出）
// 浮层走 Base UI Popover（Portal 渲染），避免被卡片内层 overflow-hidden 容器裁切（BEV-207）。
function MergeBadge({ count, members, onUnmerge, onSetPrimary }: {
  count: number; members: MergeMember[];
  onUnmerge?: (id: string) => void; onSetPrimary?: (id: string) => void;
}) {
  return (
    <Popover>
      <PopoverTrigger
        title={`这个概念合并了 ${count} 张卡`}
        onPointerDown={e => e.stopPropagation()}
        onClick={e => e.stopPropagation()}
        className="nodrag flex flex-none items-center gap-0.5 rounded-md bg-[var(--canvas-chip-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--canvas-chip-tx)] transition-colors hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]"
      ><Layers className="h-2.5 w-2.5 text-[var(--canvas-accent)]" /> ×{count}</PopoverTrigger>
      <PopoverContent
        align="end" sideOffset={4}
        onPointerDown={e => e.stopPropagation()}
        className="nodrag w-56 rounded-lg border-[var(--canvas-node-bd)] bg-[var(--canvas-node)] p-1.5 shadow-[var(--canvas-shadow-lg)] backdrop-blur-none"
      >
        <div className="px-1.5 pb-1 pt-0.5 text-[10px] font-medium text-[var(--canvas-sum)]">这个概念出现在 {count} 处</div>
        {members.map(m => (
          <div key={m.id} className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-[11px] hover:bg-[var(--canvas-chip-bg)]">
            <span className="min-w-0 flex-1 truncate text-[var(--canvas-body)]" title={m.label}>{m.label}</span>
            {m.isPrimary
              ? <span className="flex-none rounded bg-[var(--canvas-accent-tint)] px-1 text-[9px] font-semibold text-[var(--canvas-accent-title)]">主</span>
              : <span className="flex-none max-w-[7rem] truncate text-[9px] text-[var(--canvas-sum)]" title={m.sourceBookTitle ? `《${m.sourceBookTitle}》` : undefined}>{m.sourceBookTitle ? `《${m.sourceBookTitle}》` : (m.batchOrdinal > 0 ? `第${m.batchOrdinal}次` : '')}</span>}
            {!m.isPrimary && onSetPrimary && (
              <button type="button" onClick={e => { e.stopPropagation(); onSetPrimary(m.id); }} className="flex-none rounded px-1 text-[10px] text-[var(--canvas-accent-title)] hover:underline">设为主</button>
            )}
            {!m.isPrimary && onUnmerge && (
              <button type="button" onClick={e => { e.stopPropagation(); onUnmerge(m.id); }} className="flex-none rounded px-1 text-[10px] text-[var(--canvas-sum)] hover:text-destructive">拆出</button>
            )}
          </div>
        ))}
      </PopoverContent>
    </Popover>
  );
}

// 合并卡正文（BEV-204）：主骨架 + 副独有积木按「来自第N次」分隔带挂载（重复积木已在融合时收起）
function FusedBody({ fused }: { fused: FusedSection[] }) {
  return (
    <div className="px-3 pb-1">
      {fused.map((fs, i) => {
        const prevTag = i > 0 ? fused[i - 1].sourceTag : null;
        const showDivider = !!fs.sourceTag && fs.sourceTag !== prevTag;
        return (
          <Fragment key={i}>
            {showDivider && (
              <div className="mt-1 flex items-center gap-1.5 pt-2 text-[10px] font-medium text-[var(--canvas-sum)]">
                <span className="h-px flex-1 bg-[var(--canvas-rule)]" />{fs.sourceTag}<span className="h-px flex-1 bg-[var(--canvas-rule)]" />
              </div>
            )}
            <div className={i > 0 && !showDivider ? 'border-t border-[var(--canvas-rule)]' : ''}>
              <SectionBlock section={fs.section} />
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}

function CanvasNodeCompInner({ id, data, selected: rfSelected }: NodeProps<CanvasRFNode>) {
  const detail = data.detail;
  const selected = data.selected ?? rfSelected;
  const editable = !!data.editable;

  // 旧节点（无 detail）→ 小标签回退，向后兼容
  if (!detail) {
    return (
      <div className={'group relative w-28 rounded-lg border bg-background px-3 py-1.5 text-xs text-foreground shadow-sm transition-shadow ' + (selected ? 'border-[var(--canvas-accent)] ring-2 ring-[var(--canvas-accent)]/45 ring-offset-1 ring-offset-background' : 'border-border')}>
        <NodeTools id={id} onReadOrigin={data.hasSource ? data.onReadOrigin : undefined} onAsk={data.onAskFollowup} onDelete={editable ? data.onDeleteNode : undefined} />
        <span className="block truncate" title={data.label}>{data.label}</span>
        <EdgeHandles />
      </div>
    );
  }

  const expanded = !!data.expanded;
  // 合并卡（BEV-204）：count>1 时本卡是折叠后的主卡——正文走融合积木、禁用就地编辑（改内容请先「拆出」）
  const merge = data.merge && data.merge.count > 1 ? data.merge : null;
  const effEditable = editable && !merge;
  const hasSections = merge ? merge.fused.length > 0 : detail.sections.length > 0;

  // 落库辅助：所有编辑最终汇成一次 onSaveNode(id, label, detail)
  const saveLabel = (label: string) => data.onSaveNode?.(id, label.trim() || data.label, detail);
  const saveDetail = (next: NodeDetail) => data.onSaveNode?.(id, data.label, next);
  const setSummary = (summary: string) => saveDetail({ ...detail, summary });
  const setSections = (sections: Section[]) =>
    saveDetail({ ...detail, role: sections.length ? 'concept' : 'point', sections });
  const addSection = (type: Section['type']) => {
    setSections([...detail.sections, defaultSection(type)]);
    data.onEnsureExpanded?.(id);
  };
  const updateSectionAt = (i: number, s: Section) => setSections(detail.sections.map((x, k) => (k === i ? s : x)));
  const removeSectionAt = (i: number) => setSections(detail.sections.filter((_, k) => k !== i));

  const stateCls = expanded ? 'shadow-[var(--canvas-shadow-lg)]' : 'shadow-[var(--canvas-shadow)] hover:shadow-[var(--canvas-shadow-lg)]';
  const selectedCls = selected ? 'ring-2 ring-[var(--canvas-accent)]/45 ring-offset-1 ring-offset-background' : '';

  return (
    <div className={'group relative rounded-xl transition-shadow ' + (expanded ? 'w-[272px] ' : 'w-[248px] ') + `${stateCls} ${selectedCls}`}>
      <NodeTools id={id} onReadOrigin={data.hasSource ? data.onReadOrigin : undefined} onAsk={data.onAskFollowup} onDelete={effEditable ? data.onDeleteNode : undefined} />
      <EdgeHandles />

      {/* 内层容器 + 钴蓝左色条；圆角靠各子块自身控制（标题栏圆上角、末块圆下角） */}
      <div className="overflow-hidden rounded-xl border border-[var(--canvas-node-bd)] border-l-[3px] border-l-[var(--canvas-accent)] bg-[var(--canvas-node)]">
        {/* 标题行：钴蓝淡底 + 圆点 + 钴蓝标题（所有节点一致）；右侧 chevron 仅有积木时出现 */}
        <div className="flex items-center gap-2 border-b border-[var(--canvas-node-bd)] bg-[var(--canvas-accent-tint)] px-3 py-2">
          <span className="h-2 w-2 flex-none rounded-full bg-[var(--canvas-accent)]" />
          <div className="min-w-0 flex-1">
            {effEditable ? (
              <EditableText
                value={data.label} placeholder="未命名" singleLine
                autoEdit={!!data.autoFocusTitle}
                onEditStart={() => data.onSelect?.(id)}
                onCommit={saveLabel}
                className="text-[13px] font-semibold leading-snug text-[var(--canvas-accent-title)]"
              />
            ) : (
              <span className="text-[13px] font-semibold leading-snug text-[var(--canvas-accent-title)]">{data.label}</span>
            )}
          </div>
          {merge && (
            <MergeBadge count={merge.count} members={merge.members} onUnmerge={data.onUnmergeMember} onSetPrimary={data.onSetMergePrimary} />
          )}
          {!merge && !!data.crossRef && data.crossRef > 0 && (
            <span
              title="同一概念的不同侧面，另有提及"
              className="flex-none rounded-md bg-[var(--canvas-chip-bg)] px-1.5 py-0.5 text-[9px] font-medium text-[var(--canvas-sum)]"
            >另{data.crossRef}处</span>
          )}
          {hasSections && (
            <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); data.onToggleExpand?.(id); }} className="nodrag flex-none text-muted-foreground">
              <ChevronRight className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-90' : ''}`} />
            </button>
          )}
        </div>

        {/* 摘要常驻：折叠/展开都在标题正下方 */}
        <div className="px-3 pt-2 pb-2 text-xs leading-relaxed text-[var(--canvas-sum)]">
          {effEditable ? (
            <EditableText value={detail.summary} placeholder="一句话摘要…" onEditStart={() => data.onSelect?.(id)} onCommit={setSummary} className="text-[var(--canvas-sum)]" />
          ) : (
            <p className={expanded ? '' : 'line-clamp-3'}>{detail.summary}</p>
          )}
        </div>

        {/* 展开态：积木分区（合并卡走融合正文：主骨架 + 副独有挂载 + 重复收起） */}
        {expanded && hasSections && (
          merge
            ? <FusedBody fused={merge.fused} />
            : (
              <div className="divide-y divide-[var(--canvas-rule)] px-3 pb-1">
                {effEditable
                  ? detail.sections.map((s, i) => <SectionEditor key={i} section={s} onChange={ns => updateSectionAt(i, ns)} onRemove={() => removeSectionAt(i)} />)
                  : detail.sections.map((s, i) => <SectionBlock key={i} section={s} />)}
              </div>
            )
        )}

        {/* 加块入口：论点恒可加 / 概念仅展开态可加。悬停才显示（hidden→block，不占静止高度，
            避免簇盒按折叠态估高时兜不住节点而戳出边界） */}
        {effEditable && (!hasSections || expanded) && (
          <div className="hidden px-3 pb-2 pt-1 group-hover:block">
            <AddSection onAdd={addSection} />
          </div>
        )}

        {/* 来自对话溯源（展开态、有来源时） */}
        {expanded && data.hasSource && (
          <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); data.onJumpToSource?.(id); }} className="nodrag flex w-full items-center gap-1.5 border-t border-[var(--canvas-node-bd)] px-3 py-2.5 text-[11px] text-[var(--canvas-sum)] transition-colors hover:text-[var(--canvas-accent-title)]">
            <MessageSquareText className="h-3.5 w-3.5" /> 来自对话
            <ChevronRight className="ml-auto h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}

// 拖动性能：RF v12 每帧把变化的 positionAbsoluteX/Y 传进来。本组件只依赖 id/data/selected，
// 用自定义比较忽略位置字段——拖动时 data 不变即跳过整棵重渲染，消除卡顿（簇内子节点同理受益）。
export const CanvasNodeComp = memo(
  CanvasNodeCompInner,
  (a, b) => a.id === b.id && a.data === b.data && a.selected === b.selected,
);
