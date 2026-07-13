/**
 * ConclusionCardNode.tsx — BEV-285 / 阶段2：结论卡渲染（岛模式）。
 *
 * 一个 archetype != null 的簇在岛模式下渲成「一张结论卡」：结论先行(headline) + 按版式排布的要点。
 * BEV-294 / PR1 溯源简化：溯源收敛为展开态卡底一条统一「看原文」（卡级出处）。
 * BEV-294 / PR6 编辑模式（原型方案 A）：卡头「✎」切换。阅读态维持 hover 追问；编辑态点文字就地改
 * （Enter 提交 / Esc 取消）、hover 板块出「＋同级 / ＋子级(选版式) / 删除」、卡底「＋新板块」、
 * 对比/指标叶子可加条目。嵌套矩阵即编辑约束：版式选择器只出合法选项（链路不套链路）。
 * 编辑态为组件内 state（不落库）；内容变更经 data.onEdit* 回调落库。
 * 仅容器版式（points/chain）的卡可编辑；遗留叶子成卡（对比/单元/指标等旧卡）只读。
 *
 * 视觉用 app 的 --canvas-* 主题变量，与交互原型 prototype/结论卡-Node验证-v3.html 同款语言。
 * 旧「节点+边」图簇（archetype == null）不走这里，仍由 clusterTitleNode / clusterGroup 渲染。
 */

import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Handle, Position } from '@xyflow/react';
import { ChevronDown, BookOpen, MessageCirclePlus, Pencil, Plus, X } from 'lucide-react';
import type { CanvasArchetype, NodeOrigin, NodeSubCard, SubCardItem } from '@/services/canvasService';
import { NodeTools } from './canvasNodePrimitives';

// BEV-295：结论卡也承载「归属树枝」edge（子簇右挂连线），补四向隐形把手（与 HierarchyNodes 同契约）
const HANDLE_CLS = '!w-1.5 !h-1.5 !min-w-0 !min-h-0 !border-0 !bg-transparent !opacity-0';
const HANDLE_SIDES: ReadonlyArray<readonly [string, Position]> = [
  ['top', Position.Top], ['right', Position.Right], ['bottom', Position.Bottom], ['left', Position.Left],
];
function TreeHandles() {
  return (
    <>
      {HANDLE_SIDES.flatMap(([side, position]) => [
        <Handle key={'t-' + side} id={'t-' + side} type="target" position={position} className={HANDLE_CLS} />,
        <Handle key={'s-' + side} id={'s-' + side} type="source" position={position} className={HANDLE_CLS} />,
      ])}
    </>
  );
}

// ── 布局尺寸估算（喂给 islandLayout 的 boxSizeOf，保证卡不与邻居重叠）──
const CARD_W = 340;
const CARD_W_WIDE = 392; // 对比式两栏更宽
const HEAD_H = 104;       // 主题 + 结论
const ITEM_H = 60;        // 单条要点高度估算
const FOOT_H = 32;        // 展开态卡底「看原文」一行（BEV-294 / PR1）

export function estimateCardSize(archetype: CanvasArchetype, itemCount: number, expanded = true): { w: number; h: number } {
  const w = archetype === 'contrast' ? CARD_W_WIDE : CARD_W;
  // 折叠态：只有头部 + 结论，没有正文 → 紧凑高度，岛因此变短。
  if (!expanded) return { w, h: HEAD_H };
  const n = Math.max(itemCount, 1);
  // 各版式保守估高（宁可略高留空隙，不要偏低致重叠）；纯估算、不测量。
  switch (archetype) {
    case 'contrast':         return { w, h: HEAD_H + Math.ceil(n / 2) * ITEM_H + 56 + FOOT_H };
    case 'unit':             return { w, h: HEAD_H + 116 + FOOT_H };
    case 'metric':           return { w, h: HEAD_H + n * 44 + 16 + FOOT_H };
    case 'hierarchy':        return { w, h: HEAD_H + 30 + Math.max(n - 1, 1) * 42 + 16 + FOOT_H };
    case 'chain':            return { w, h: HEAD_H + n * ITEM_H + (n - 1) * 20 + 16 + FOOT_H };
    case 'problem_solution': return { w, h: HEAD_H + 76 + n * 46 + FOOT_H };
    default:                 return { w, h: HEAD_H + n * ITEM_H + 24 + FOOT_H }; // points
  }
}

// ── 数据契约（index.tsx 装配时填充）──
export interface CardItem {
  id: string;
  label: string;
  slot: string | null;
  /** BEV-285 阶段2：该要点下挂的内联子卡（方案B 嵌套）。仅 points/chain 的要点可能有。 */
  subCard?: NodeSubCard | null;
}
export interface ConclusionCardData {
  clusterId: string;
  title: string | null;
  headline: string | null;
  archetype: CanvasArchetype;
  items: CardItem[];
  isSelected?: boolean;
  isPlacing?: boolean;
  /** BEV-294：整卡 chain 的回环说明（循环因果），渲染在链条末尾。 */
  loopNote?: string | null;
  /** 折叠态：false=仅显示结论；true=原地展开全部要点。 */
  expanded: boolean;
  /** BEV-295：是否子簇（child_of 落位产物）。卡头出「子话题」徽章。 */
  isChild?: boolean;
  /** BEV-295：父簇标题（层级路径提示，徽章 title 提示用）。 */
  parentTitle?: string | null;
  /** 胶囊态（子簇折叠形态）：只显示主题，点击就地展开为完整卡片（cardExpanded → 渲成卡片堆，邻居不动）。 */
  capsule?: boolean;
  /** BEV-305：被折叠隐藏的后代簇数（用于「+N」徽章）。 */
  hiddenDescendants?: number;
  /** BEV-305：是否在血缘高亮链上（悬停祖先时亮）。 */
  isLineage?: boolean;
  /** 点头部箭头切换折叠/展开（落库 + 触发岛重排）。 */
  onToggleExpand: (clusterId: string) => void;
  /** BEV-294 / PR1：展开态卡底「看原文」——卡级出处（回到生成这张卡的书中位置 / AI 回复）。 */
  onReadOrigin?: (clusterId: string) => void;
  /** BEV-294 / PR4：追问（复用 BEV-132 锚点机制）。要点行 hover 按钮=要点级；卡头按钮=卡级（锚卡内首要点）。 */
  onAskFollowup?: (nodeId: string) => void;
  // ── BEV-294 / PR6 编辑模式回调（全部提供才出「✎」）──
  /** 就地改板块文字（落库并按 origin 记账：ai → user-edited）。 */
  onEditSaveText?: (nodeId: string, label: string) => void;
  /** 覆写板块的内联子卡（子级增删改都经此整体落库）；null = 删空子卡。 */
  onEditSaveSubCard?: (nodeId: string, sub: NodeSubCard | null) => void;
  /** 改一句话结论。 */
  onEditSaveHeadline?: (clusterId: string, headline: string) => void;
  /** 改卡主题标题。 */
  onEditSaveTitle?: (clusterId: string, title: string) => void;
  /** 插入板块：afterNodeId=null 追加到末尾（卡底「＋新板块」），否则插到该板块之后（＋同级）。 */
  onAddSection?: (clusterId: string, afterNodeId: string | null, label: string) => void;
  /** 删除板块（连其子卡）。 */
  onDeleteSection?: (nodeId: string) => void;
  /** 删除整个簇（节点行）——仅卡头与胶囊可触发。 */
  onDeleteNodeRow?: (clusterId: string) => void;
  /** BEV-333：卡片拖动 pointerdown（胶囊点击拖动触发）。 */
  onDragPointerDown?: (e: React.PointerEvent) => void;
}

export const ARCH_LABEL: Record<CanvasArchetype, string> = {
  points: '要点式', chain: '链路式', contrast: '对比式', unit: '单元式',
  // problem_solution / hierarchy：只读遗留版式（BEV-294 / PR2 起不再生成，存量卡照常渲染）
  problem_solution: '问题 → 方案', metric: '指标卡', hierarchy: '分类层级卡',
  // BEV-297：统一卡片模型哨兵——'card' 簇不走本渲染器（成员节点渲 CanvasNode），此标签仅补全类型
  card: '卡片',
};

function bySlot(items: CardItem[], slot: string): CardItem[] {
  return items.filter(i => (i.slot ?? '') === slot);
}
const firstSlot = (items: CardItem[], slot: string): CardItem | undefined =>
  items.find(i => (i.slot ?? '') === slot);

// ── BEV-294 / PR6 编辑基元 ──────────────────────────────────────────────────

/** origin 记账：用户改过 AI 内容 → 'user-edited'；手加的保持 'user'。 */
const editedOrigin = (prev: NodeOrigin | null | undefined): NodeOrigin =>
  prev === 'user' ? 'user' : 'user-edited';

/** 自适应高度 textarea（就地编辑用）：初始高度 = 原文高度，输入随内容伸缩，不塌缩成单行。 */
function AutoGrowTextarea({ value, onChange, onCommit, onCancel, className }: {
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
function EditableText({ text, editing, onSave, className, placeholder, autoEdit }: {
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
function EditOps({ onAddSibling, onAddChild, onDelete }: {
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
function InlineAdd({ placeholder, onSubmit, onCancel }: {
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

function LayoutPicker({ hostIsChain, onPick, onCancel }: {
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

/** 模板骨架（BEV-294 / PR6 v3：选版式后模板即现）：字段值为空 → 渲染灰色占位，用户直接填写。 */
function subCardSkeleton(layout: CanvasArchetype): NodeSubCard {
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
function phFor(archetype: CanvasArchetype, item: SubCardItem): string {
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
function fillTemplate(sub: NodeSubCard): NodeSubCard {
  return {
    ...sub,
    items: sub.items.map(it => ({
      ...it,
      label: it.label.trim() ? it.label : phFor(sub.archetype, it),
      ...(sub.archetype === 'metric' ? { value: it.value?.trim() ? it.value : '—' } : {}),
    })),
  };
}

// ── 内联子卡（BEV-285 阶段2 / BEV-294 PR3 递归）：挂在某条要点下、缩进 + 左连线。
//    渲染纪律：叶子版式（对比/指标/单元）原子块就地铺开；容器子级（第 3 层）折 pill 点击就地展开；
//    pill 展开态 = 组件内 state（不落库不进 store，卡重挂载即复位，岛布局不感知）。──

const roleOf = (s: SubCardItem): string => s.role ?? s.slot ?? '';

/** 子卡编辑通道：items 整体覆写，由上层写回 detail_json。 */
interface SubEdit { onChange: (items: SubCardItem[]) => void }

const patchAt = (items: SubCardItem[], i: number, patch: Partial<SubCardItem>): SubCardItem[] =>
  items.map((s, j) => (j === i ? { ...s, ...patch } : s));
const insertAfter = (items: SubCardItem[], i: number, item: SubCardItem): SubCardItem[] =>
  [...items.slice(0, i + 1), item, ...items.slice(i + 1)];
const removeAt = (items: SubCardItem[], i: number): SubCardItem[] => items.filter((_, j) => j !== i);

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

/** 模板草稿行（BEV-294 / PR6 v3）：以最终版式渲染的占位行，自动进入输入态；
 *  填写提交 → onCommit 落库；没填（空提交 / 失焦 / Esc）→ onCancel 无痕撤销。 */
function DraftRow({ marker, placeholder, onCommit, onCancel }: {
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

function SubCardView({ sub, edit, autoEditIndex }: { sub: NodeSubCard; edit?: { onChange: (next: NodeSubCard | null) => void }; autoEditIndex?: number }) {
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

// ── 要点级追问按钮（BEV-294 / PR4）：行 hover 浮现，复用 BEV-132 锚点机制。──
function AskButton({ nodeId, onAsk }: { nodeId: string; onAsk?: (nodeId: string) => void }) {
  if (!onAsk) return null;
  return (
    <button
      type="button"
      aria-label="追问"
      title="追问这一点"
      className="nodrag mt-px flex-none rounded-md p-0.5 text-[var(--canvas-accent)] opacity-0 transition-opacity hover:bg-[var(--canvas-accent-soft)] group-hover:opacity-100"
      onPointerDown={e => e.stopPropagation()}
      onClick={e => { e.stopPropagation(); onAsk(nodeId); }}
    >
      <MessageCirclePlus className="h-3.5 w-3.5" />
    </button>
  );
}

// ── chain 回环说明（BEV-294）：链条末尾一行「↻ …」。卡级 / 子卡级共用。──
function LoopNote({ text, small }: { text: string; small?: boolean }) {
  return (
    <div className={'flex items-start gap-1.5 rounded-md bg-[var(--canvas-accent-soft)] px-2.5 py-1.5 ' + (small ? 'mt-1' : 'mt-1.5')}>
      <span className={'flex-none font-bold text-[var(--canvas-accent)] ' + (small ? 'text-[11px]' : 'text-xs')}>↻</span>
      <span className={'leading-snug text-[var(--canvas-accent-title)] ' + (small ? 'text-[10px]' : 'text-[11px]')}>{text}</span>
    </div>
  );
}

// ── 板块行（points/chain 共用，BEV-294 / PR6）：阅读态 hover 追问；编辑态就地改 + 操作条。──
function SectionRow({ it, index, isChain, editing, data }: {
  it: CardItem;
  index: number;
  isChain: boolean;
  editing: boolean;
  data: ConclusionCardData;
}) {
  const [adding, setAdding] = useState(false);            // ＋同级输入态
  const [picking, setPicking] = useState(false);          // ＋子级：版式选择器
  const [draftSub, setDraftSub] = useState<NodeSubCard | null>(null); // 新子卡模板（未落库）
  const [appendDraft, setAppendDraft] = useState(false);  // 已有容器子卡：末尾追加模板行
  const draftRef = useRef<HTMLDivElement>(null);
  const canEdit = editing && !!data.onEditSaveText && !!data.onEditSaveSubCard;
  const subEdit = canEdit && data.onEditSaveSubCard
    ? { onChange: (next: NodeSubCard | null) => data.onEditSaveSubCard!(it.id, next) }
    : undefined;

  // 延迟落库（BEV-294 / PR6 v3）：模板一个字段都没填就点了别处 → 无痕撤销
  useEffect(() => {
    if (!draftSub) return;
    const onDown = (e: PointerEvent) => {
      if (draftRef.current && !draftRef.current.contains(e.target as Node)) setDraftSub(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [draftSub]);

  // 模板字段提交（onChange 仅在有非空提交时触发）→ 空字段补占位文案，整卡落库
  const commitDraft = (next: NodeSubCard | null) => {
    if (!next) { setDraftSub(null); return; }
    const filled = next.items.some(x => (x.label ?? '').trim() || (x.value ?? '').trim());
    if (filled) { data.onEditSaveSubCard!(it.id, fillTemplate(next)); setDraftSub(null); }
    else setDraftSub(next);
  };

  const subIsLeaf = it.subCard && (it.subCard.archetype === 'contrast' || it.subCard.archetype === 'metric' || it.subCard.archetype === 'unit');
  return (
    <div>
      <div className={'group relative flex items-start gap-2.5 ' + (isChain ? 'rounded-lg border border-[var(--canvas-rule)] px-3 py-2.5' : 'py-2')}>
        {isChain
          ? <span className="flex h-5 w-5 flex-none items-center justify-center rounded-md bg-[var(--canvas-accent)] text-[11px] font-bold text-white">{index + 1}</span>
          : <span className="mt-[7px] h-[5px] w-[5px] flex-none rounded-full bg-[var(--canvas-accent)]" />}
        <span className={'min-w-0 flex-1 text-[13px] text-[var(--canvas-body)] ' + (isChain ? 'leading-snug' : 'leading-relaxed')}>
          <EditableText text={it.label} editing={canEdit} onSave={v => data.onEditSaveText!(it.id, v)} />
        </span>
        {canEdit ? (
          <EditOps
            onAddSibling={data.onAddSection ? () => setAdding(true) : undefined}
            // 叶子子卡（对比/指标）由块内自己的＋条目负责，不走行级＋子级
            onAddChild={subIsLeaf ? undefined : () => (it.subCard ? setAppendDraft(true) : setPicking(true))}
            onDelete={data.onDeleteSection && data.items.length > 1 ? () => data.onDeleteSection!(it.id) : undefined}
          />
        ) : (
          <AskButton nodeId={it.id} onAsk={editing ? undefined : data.onAskFollowup} />
        )}
      </div>
      {it.subCard && !appendDraft && <SubCardView sub={it.subCard} edit={subEdit} />}
      {it.subCard && appendDraft && (
        // 已有容器子卡＋子级：末尾直接出现模板行（未填即撤）；SubCardView 用 key 强制重挂载让 autoEdit 生效
        <SubCardView
          key={`append-${it.subCard.items.length}`}
          sub={{ ...it.subCard, items: [...it.subCard.items, { label: '', slot: null, origin: 'user' }] }}
          autoEditIndex={it.subCard.items.length}
          edit={{ onChange: next => {
            setAppendDraft(false);
            if (!next) { data.onEditSaveSubCard!(it.id, null); return; }
            const items = next.items.filter(x => (x.label ?? '').trim().length > 0);
            data.onEditSaveSubCard!(it.id, items.length > 0 ? { ...next, items } : null);
          } }}
        />
      )}
      {canEdit && picking && (
        // 无子卡的板块＋子级：先按嵌套矩阵选版式（整卡 chain → 子级不出 chain）→ 模板即现
        <div className="ml-[15px] pl-3.5">
          <LayoutPicker hostIsChain={isChain}
            onPick={l => { setPicking(false); setDraftSub(subCardSkeleton(l)); }}
            onCancel={() => setPicking(false)} />
        </div>
      )}
      {canEdit && draftSub && (
        <div ref={draftRef}>
          <SubCardView sub={draftSub} autoEditIndex={0} edit={{ onChange: commitDraft }} />
          <div className="ml-[29px] pb-1 text-[10px] text-[var(--canvas-sum)]">
            「{ARCH_LABEL[draftSub.archetype]}」模板 · 填写任一字段即保存，未填写点击别处自动撤销
          </div>
        </div>
      )}
      {canEdit && adding && (
        <InlineAdd placeholder="新板块内容，Enter 提交" onCancel={() => setAdding(false)}
          onSubmit={text => { data.onAddSection!(data.clusterId, it.id, text); setAdding(false); }} />
      )}
    </div>
  );
}

// ── 各版式正文（一卡 = 一种逻辑关系）。points / chain 的要点可挂一层内联子卡。──
export function CardBody({ data, editing }: { data: ConclusionCardData; editing: boolean }) {
  const { archetype, items } = data;
  const [addingTail, setAddingTail] = useState(false);

  // 容器版式（points / chain）：板块行 + 可编辑；chain 多编号与 ↓ 连线、末尾回环
  if (archetype === 'chain' || archetype === 'points') {
    const isChain = archetype === 'chain';
    return (
      <div className={isChain ? 'flex flex-col px-4 pb-3.5' : 'px-3.5 pb-3'}>
        {items.map((it, i) => (
          <div key={it.id} className={!isChain && i > 0 ? 'border-t border-[var(--canvas-rule)]' : ''}>
            <SectionRow it={it} index={i} isChain={isChain} editing={editing} data={data} />
            {isChain && i < items.length - 1 && <div className="py-[3px] text-center text-sm leading-none text-[var(--canvas-accent)]">↓</div>}
          </div>
        ))}
        {isChain && data.loopNote && <LoopNote text={data.loopNote} />}
        {editing && data.onAddSection && (
          addingTail ? (
            <InlineAdd placeholder={isChain ? '新步骤内容，Enter 提交' : '新板块内容，Enter 提交'} onCancel={() => setAddingTail(false)}
              onSubmit={text => { data.onAddSection!(data.clusterId, null, text); setAddingTail(false); }} />
          ) : (
            <button type="button"
              className="nodrag mt-1.5 flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-[var(--canvas-rule)] py-1.5 text-[11px] font-bold text-[var(--canvas-accent)] hover:bg-[var(--canvas-accent-soft)]"
              onPointerDown={e => e.stopPropagation()}
              onClick={e => { e.stopPropagation(); setAddingTail(true); }}>
              <Plus className="h-3.5 w-3.5" />{isChain ? '新步骤' : '新板块'}
            </button>
          )
        )}
      </div>
    );
  }

  // ── 以下为只读遗留版式（叶子成卡 / PR2 退役版式）：不进编辑模式，照常渲染 ──

  // 对比式：双色双栏 + 表头 + 居中 VS
  if (archetype === 'contrast') {
    const lh = firstSlot(items, 'lhead');
    const rh = firstSlot(items, 'rhead');
    const col = (head: CardItem | undefined, list: CardItem[], accent: boolean) => (
      <div className={'flex-1 px-3 py-2.5 ' + (accent ? 'bg-[var(--canvas-accent-soft)]' : 'bg-[var(--canvas-th)]')}>
        {head && <div className={'mb-1.5 text-[11px] font-bold ' + (accent ? 'text-[var(--canvas-accent-title)]' : 'text-[var(--canvas-sum)]')}>{head.label}</div>}
        {list.map(it => (
          <div key={it.id} className="py-1 text-xs leading-snug text-[var(--canvas-body)]">{it.label}</div>
        ))}
      </div>
    );
    return (
      <div className="px-3 pb-3">
        <div className="flex overflow-hidden rounded-xl border border-[var(--canvas-rule)]">
          {col(lh, bySlot(items, 'left'), false)}
          <div className="relative w-0">
            <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[var(--canvas-rule)] bg-[var(--canvas-node)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--canvas-sum)]">VS</span>
          </div>
          {col(rh, bySlot(items, 'right'), true)}
        </div>
      </div>
    );
  }

  // 单元式：术语 + 全称 + 释义（定义卡）
  if (archetype === 'unit') {
    const term = firstSlot(items, 'term') ?? items[0];
    const en = firstSlot(items, 'en');
    const def = firstSlot(items, 'def') ?? items.find(i => i.id !== term?.id && i.id !== en?.id);
    return (
      <div className="px-4 pb-4 text-center">
        {term && <div className="text-[22px] font-bold leading-tight tracking-tight text-[var(--canvas-accent-title)]">{term.label}</div>}
        {en && <div className="mt-0.5 text-[11px] font-semibold text-[var(--canvas-sum)]">{en.label}</div>}
        <div className="mx-auto my-2.5 h-px w-11 bg-[var(--canvas-rule)]" />
        {def && <div className="text-[13px] leading-relaxed text-[var(--canvas-body)]">{def.label}</div>}
      </div>
    );
  }

  // 问题 → 方案：问题块 + 方案逐条（→ 标记）。只读遗留版式（BEV-294 / PR2 起不再生成）。
  if (archetype === 'problem_solution') {
    const problem = firstSlot(items, 'problem') ?? items[0];
    const sols = items.filter(i => i.id !== problem?.id);
    return (
      <div className="px-3.5 pb-3">
        {problem && (
          <div className="rounded-lg border border-[var(--canvas-rule)] bg-[var(--canvas-th)] px-3 py-2.5">
            <div className="text-[11px] font-bold text-[var(--canvas-sum)]">问题</div>
            <div className="mt-0.5 text-[13px] font-semibold leading-snug text-[var(--canvas-body)]">{problem.label}</div>
          </div>
        )}
        <div className="mb-1 mt-2.5 text-[11px] font-bold text-[var(--canvas-accent-title)]">方案</div>
        {sols.map(it => (
          <div key={it.id} className="flex items-start gap-2.5 rounded-md px-0.5 py-1.5">
            <span className="mt-px flex-none text-[13px] font-bold text-[var(--canvas-accent)]">→</span>
            <span className="flex-1 text-[13px] leading-snug text-[var(--canvas-body)]">{it.label}</span>
          </div>
        ))}
      </div>
    );
  }

  // 指标卡：指标名 + 数值 + 比例条（slot 承载数值字符串）
  if (archetype === 'metric') {
    const vals = items.map(it => ({ it, num: parseFloat((it.slot ?? '').replace(/[^0-9.\-]/g, '')) }));
    const max = Math.max(1, ...vals.map(v => (Number.isFinite(v.num) ? Math.abs(v.num) : 0)));
    return (
      <div className="px-4 pb-3.5">
        {vals.map(({ it, num }) => (
          <div key={it.id} className="py-[7px]">
            <div className="mb-1.5 flex items-baseline justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--canvas-body)]">{it.label}</span>
              <span className="flex-none text-base font-bold text-[var(--canvas-accent)]">{it.slot}</span>
            </div>
            <div className="h-1.5 rounded-full bg-[var(--canvas-accent-soft)]">
              <div className="h-1.5 rounded-full bg-[var(--canvas-accent)]" style={{ width: `${Number.isFinite(num) ? Math.max(4, Math.min(100, (Math.abs(num) / max) * 100)) : 0}%` }} />
            </div>
          </div>
        ))}
      </div>
    );
  }

  // 分类层级卡：父类 + 缩进子类（连线）；子类 label 形如「名称：说明」。只读遗留版式（PR2 起不再生成）。
  if (archetype === 'hierarchy') {
    const root = firstSlot(items, 'root') ?? items[0];
    const kids = items.filter(i => i.id !== root?.id);
    const split = (s: string): [string, string] => {
      const m = s.match(/^([^：:]+)[：:]\s*(.+)$/);
      return m ? [m[1], m[2]] : [s, ''];
    };
    return (
      <div className="px-3.5 pb-3.5">
        {root && <div className="px-0.5 pb-1.5 pt-1 text-[13px] font-bold text-[var(--canvas-accent-title)]">{root.label}</div>}
        <div className="ml-2 border-l-2 border-[var(--canvas-accent-soft)]">
          {kids.map(it => {
            const [name, desc] = split(it.label);
            return (
              <div key={it.id} className="relative py-1.5 pl-4">
                <span className="absolute left-0 top-[14px] h-0.5 w-3 bg-[var(--canvas-accent-soft)]" />
                <div className="text-[13px] font-semibold text-[var(--canvas-body)]">{name}</div>
                {desc && <div className="mt-px text-[11px] text-[var(--canvas-sum)]">{desc}</div>}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return null; // 不可达：全部版式已覆盖
}

// ── 卡节点 ──
/** BEV-295：子话题徽章（子簇挂卡/胶囊共用）。title 提示层级路径，看得出「谁的子话题」。 */
function ChildBadge({ parentTitle }: { parentTitle?: string | null }) {
  return (
    <span
      className="flex-none rounded-md bg-[var(--canvas-accent-soft)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--canvas-accent-title)]"
      title={parentTitle ? `「${parentTitle}」的子话题` : '子话题'}
    >
      子话题
    </span>
  );
}

/**
 * BEV-295：详情面板阅读栏用的「只读完整卡内容」——复用画布卡的正文渲染（CardBody），
 * 但去掉画布节点专属的把手 / 展开箭头 / 编辑入口，改为一个适合沉浸阅读的全宽卡。
 * 头部保留「结论 + 版式徽章 + 追问」，卡底保留「看原文」。
 */
export function ConclusionCardContent({ data }: { data: ConclusionCardData }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-[var(--canvas-rule)] bg-[var(--canvas-node)] shadow-md">
      <div className="flex items-center gap-2 px-4 pt-3.5">
        <span className="h-[7px] w-[7px] flex-none rounded-full bg-[var(--canvas-accent)]" />
        <span className="flex-1 truncate text-xs font-semibold text-[var(--canvas-sum)]">{data.title || '未命名'}</span>
        <span className="flex-none rounded-md bg-[var(--canvas-accent-soft)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--canvas-accent-title)]">{ARCH_LABEL[data.archetype]}</span>
        {data.onAskFollowup && data.items.length > 0 && (
          <button
            type="button"
            aria-label="追问整卡"
            title="追问这张卡的结论"
            className="flex-none rounded-md p-0.5 text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-soft)] hover:text-[var(--canvas-accent)]"
            onClick={e => { e.stopPropagation(); data.onAskFollowup!(data.items[0].id); }}
          >
            <MessageCirclePlus className="h-4 w-4" />
          </button>
        )}
      </div>
      {data.headline && (
        <div className="px-4 pb-3 pt-2 text-[16px] font-bold leading-relaxed text-[var(--canvas-body)]">
          <span className="mr-1.5 inline-block -translate-y-px rounded-md bg-[var(--canvas-accent)] px-1.5 py-0.5 align-middle text-[10px] font-bold text-white">结论</span>
          {data.headline}
        </div>
      )}
      <div className="mx-4 mb-1 h-px bg-[var(--canvas-rule)]" />
      <CardBody data={data} editing={false} />
      {data.onReadOrigin && (
        <div className="mx-4 border-t border-dashed border-[var(--canvas-rule)] py-2.5">
          <button
            type="button"
            className="flex items-center gap-1.5 text-[11px] font-bold text-[var(--leaf,#8a6d3b)] hover:underline"
            onClick={e => { e.stopPropagation(); data.onReadOrigin!(data.clusterId); }}
          >
            <BookOpen className="h-3.5 w-3.5 flex-none" />
            看原文 · 回到这张卡的原文出处
          </button>
        </div>
      )}
    </div>
  );
}

export const ConclusionCardNodeComp = memo(function ConclusionCardNode({ data }: { data: ConclusionCardData }) {
  const [editing, setEditing] = useState(false);
  // 仅容器版式可编辑，且编辑回调齐备（PR6）；遗留叶子成卡只读
  const editable = (data.archetype === 'points' || data.archetype === 'chain')
    && !!data.onEditSaveText && !!data.onEditSaveSubCard && !!data.onAddSection && !!data.onDeleteSection;

  // BEV-305：子簇胶囊态（树折叠形态）→ 单行 pill：标题 12px/500、定高 40px、「+N」徽章 margin-left auto
  // 点击=打开详情页：onToggleExpand 在 useCanvasNodes 已接 handleOpenDetail（prop 名沿用旧名，行为已核实）
  if (data.capsule) {
    return (
      // 外层 group relative：给 hover 工具条当锚点（pill 自身 overflow-hidden 会裁掉 bottom-full 浮层）
      <div className="group relative h-10 w-full">
        {/* hover 工具条（与成员行/卡头同款 NodeTools）：看原文=簇级出处、深入追问=锚到首个成员节点、
            删除=onDeleteNodeRow（原 hover ✕ 收编至此，删除入口唯一化） */}
        <NodeTools
          id={data.clusterId}
          onReadOrigin={data.onReadOrigin}
          onAsk={data.onAskFollowup && data.items.length > 0 ? () => data.onAskFollowup!(data.items[0].id) : undefined}
          onDelete={data.onDeleteNodeRow}
        />
        <div
          className={
            // pill 样式：白底、淡边、圆角、单行 flex items-center、定高 40px
            // nopan：胶囊整行是自定义拖动（useCardDrag）的抓取面，防画布平移抢手势
            'nopan flex items-center gap-2 h-10 w-full overflow-hidden cursor-pointer rounded-xl border bg-[var(--canvas-node)] px-3 shadow-sm transition-shadow hover:shadow-md ' +
            (data.isSelected || data.isLineage ? 'border-[var(--canvas-accent)] ring-1 ring-[var(--canvas-accent)]' : 'border-[var(--canvas-rule)]') +
            (data.isPlacing ? ' opacity-60' : '')
          }
          role="button"
          title={`展开/收起子话题「${data.title || '未命名'}」`}
          onPointerDown={(e) => {
            // BEV-333：胶囊拖动（跳过 .nodrag=工具条按钮）
            if ((e.target as HTMLElement).closest('.nodrag')) return;
            data.onDragPointerDown?.(e);
          }}
          onClick={e => { e.stopPropagation(); data.onToggleExpand(data.clusterId); }}
        >
          <TreeHandles />
          {/* 单行 pill：标题 + 「+N」徽章（margin-left auto 右对齐）。删掉归属行与右向箭头。 */}
          <span className="flex-1 truncate text-xs font-medium text-[var(--canvas-body)]">{data.title || '未命名'}</span>
          {(data.hiddenDescendants ?? 0) > 0 && (
            <span
              className="ml-auto flex-none rounded-full px-2 py-0.5 text-[10px] font-semibold text-[var(--canvas-accent)]"
              style={{ background: 'color-mix(in srgb, var(--canvas-accent) 12%, transparent)' }}
            >+{data.hiddenDescendants}</span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div
      className={
        'w-full overflow-hidden rounded-2xl border bg-[var(--canvas-node)] shadow-md transition-shadow ' +
        (data.isSelected ? 'border-[var(--canvas-accent)] ring-1 ring-[var(--canvas-accent)]' : 'border-[var(--canvas-rule)]') +
        (data.isPlacing ? ' opacity-60' : '') +
        (editing ? ' ring-1 ring-[var(--canvas-accent)]' : '')
      }
    >
      <TreeHandles />
      <div className="flex items-center gap-2 px-3.5 pt-3">
        <span className="h-[7px] w-[7px] flex-none rounded-full bg-[var(--canvas-accent)]" />
        {/* 卡头标题提到 body-s（13px）：标题不小于正文（原 11px 层级倒挂） */}
        <span className="flex-1 truncate text-[13px] font-semibold text-[var(--canvas-sum)]">
          {editing && data.onEditSaveTitle
            ? <EditableText text={data.title ?? ''} editing placeholder="未命名" onSave={v => data.onEditSaveTitle!(data.clusterId, v)} />
            : (data.title || '未命名')}
        </span>
        {data.isChild && <ChildBadge parentTitle={data.parentTitle} />}
        <span className="flex-none rounded-md bg-[var(--canvas-accent-soft)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--canvas-accent-title)]">{ARCH_LABEL[data.archetype]}</span>
        {!editing && data.onAskFollowup && data.items.length > 0 && (
          <button
            type="button"
            aria-label="追问整卡"
            title="追问这张卡的结论"
            className="nodrag flex-none rounded-md p-0.5 text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-soft)] hover:text-[var(--canvas-accent)]"
            onPointerDown={e => e.stopPropagation()}
            // 卡级追问：锚点机制是 node 基的（BEV-132），锚卡内首要点（orderIndex 最小 = items[0]）
            onClick={e => { e.stopPropagation(); data.onAskFollowup!(data.items[0].id); }}
          >
            <MessageCirclePlus className="h-4 w-4" />
          </button>
        )}
        {editable && data.expanded && (
          <button
            type="button"
            aria-label={editing ? '完成编辑' : '编辑'}
            title={editing ? '完成编辑' : '编辑这张卡'}
            className={'nodrag flex-none rounded-md p-0.5 transition-colors hover:bg-[var(--canvas-accent-soft)] ' +
              (editing ? 'bg-[var(--canvas-accent-soft)] text-[var(--canvas-accent)]' : 'text-[var(--canvas-sum)] hover:text-[var(--canvas-accent)]')}
            onPointerDown={e => e.stopPropagation()}
            onClick={e => { e.stopPropagation(); setEditing(v => !v); }}
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="button"
          aria-label={data.expanded ? '收起' : '展开'}
          className="nodrag flex-none rounded-md p-0.5 text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-soft)] hover:text-[var(--canvas-accent)]"
          onPointerDown={e => e.stopPropagation()}
          // 收起同时退出编辑态（简单无歧义）
          onClick={e => { e.stopPropagation(); if (data.expanded) setEditing(false); data.onToggleExpand(data.clusterId); }}
        >
          <ChevronDown className={'h-4 w-4 transition-transform ' + (data.expanded ? 'rotate-180' : '')} />
        </button>
      </div>
      {(data.headline || editing) && (
        <div className="px-3.5 pb-2.5 pt-2 text-sm font-bold leading-snug text-[var(--canvas-body)]">
          <span className="mr-1.5 inline-block -translate-y-px rounded-md bg-[var(--canvas-accent)] px-1.5 py-0.5 align-middle text-[10px] font-bold text-white">结论</span>
          {editing && data.onEditSaveHeadline
            ? <EditableText text={data.headline ?? ''} editing placeholder="（写一句话结论）" onSave={v => data.onEditSaveHeadline!(data.clusterId, v)} />
            : data.headline}
        </div>
      )}
      {data.expanded && (
        <>
          <div className="mx-3.5 mb-1 h-px bg-[var(--canvas-rule)]" />
          <CardBody data={data} editing={editing} />
          {data.onReadOrigin && !editing && (
            <div className="mx-3.5 border-t border-dashed border-[var(--canvas-rule)] py-2">
              <button
                type="button"
                className="nodrag flex items-center gap-1.5 text-[11px] font-bold text-[var(--leaf,#8a6d3b)] hover:underline"
                onPointerDown={e => e.stopPropagation()}
                onClick={e => { e.stopPropagation(); data.onReadOrigin!(data.clusterId); }}
              >
                <BookOpen className="h-3.5 w-3.5 flex-none" />
                看原文 · 回到这张卡的原文出处
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
});
