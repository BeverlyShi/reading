/**
 * 内联子卡（BEV-285 阶段2 / BEV-294 PR3 递归）：挂在某条要点下、缩进 + 左连线。
 * 从 ConclusionCardNode.tsx 拆出。
 * 渲染纪律：叶子版式（对比/指标/单元）原子块就地铺开；容器子级（第 3 层）折 pill 点击就地展开；
 * pill 展开态 = 组件内 state（不落库不进 store，卡重挂载即复位，岛布局不感知）。
 */
import { useState, type ReactNode } from 'react';
import { Plus, X } from 'lucide-react';
import type { CanvasArchetype, NodeSubCard, SubCardItem } from '@/services/canvasService';
import { DraftRow, EditableText, EditOps, editedOrigin } from './editPrimitives';
import { ARCH_LABEL } from './meta';

/** 模板骨架（BEV-294 / PR6 v3：选版式后模板即现）：字段值为空 → 渲染灰色占位，用户直接填写。 */
export function subCardSkeleton(layout: CanvasArchetype): NodeSubCard {
  const u = (item: SubCardItem): SubCardItem => ({ ...item, origin: 'user' });
  switch (layout) {
    case 'contrast':
      return { archetype: 'contrast', title: '', items: [
        u({ label: '', slot: null, role: 'lhead' }), u({ label: '', slot: null, role: 'left' }),
        u({ label: '', slot: null, role: 'rhead' }), u({ label: '', slot: null, role: 'right' }),
      ] };
    case 'metric':
      return { archetype: 'metric', title: '', items: [u({ label: '', slot: null, value: '' })] };
    case 'unit':
      return { archetype: 'unit', title: '', items: [
        u({ label: '', slot: null, role: 'term' }), u({ label: '', slot: null, role: 'def' }),
      ] };
    default: // points / chain
      return { archetype: layout === 'chain' ? 'chain' : 'points', title: '', items: [u({ label: '', slot: null })] };
  }
}

/** 模板字段的灰色占位文案（按版式 + 角色推导）。 */
export function phFor(archetype: CanvasArchetype, item: SubCardItem): string {
  if (archetype === 'contrast') {
    switch (item.role) {
      case 'lhead': return '甲方标题';
      case 'rhead': return '乙方标题';
      case 'right': return '乙方观点';
      default: return '甲方观点';
    }
  }
  if (archetype === 'metric') return '指标名称';
  if (archetype === 'unit') return item.role === 'term' ? '术语' : item.role === 'en' ? '原文' : '释义';
  return archetype === 'chain' ? '步骤内容' : '子级要点';
}

/** 落库前把仍为空的模板字段用占位文案补实（重挂载后结构不塌；用户可继续改）。 */
export function fillTemplate(sub: NodeSubCard): NodeSubCard {
  return {
    ...sub,
    items: sub.items.map(it => ({
      ...it,
      label: it.label.trim() ? it.label : phFor(sub.archetype, it),
      ...(sub.archetype === 'metric' ? { value: it.value?.trim() ? it.value : '—' } : {}),
    })),
  };
}

const roleOf = (s: SubCardItem): string => s.role ?? s.slot ?? '';

/** 子卡编辑通道：items 整体覆写，由上层写回 detail_json。 */
interface SubEdit { onChange: (items: SubCardItem[]) => void }

const patchAt = (items: SubCardItem[], i: number, patch: Partial<SubCardItem>): SubCardItem[] =>
  items.map((s, j) => (j === i ? { ...s, ...patch } : s));
const insertAfter = (items: SubCardItem[], i: number, item: SubCardItem): SubCardItem[] =>
  [...items.slice(0, i + 1), item, ...items.slice(i + 1)];
const removeAt = (items: SubCardItem[], i: number): SubCardItem[] => items.filter((_, j) => j !== i);

// ── chain 回环说明（BEV-294）：链条末尾一行「↻ …」。卡级 / 子卡级共用。──
export function LoopNote({ text, small }: { text: string; small?: boolean }) {
  return (
    <div className={'flex items-start gap-1.5 rounded-md bg-[var(--canvas-accent-soft)] px-2.5 py-1.5 ' + (small ? 'mt-1' : 'mt-1.5')}>
      <span className={'flex-none font-bold text-[var(--canvas-accent)] ' + (small ? 'text-[11px]' : 'text-xs')}>↻</span>
      <span className={'leading-snug text-[var(--canvas-accent-title)] ' + (small ? 'text-[10px]' : 'text-[11px]')}>{text}</span>
    </div>
  );
}

/** 叶子小块：对比双栏 / 指标数值块 / 术语卡（原子，内部无更深结构）。编辑态可改文字；对比/指标可加条目。
 *  autoEditIndex：模板草稿的首字段自动进入输入态（BEV-294 / PR6 v3）。 */
function LeafBlock({ layout, items, edit, autoEditIndex }: { layout: 'contrast' | 'metric' | 'unit'; items: SubCardItem[]; edit?: SubEdit; autoEditIndex?: number }) {
  const saveText = (i: number, label: string) =>
    edit?.onChange(patchAt(items, i, { label, origin: editedOrigin(items[i].origin) }));
  const ph = (s: SubCardItem) => phFor(layout, s);
  const addBtn = (label: string, onClick: () => void) => (
    <button type="button"
      className="nodrag rounded px-1 py-0.5 text-[10px] font-bold text-[var(--canvas-accent)] hover:bg-[var(--canvas-accent-soft)]"
      onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onClick(); }}>{label}</button>
  );

  if (layout === 'contrast') {
    const g = (r: string) => items.map((s, i) => [s, i] as const).filter(([s]) => roleOf(s) === r);
    const col = (side: 'left' | 'right', accent: boolean) => {
      const head = g(side === 'left' ? 'lhead' : 'rhead')[0];
      const list = g(side);
      return (
        <div className={'flex-1 px-2.5 py-2 ' + (accent ? 'bg-[var(--canvas-accent-soft)]' : 'bg-[var(--canvas-th)]')}>
          {head && (
            <div className={'mb-1 text-[10px] font-bold ' + (accent ? 'text-[var(--canvas-accent-title)]' : 'text-[var(--canvas-sum)]')}>
              <EditableText text={head[0].label} editing={!!edit} onSave={v => saveText(head[1], v)} placeholder={ph(head[0])} autoEdit={head[1] === autoEditIndex} />
            </div>
          )}
          {list.map(([s, i]) => (
            <div key={i} className="group relative flex items-start gap-1 py-0.5 text-[11px] leading-snug text-[var(--canvas-body)]">
              <span className="min-w-0 flex-1"><EditableText text={s.label} editing={!!edit} onSave={v => saveText(i, v)} placeholder={ph(s)} autoEdit={i === autoEditIndex} /></span>
              {edit && <EditOps onDelete={() => edit.onChange(removeAt(items, i))} />}
            </div>
          ))}
          {edit && addBtn('＋条目', () => edit.onChange([...items, { label: side === 'left' ? '甲方观点' : '乙方观点', slot: null, role: side, origin: 'user' }]))}
        </div>
      );
    };
    return (
      <div className="my-1 flex overflow-hidden rounded-lg border border-[var(--canvas-rule)]">
        {col('left', false)}
        {col('right', true)}
      </div>
    );
  }
  if (layout === 'metric') {
    return (
      <div className="my-1 flex flex-wrap items-stretch gap-1.5">
        {items.map((s, i) => (
          <div key={i} className="group relative min-w-[72px] flex-1 rounded-lg border border-[var(--canvas-rule)] px-2 py-1.5 text-center">
            <div className="text-sm font-bold text-[var(--canvas-accent-title)]">
              <EditableText text={s.value || s.slot || ''} editing={!!edit} placeholder="数值"
                onSave={v => edit?.onChange(patchAt(items, i, { value: v, origin: editedOrigin(s.origin) }))} />
              {!edit && !(s.value || s.slot) && '—'}
            </div>
            <div className="mt-0.5 text-[10px] leading-tight text-[var(--canvas-sum)]">
              <EditableText text={s.label} editing={!!edit} onSave={v => saveText(i, v)} placeholder={ph(s)} autoEdit={i === autoEditIndex} />
            </div>
            {edit && items.length > 1 && (
              <button type="button" aria-label="删除" title="删除条目"
                className="nodrag absolute -right-1 -top-1 hidden rounded-full bg-danger/10 p-0.5 text-danger group-hover:block"
                onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); edit.onChange(removeAt(items, i)); }}>
                <X className="h-2.5 w-2.5" />
              </button>
            )}
          </div>
        ))}
        {edit && (
          <button type="button" title="加指标"
            className="nodrag min-w-[40px] rounded-lg border border-dashed border-[var(--canvas-rule)] px-2 text-[var(--canvas-accent)] hover:bg-[var(--canvas-accent-soft)]"
            onPointerDown={e => e.stopPropagation()}
            onClick={e => { e.stopPropagation(); edit.onChange([...items, { label: '指标名称', slot: null, value: '—', origin: 'user' }]); }}>
            <Plus className="mx-auto h-3.5 w-3.5" />
          </button>
        )}
      </div>
    );
  }
  // unit：术语 + 原文 + 释义（结构固定，编辑态只改文字，不加条目）
  const pickIdx = (r: string) => items.findIndex(s => roleOf(s) === r);
  const termI = pickIdx('term') >= 0 ? pickIdx('term') : 0;
  const enI = pickIdx('en');
  const defI = pickIdx('def');
  const term = items[termI];
  return (
    <div className="my-1 overflow-hidden rounded-lg border border-[var(--canvas-rule)]">
      <div className="bg-[var(--canvas-th)] px-2.5 py-1.5">
        <span className="text-xs font-bold text-[var(--canvas-title,inherit)]">
          {term && <EditableText text={term.label} editing={!!edit} onSave={v => saveText(termI, v)} placeholder="术语" autoEdit={termI === autoEditIndex} />}
        </span>
        {enI >= 0 && <span className="ml-1.5 text-[10px] font-semibold text-[var(--canvas-sum)]">
          <EditableText text={items[enI].label} editing={!!edit} onSave={v => saveText(enI, v)} placeholder="原文" />
        </span>}
      </div>
      {defI >= 0 && (
        <div className="border-t border-[var(--canvas-rule)] px-2.5 py-1.5 text-[11px] leading-relaxed text-[var(--canvas-body)]">
          <EditableText text={items[defI].label} editing={!!edit} onSave={v => saveText(defI, v)} placeholder="释义" />
        </div>
      )}
    </div>
  );
}

/** 一组子级条目按容器版式（默认列表 / chain）排布；条目自己的 layout 决定其 children 怎么长。 */
function SubItemsView({ items, layout, depth, open, toggle, path, edit, autoEditIndex }: {
  items: SubCardItem[];
  layout: 'points' | 'chain';
  depth: number; // 相对卡面层级：子卡 items = 2；children = 3（折 pill）
  open: Set<string>;
  toggle: (key: string) => void;
  path: string;
  edit?: SubEdit;
  autoEditIndex?: number;
}) {
  const [draftAt, setDraftAt] = useState<number | null>(null);      // ＋同级：模板行插到该 index 之后
  const [draftChildAt, setDraftChildAt] = useState<number | null>(null); // ＋子级：给该条目加孙级模板行
  const marker = (n: number) => (layout === 'chain'
    ? <span className="mt-px flex h-[17px] w-[17px] flex-none items-center justify-center rounded-md bg-[var(--canvas-accent)] text-[10px] font-bold text-white">{n + 1}</span>
    : <span className="mt-[7px] h-[4px] w-[4px] flex-none rounded-full bg-[var(--canvas-accent)]" />);
  return (
    <div>
      {items.map((s, i) => {
        const key = `${path}.${i}`;
        const kidLayout = s.layout ?? 'points';
        const kids = s.children ?? [];
        const kidsChange = (next: SubCardItem[]) =>
          edit?.onChange(patchAt(items, i, { children: next.length > 0 ? next : undefined }));
        let sub: ReactNode = null;
        if (kids.length > 0) {
          if (kidLayout === 'contrast' || kidLayout === 'metric' || kidLayout === 'unit') {
            sub = <LeafBlock layout={kidLayout} items={kids} edit={edit ? { onChange: kidsChange } : undefined} />; // 叶子原子块：就地铺开，不折 pill
          } else if (depth >= 3) {
            sub = null; // 已到渲染底线（数据侧也不会更深）
          } else {
            const isOpen = open.has(key);
            sub = (
              <div>
                <button
                  type="button"
                  className="nodrag my-0.5 inline-flex items-center gap-1 rounded-full bg-[var(--canvas-accent-tint,var(--canvas-accent-soft))] px-2.5 py-1 text-[10px] font-bold text-[var(--canvas-accent-title)] hover:opacity-80"
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => { e.stopPropagation(); toggle(key); }}
                >{isOpen ? '收起 ▾' : `${kids.length} 节点 ▸`}</button>
                {isOpen && (
                  <div className="ml-2 border-l-2 border-[var(--canvas-accent-soft)] pl-2">
                    <SubItemsView items={kids} layout={kidLayout === 'chain' ? 'chain' : 'points'} depth={depth + 1} open={open} toggle={toggle} path={key}
                      edit={edit ? { onChange: kidsChange } : undefined} />
                    {kidLayout === 'chain' && s.loop && <LoopNote text={s.loop} small />}
                  </div>
                )}
              </div>
            );
          }
        }
        return (
          <div key={i} className={i > 0 ? 'border-t border-[var(--canvas-rule)]' : ''}>
            <div className="group relative flex items-start gap-2 py-1.5">
              {marker(i)}
              <div className="min-w-0 flex-1">
                <span className="text-xs leading-snug text-[var(--canvas-body)]">
                  <EditableText text={s.label} editing={!!edit} placeholder={phFor(layout, s)} autoEdit={i === autoEditIndex}
                    onSave={v => edit?.onChange(patchAt(items, i, { label: v, origin: editedOrigin(s.origin) }))} />
                </span>
                {sub}
                {edit && draftChildAt === i && (
                  // 第 3 层（孙级）为渲染底线：只允许纯条目、不再选版式；模板行即现，未填即撤
                  <div className="ml-2 border-l-2 border-[var(--canvas-accent-soft)] pl-2">
                    <DraftRow marker={marker(kids.length)} placeholder="孙级条目"
                      onCommit={text => { kidsChange([...kids, { label: text, slot: null, origin: 'user' }]); setDraftChildAt(null); }}
                      onCancel={() => setDraftChildAt(null)} />
                  </div>
                )}
              </div>
              {edit && (
                <EditOps
                  onAddSibling={() => setDraftAt(i)}
                  // 深度纪律：depth>=3（孙级）不能再挂子级；叶子子级由 LeafBlock 自己的＋条目负责
                  onAddChild={depth < 3 && !(kidLayout === 'contrast' || kidLayout === 'metric' || kidLayout === 'unit') ? () => setDraftChildAt(i) : undefined}
                  onDelete={() => edit.onChange(removeAt(items, i))}
                />
              )}
            </div>
            {edit && draftAt === i && (
              <DraftRow marker={marker(i + 1)} placeholder={layout === 'chain' ? '新步骤' : '新条目'}
                onCommit={text => { edit.onChange(insertAfter(items, i, { label: text, slot: null, origin: 'user' })); setDraftAt(null); }}
                onCancel={() => setDraftAt(null)} />
            )}
          </div>
        );
      })}
    </div>
  );
}

export function SubCardView({ sub, edit, autoEditIndex }: { sub: NodeSubCard; edit?: { onChange: (next: NodeSubCard | null) => void }; autoEditIndex?: number }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (key: string) => setOpen(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const itemsEdit: SubEdit | undefined = edit
    ? { onChange: items => edit.onChange(items.length > 0 ? { ...sub, items } : null) } // 删空 → 整个子卡摘除
    : undefined;
  const isLeaf = sub.archetype === 'contrast' || sub.archetype === 'metric' || sub.archetype === 'unit';
  // BEV-294 Node 树契约：子卡不再有自己的 topic（title 为空）——无标题时不画头部条，
  // 子级直接以缩进 + 左连线内联铺开（对齐原型「板块展开区」的轻量观感）；有标题的存量子卡照旧。
  const body = (
    <>
      {isLeaf
        ? <LeafBlock layout={sub.archetype as 'contrast' | 'metric' | 'unit'} items={sub.items} edit={itemsEdit} autoEditIndex={autoEditIndex} />
        : <SubItemsView items={sub.items} layout={sub.archetype === 'chain' ? 'chain' : 'points'} depth={2} open={open} toggle={toggle} path="r" edit={itemsEdit} autoEditIndex={autoEditIndex} />}
      {sub.archetype === 'chain' && sub.loop && <LoopNote text={sub.loop} small />}
    </>
  );
  return (
    <div className="my-1.5 ml-[15px] border-l-2 border-[var(--canvas-accent-soft)] pl-3.5">
      {sub.title ? (
        <div className="overflow-hidden rounded-xl border border-[var(--canvas-rule)]">
          <div className="flex items-center gap-2 bg-[var(--canvas-accent-soft)] px-3 py-2">
            <span className="h-[6px] w-[6px] flex-none rounded-full bg-[var(--canvas-accent)]" />
            <span className="flex-1 truncate text-[11px] font-bold text-[var(--canvas-accent-title)]">{sub.title}</span>
            <span className="flex-none rounded-md border border-[var(--canvas-rule)] bg-[var(--canvas-node)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--canvas-accent-title)]">{ARCH_LABEL[sub.archetype]}</span>
          </div>
          <div className="px-3 py-2">{body}</div>
        </div>
      ) : body}
    </div>
  );
}
