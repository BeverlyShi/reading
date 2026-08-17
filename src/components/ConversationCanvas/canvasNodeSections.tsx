/**
 * canvasNodeSections.tsx — 积木分区渲染件（从 CanvasNode.tsx 纯搬家，零行为改动）
 *
 * 职责：5 种积木类型的元数据/工厂 + 编辑器（SectionEditor 系）+ 只读渲染（SectionBlock 系）+
 *       详情页阅读件 CanvasNodeReadContent / 可编辑件 CanvasNodeEditContent（进出进回归·第二步）+
 *       加块入口 AddSection（自 CanvasNode 搬入，画布卡与详情页共用）。
 *       编辑基元 EditableText 复用 canvasNodePrimitives。
 */
import { useState } from 'react';
import { AlignLeft, Clock, List, Plus, Quote, Table2, X, type LucideIcon } from 'lucide-react';
import type { NodeDetail, Section } from '@/services/canvasService';
import { EditableText } from './canvasNodePrimitives';

// 5 积木类型标签（方案 3）：去彩虹——统一中性灰底，靠左侧钴蓝小图标区分类型。
export const TYPE_META: Record<Section['type'], { tag: string; Icon: LucideIcon }> = {
  text:     { tag: '文本',   Icon: AlignLeft },
  list:     { tag: '清单',   Icon: List },
  table:    { tag: '对比表', Icon: Table2 },
  timeline: { tag: '时间线', Icon: Clock },
  quote:    { tag: '引用',   Icon: Quote },
};
export const TYPE_ORDER: Section['type'][] = ['text', 'list', 'table', 'timeline', 'quote'];

export function defaultSection(type: Section['type']): Section {
  switch (type) {
    case 'text':     return { type: 'text', title: '', body: '' };
    case 'list':     return { type: 'list', title: '', items: [''] };
    case 'table':    return { type: 'table', title: '', headers: ['列 1', '列 2'], rows: [['', '']] };
    case 'timeline': return { type: 'timeline', title: '', items: [{ time: '', label: '' }] };
    case 'quote':    return { type: 'quote', title: '', body: '', source: '' };
  }
}

// 添加类入口（＋ 清单项 / ＋ 行 / ＋ 列 / ＋ 时间节点）：常驻会让成品卡像没填完的表单，
// 故与删除 X 同一套 hover 显隐语言——只在悬停积木（group/sec）时现形。
const ADD_ROW_CLS =
  'nodrag mt-1 hidden rounded-sm px-1.5 py-0.5 text-[11px] text-[var(--canvas-accent-title)] group-hover/sec:inline-block hover:bg-[var(--canvas-accent-tint)]';

// 空的可选字段（时间 / 回环 / 出处 / 小标题）同理：默认连位置都不占，悬停积木或字段正在编辑
// （focus-within，编辑中鼠标移开也不消失）时才现形。有值时照常渲染。
const HOVER_ONLY_BLOCK = 'hidden group-hover/sec:block focus-within:block';
const HOVER_ONLY_FLEX = 'hidden group-hover/sec:flex focus-within:flex';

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
                <div className={it.time ? undefined : HOVER_ONLY_BLOCK}>
                  <EditableText value={it.time} singleLine placeholder="时间" onCommit={v => { const items = section.items.map(x => ({ ...x })); items[i].time = v; onChange({ ...section, items }); }} className="text-[11px] font-semibold text-[var(--canvas-accent-title)]" />
                </div>
                <EditableText value={it.label} placeholder="发生了什么…" onCommit={v => { const items = section.items.map(x => ({ ...x })); items[i].label = v; onChange({ ...section, items }); }} className="text-[11px] leading-snug text-[var(--canvas-body)]" />
                <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); const items = section.items.filter((_, k) => k !== i); onChange({ ...section, items: items.length ? items : [{ time: '', label: '' }] }); }} className="nodrag absolute right-0 top-0 text-[var(--canvas-sum)] opacity-0 transition-opacity group-hover/tl:opacity-100 hover:text-destructive"><X className="h-3 w-3" /></button>
              </div>
            ))}
          </div>
          <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onChange({ ...section, items: [...section.items, { time: '', label: '' }] }); }} className={ADD_ROW_CLS}>＋ 时间节点</button>
          <div className={'mt-1 items-start gap-1.5 pl-1 text-[11px] leading-snug text-[var(--canvas-accent-title)] ' + (section.loop ? 'flex' : HOVER_ONLY_FLEX)}>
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
          <div className={section.source ? undefined : HOVER_ONLY_BLOCK}>
            <EditableText value={section.source ?? ''} singleLine placeholder="— 出处（可选）" onCommit={v => onChange({ ...section, source: v })} className="mt-1 text-right text-[10px] not-italic text-[var(--canvas-sum)]" />
          </div>
        </div>
      );
  }
}

export function SectionEditor({ section, onChange, onRemove }: { section: Section; onChange: (s: Section) => void; onRemove: () => void }) {
  const { tag, Icon } = TYPE_META[section.type];
  return (
    <div className="group/sec relative py-3 text-xs first:pt-1">
      <div className="mb-2 flex items-center gap-2">
        <div className={section.title ? undefined : HOVER_ONLY_BLOCK}>
          <EditableText
            value={section.title} placeholder="小标题（可选）" singleLine
            onCommit={title => onChange({ ...section, title })}
            className="max-w-[150px] text-[13px] font-semibold text-[var(--canvas-title)]"
          />
        </div>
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
export function SectionBlock({ section }: { section: Section }) {
  const { tag, Icon } = TYPE_META[section.type];
  return (
    <div className="py-3 text-xs first:pt-1">
      <div className="mb-2 flex items-center gap-2">
        {section.title && <span className="text-[13px] font-semibold text-[var(--canvas-title)]">{section.title}</span>}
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
// 卡内「＋ 添加内容」（自 CanvasNode.tsx 搬入，画布卡与详情页共用）：点开内联展开 5 种类型供选。
export function AddSection({ onAdd }: { onAdd: (t: Section['type']) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      {!open ? (
        <button
          type="button"
          onPointerDown={e => e.stopPropagation()}
          onClick={e => { e.stopPropagation(); setOpen(true); }}
          className="nodrag flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-[var(--canvas-node-bd)] py-1.5 text-xs text-[var(--canvas-accent-title)] transition-colors hover:border-[var(--canvas-accent)] hover:bg-[var(--canvas-accent-tint)]"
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
                className="nodrag flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--canvas-body)] hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]"
              ><Icon className="h-3 w-3 text-[var(--canvas-accent)]" /> {tag}</button>
            );
          })}
          <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); setOpen(false); }} className="nodrag w-full rounded-md px-2 py-1 text-center text-[11px] text-[var(--canvas-sum)] hover:bg-[var(--canvas-chip-bg)]">取消</button>
        </div>
      )}
    </div>
  );
}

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

/**
 * 详情页可编辑阅读件（进出进回归·第二步）：与画布展开卡同一套编辑语言——
 * 字段双击进编辑（EditableText）、积木 SectionEditor 就地增删改、底部 AddSection 加块；
 * 所有修改经 onSave(label, detail) 汇成一次落库（对齐 CanvasNode 的 onSaveNode 契约）。
 */
export function CanvasNodeEditContent({ label, detail, onSave }: {
  label: string;
  detail: NodeDetail | null;
  onSave: (label: string, detail: NodeDetail) => void;
}) {
  const d: NodeDetail = detail ?? { role: 'point', summary: '', sections: [] };
  const saveDetail = (next: NodeDetail) => onSave(label, next);
  const setSections = (sections: Section[]) =>
    saveDetail({ ...d, role: sections.length ? 'concept' : 'point', sections });
  return (
    <div className="mb-4 overflow-hidden rounded-xl border border-[var(--canvas-node-bd)] border-l-[3px] border-l-[var(--canvas-accent)] bg-[var(--canvas-node)] shadow-[var(--canvas-shadow)] last:mb-0">
      <div className="flex items-center gap-2 border-b border-[var(--canvas-node-bd)] bg-[var(--canvas-accent-tint)] px-3 py-2">
        <span className="h-2 w-2 flex-none rounded-full bg-[var(--canvas-accent)]" />
        <div className="min-w-0 flex-1">
          <EditableText
            value={label} placeholder="未命名" singleLine
            onCommit={t => onSave(t.trim() || label, d)}
            className="text-[13px] font-semibold leading-snug text-[var(--canvas-accent-title)]"
          />
        </div>
      </div>
      {d.sections.length > 0 && (
        <div className="divide-y divide-[var(--canvas-rule)] px-3 pb-1">
          {d.sections.map((s, i) => (
            <SectionEditor
              key={i} section={s}
              onChange={ns => setSections(d.sections.map((x, k) => (k === i ? ns : x)))}
              onRemove={() => setSections(d.sections.filter((_, k) => k !== i))}
            />
          ))}
        </div>
      )}
      <div className="px-3 pb-2.5 pt-1">
        <AddSection onAdd={t => setSections([...d.sections, defaultSection(t)])} />
      </div>
    </div>
  );
}

/**
 * 材料区（大纲 2.0 · 批次二）：一条材料 = 一个积木分节，小标题即材料主题（block.title）。
 * 传 onSave 即可编辑（改积木 = 改这条材料，落库口径见 useDetailMaterials）；缺省只读（策展模式）。
 * 材料的正式呈现只在内容卡里——画布卡片只留「N 条材料」计数入口。
 * 卡头即节点标题（详情面板两卡合一后，面板里只剩这张卡），传 onSaveTitle 即可双击改名。
 */
export function MaterialSections({ materials, title, onSaveTitle, onSave, onAdd, onRemove }: {
  materials: ReadonlyArray<{ id: string; content: string; block?: Section }>;
  /** 卡头文案 = 节点标题；缺省回落「材料」（画布侧等无标题语境） */
  title?: string;
  /** 传入即卡头双击改名（落 cluster.title，链路见 handleSaveClusterTitle） */
  onSaveTitle?: (title: string) => void;
  onSave?: (id: string, block: Section) => void;
  onAdd?: (type: Section['type']) => void;
  onRemove?: (id: string) => void;
}) {
  const blockOf = (m: { content: string; block?: Section }): Section =>
    m.block ?? { type: 'text', title: '', body: m.content };
  return (
    <div className="mb-4 overflow-hidden rounded-xl border border-[var(--canvas-node-bd)] border-l-[3px] border-l-[var(--canvas-accent)] bg-[var(--canvas-node)] shadow-[var(--canvas-shadow)] last:mb-0">
      <div className="flex items-center gap-2 border-b border-[var(--canvas-node-bd)] bg-[var(--canvas-accent-tint)] px-3 py-2">
        <span className="h-2 w-2 flex-none rounded-full bg-[var(--canvas-accent)]" />
        {onSaveTitle ? (
          <div className="min-w-0 flex-1">
            <EditableText
              value={title ?? ''} placeholder="未命名话题" singleLine
              onCommit={onSaveTitle}
              className="text-[13px] font-semibold leading-snug text-[var(--canvas-accent-title)]"
            />
          </div>
        ) : (
          <span className="min-w-0 flex-1 text-[13px] font-semibold leading-snug text-[var(--canvas-accent-title)]">{title || '材料'}</span>
        )}
        <span className="flex-none text-[11px] tabular-nums text-[var(--canvas-sum)]">{materials.length} 条</span>
      </div>
      {materials.length > 0 && (
        <div className="divide-y divide-[var(--canvas-rule)] px-3 pb-1">
          {materials.map(m => (onSave
            ? <SectionEditor
                key={m.id} section={blockOf(m)}
                onChange={block => onSave(m.id, block)}
                onRemove={() => onRemove?.(m.id)}
              />
            : <SectionBlock key={m.id} section={blockOf(m)} />))}
        </div>
      )}
      {onAdd && (
        <div className="px-3 pb-2.5 pt-1">
          <AddSection onAdd={onAdd} />
        </div>
      )}
    </div>
  );
}
