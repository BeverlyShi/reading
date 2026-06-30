/**
 * ConclusionCardNode.tsx — BEV-285 / 阶段2：结论卡渲染（岛模式）。
 *
 * 一个 archetype != null 的簇在岛模式下渲成「一张结论卡」：结论先行(headline) + 按版式排布的要点；
 * 点要点 → 右侧抽屉下钻溯源（ConclusionDrillDrawer）。视觉用 app 的 --canvas-* 主题变量，
 * 与交互原型 prototype/结论卡-全流程原型.html 同款语言（要点式/清单枢纽/链路/对比/单元/问题方案）。
 *
 * 旧「节点+边」图簇（archetype == null）不走这里，仍由 clusterTitleNode / clusterGroup 渲染。
 */

import { memo, type MouseEvent as RMouseEvent, type PointerEvent as RPointerEvent } from 'react';
import { ChevronRight, ChevronDown, X } from 'lucide-react';
import type { CanvasArchetype, NodeDetail, NodeSubCard, Section } from '@/services/canvasService';

// ── 布局尺寸估算（喂给 islandLayout 的 boxSizeOf，保证卡不与邻居重叠）──
const CARD_W = 340;
const CARD_W_WIDE = 392; // 对比式两栏更宽
const HEAD_H = 104;       // 主题 + 结论
const ITEM_H = 60;        // 单条要点高度估算

export function estimateCardSize(archetype: CanvasArchetype, itemCount: number, expanded = true): { w: number; h: number } {
  const w = archetype === 'contrast' ? CARD_W_WIDE : CARD_W;
  // 折叠态：只有头部 + 结论，没有正文 → 紧凑高度，岛因此变短。
  if (!expanded) return { w, h: HEAD_H };
  const n = Math.max(itemCount, 1);
  // 各版式保守估高（宁可略高留空隙，不要偏低致重叠）；纯估算、不测量。
  switch (archetype) {
    case 'contrast':         return { w, h: HEAD_H + Math.ceil(n / 2) * ITEM_H + 56 };
    case 'unit':             return { w, h: HEAD_H + 116 };
    case 'metric':           return { w, h: HEAD_H + n * 44 + 16 };
    case 'hierarchy':        return { w, h: HEAD_H + 30 + Math.max(n - 1, 1) * 42 + 16 };
    case 'chain':            return { w, h: HEAD_H + n * ITEM_H + (n - 1) * 20 + 16 };
    case 'problem_solution': return { w, h: HEAD_H + 76 + n * 46 };
    default:                 return { w, h: HEAD_H + n * ITEM_H + 24 }; // points
  }
}

// ── 数据契约（index.tsx 装配时填充）──
export interface CardItem {
  id: string;
  label: string;
  slot: string | null;
  hasDrill: boolean;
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
  /** 折叠态：false=仅显示结论；true=原地展开全部要点。 */
  expanded: boolean;
  /** 点头部箭头切换折叠/展开（落库 + 触发岛重排）。 */
  onToggleExpand: (clusterId: string) => void;
  onOpenDrill: (nodeId: string) => void;
}

const ARCH_LABEL: Record<CanvasArchetype, string> = {
  points: '要点式', chain: '链路式', contrast: '对比式', unit: '单元式',
  problem_solution: '问题 → 方案', metric: '指标卡', hierarchy: '分类层级卡',
};

function bySlot(items: CardItem[], slot: string): CardItem[] {
  return items.filter(i => (i.slot ?? '') === slot);
}
const firstSlot = (items: CardItem[], slot: string): CardItem | undefined =>
  items.find(i => (i.slot ?? '') === slot);

// 可下钻条目的交互属性：停冒泡 + 打开溯源抽屉；无 drill 返回空。
function drill(it: CardItem, onOpenDrill: (id: string) => void) {
  if (!it.hasDrill) return {};
  return {
    onPointerDown: (e: RPointerEvent) => e.stopPropagation(),
    onClick: (e: RMouseEvent) => { e.stopPropagation(); onOpenDrill(it.id); },
  };
}

// ── 内联子卡（方案B 嵌套，BEV-285 阶段2）：挂在某条要点下、缩进 + 左连线，带自己的小标题与版式标签。──
function SubCardView({ sub }: { sub: NodeSubCard }) {
  return (
    <div className="my-1.5 ml-[15px] border-l-2 border-[var(--canvas-accent-soft)] pl-3.5">
      <div className="overflow-hidden rounded-[12px] border border-[var(--canvas-rule)]">
        <div className="flex items-center gap-2 bg-[var(--canvas-accent-soft)] px-3 py-2">
          <span className="h-[6px] w-[6px] flex-none rounded-full bg-[var(--canvas-accent)]" />
          <span className="flex-1 truncate text-[11px] font-bold text-[var(--canvas-accent-title)]">{sub.title || '细化'}</span>
          <span className="flex-none rounded-md border border-[var(--canvas-rule)] bg-[var(--canvas-node)] px-1.5 py-0.5 text-[10.5px] font-bold text-[var(--canvas-accent-title)]">{ARCH_LABEL[sub.archetype]}</span>
        </div>
        <div className="px-3 py-2">
          {sub.items.map((s, i) => (
            <div key={i} className={'flex items-start gap-2 py-1.5 ' + (i > 0 ? 'border-t border-[var(--canvas-rule)]' : '')}>
              {sub.archetype === 'chain'
                ? <span className="mt-px flex h-[17px] w-[17px] flex-none items-center justify-center rounded-md bg-[var(--canvas-accent)] text-[10px] font-bold text-white">{i + 1}</span>
                : <span className="mt-[7px] h-[4px] w-[4px] flex-none rounded-full bg-[var(--canvas-accent)]" />}
              <span className="flex-1 text-[12px] leading-snug text-[var(--canvas-body)]">{s.label}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ── 各版式正文（一卡 = 一种逻辑关系）。points / chain 的要点可挂一层内联子卡。──
function CardBody({ data }: { data: ConclusionCardData }) {
  const { archetype, items, onOpenDrill } = data;

  // 链路式：编号块 + 向下箭头（有向序列：因果/步骤/时间/发展）
  if (archetype === 'chain') {
    return (
      <div className="flex flex-col px-4 pb-3.5">
        {items.map((it, i) => (
          <div key={it.id}>
            <div className="flex items-start gap-2.5 rounded-[10px] border border-[var(--canvas-rule)] px-3 py-2.5">
              <span className="flex h-5 w-5 flex-none items-center justify-center rounded-md bg-[var(--canvas-accent)] text-[11px] font-bold text-white">{i + 1}</span>
              <span className={'flex-1 text-[12.5px] leading-snug text-[var(--canvas-body)] ' + (it.hasDrill ? 'nodrag cursor-pointer hover:text-[var(--canvas-accent)]' : '')} {...drill(it, onOpenDrill)}>{it.label}</span>
            </div>
            {it.subCard && <SubCardView sub={it.subCard} />}
            {i < items.length - 1 && <div className="py-[3px] text-center text-[14px] leading-none text-[var(--canvas-accent)]">↓</div>}
          </div>
        ))}
      </div>
    );
  }

  // 对比式：双色双栏 + 表头 + 居中 VS
  if (archetype === 'contrast') {
    const lh = firstSlot(items, 'lhead');
    const rh = firstSlot(items, 'rhead');
    const col = (head: CardItem | undefined, list: CardItem[], accent: boolean) => (
      <div className={'flex-1 px-3 py-2.5 ' + (accent ? 'bg-[var(--canvas-accent-soft)]' : 'bg-[var(--canvas-th)]')}>
        {head && <div className={'mb-1.5 text-[11px] font-bold ' + (accent ? 'text-[var(--canvas-accent-title)]' : 'text-[var(--canvas-sum)]')}>{head.label}</div>}
        {list.map(it => (
          <div key={it.id} className={'py-1 text-[12px] leading-snug text-[var(--canvas-body)] ' + (it.hasDrill ? 'nodrag cursor-pointer hover:text-[var(--canvas-accent)]' : '')} {...drill(it, onOpenDrill)}>{it.label}</div>
        ))}
      </div>
    );
    return (
      <div className="px-3 pb-3">
        <div className="flex overflow-hidden rounded-[12px] border border-[var(--canvas-rule)]">
          {col(lh, bySlot(items, 'left'), false)}
          <div className="relative w-0">
            <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[var(--canvas-rule)] bg-[var(--canvas-node)] px-1.5 py-0.5 text-[10.5px] font-bold text-[var(--canvas-sum)]">VS</span>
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
        {def && <div className="text-[12.5px] leading-relaxed text-[var(--canvas-body)]">{def.label}</div>}
      </div>
    );
  }

  // 问题 → 方案：问题块 + 方案逐条（→ 标记）
  if (archetype === 'problem_solution') {
    const problem = firstSlot(items, 'problem') ?? items[0];
    const sols = items.filter(i => i.id !== problem?.id);
    return (
      <div className="px-3.5 pb-3">
        {problem && (
          <div className={'rounded-[10px] border border-[var(--canvas-rule)] bg-[var(--canvas-th)] px-3 py-2.5 ' + (problem.hasDrill ? 'nodrag cursor-pointer' : '')} {...drill(problem, onOpenDrill)}>
            <div className="text-[11px] font-bold text-[var(--canvas-sum)]">问题</div>
            <div className="mt-0.5 text-[12.5px] font-semibold leading-snug text-[var(--canvas-body)]">{problem.label}</div>
          </div>
        )}
        <div className="mb-1 mt-2.5 text-[11px] font-bold text-[var(--canvas-accent-title)]">方案</div>
        {sols.map(it => (
          <div key={it.id} className={'flex items-start gap-2.5 rounded-[8px] px-0.5 py-1.5 ' + (it.hasDrill ? 'nodrag cursor-pointer hover:bg-[var(--canvas-accent-soft)]' : '')} {...drill(it, onOpenDrill)}>
            <span className="mt-px flex-none text-[13px] font-bold text-[var(--canvas-accent)]">→</span>
            <span className="flex-1 text-[12.5px] leading-snug text-[var(--canvas-body)]">{it.label}</span>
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
              <span className="text-[12px] font-semibold text-[var(--canvas-body)]">{it.label}</span>
              <span className="flex-none text-[15px] font-bold text-[var(--canvas-accent)]">{it.slot}</span>
            </div>
            <div className="h-1.5 rounded-full bg-[var(--canvas-accent-soft)]">
              <div className="h-1.5 rounded-full bg-[var(--canvas-accent)]" style={{ width: `${Number.isFinite(num) ? Math.max(4, Math.min(100, (Math.abs(num) / max) * 100)) : 0}%` }} />
            </div>
          </div>
        ))}
      </div>
    );
  }

  // 分类层级卡：父类 + 缩进子类（连线）；子类 label 形如「名称：说明」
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
              <div key={it.id} className={'relative py-1.5 pl-4 ' + (it.hasDrill ? 'nodrag cursor-pointer' : '')} {...drill(it, onOpenDrill)}>
                <span className="absolute left-0 top-[14px] h-0.5 w-3 bg-[var(--canvas-accent-soft)]" />
                <div className="text-[12.5px] font-semibold text-[var(--canvas-body)]">{name}</div>
                {desc && <div className="mt-px text-[11.5px] text-[var(--canvas-sum)]">{desc}</div>}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // points（默认）：圆点平行项 + 细分隔（无序号，强调"并列"）；要点可挂内联子卡
  return (
    <div className="px-3.5 pb-3">
      {items.map((it, i) => (
        <div key={it.id}>
          <div className={'flex items-start gap-2.5 py-2 ' + (i > 0 ? 'border-t border-[var(--canvas-rule)] ' : '') + (it.hasDrill ? 'nodrag cursor-pointer' : '')} {...drill(it, onOpenDrill)}>
            <span className="mt-[7px] h-[5px] w-[5px] flex-none rounded-full bg-[var(--canvas-accent)]" />
            <span className="flex-1 text-[12.5px] leading-relaxed text-[var(--canvas-body)]">{it.label}</span>
            {it.hasDrill && <ChevronRight className="mt-0.5 h-3.5 w-3.5 flex-none text-[var(--canvas-sum)]" />}
          </div>
          {it.subCard && <SubCardView sub={it.subCard} />}
        </div>
      ))}
    </div>
  );
}

// ── 卡节点 ──
export const ConclusionCardNodeComp = memo(function ConclusionCardNode({ data }: { data: ConclusionCardData }) {
  return (
    <div
      className={
        'w-full overflow-hidden rounded-[16px] border bg-[var(--canvas-node)] shadow-md transition-shadow ' +
        (data.isSelected ? 'border-[var(--canvas-accent)] ring-1 ring-[var(--canvas-accent)]' : 'border-[var(--canvas-rule)]') +
        (data.isPlacing ? ' opacity-60' : '')
      }
    >
      <div className="flex items-center gap-2 px-3.5 pt-3">
        <span className="h-[7px] w-[7px] flex-none rounded-full bg-[var(--canvas-accent)]" />
        <span className="flex-1 truncate text-[11.5px] font-semibold text-[var(--canvas-sum)]">{data.title || '未命名'}</span>
        <span className="flex-none rounded-md bg-[var(--canvas-accent-soft)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--canvas-accent-title)]">{ARCH_LABEL[data.archetype]}</span>
        <button
          type="button"
          aria-label={data.expanded ? '收起' : '展开'}
          className="nodrag flex-none rounded-md p-0.5 text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-soft)] hover:text-[var(--canvas-accent)]"
          onPointerDown={e => e.stopPropagation()}
          onClick={e => { e.stopPropagation(); data.onToggleExpand(data.clusterId); }}
        >
          <ChevronDown className={'h-4 w-4 transition-transform ' + (data.expanded ? 'rotate-180' : '')} />
        </button>
      </div>
      {data.headline && (
        <div className="px-3.5 pb-2.5 pt-2 text-[14.5px] font-bold leading-snug text-[var(--canvas-body)]">
          <span className="mr-1.5 inline-block -translate-y-px rounded-md bg-[var(--canvas-accent)] px-1.5 py-0.5 align-middle text-[10px] font-bold text-white">结论</span>
          {data.headline}
        </div>
      )}
      {data.expanded && (
        <>
          <div className="mx-3.5 mb-1 h-px bg-[var(--canvas-rule)]" />
          <CardBody data={data} />
        </>
      )}
    </div>
  );
});

// ── 只读积木渲染（抽屉用）──
function SectionView({ section }: { section: Section }) {
  switch (section.type) {
    case 'text':
      return <p className="text-[13px] leading-relaxed text-[var(--canvas-body)]">{section.body}</p>;
    case 'list':
      return (
        <ul className="flex flex-col gap-1">
          {section.items.map((it, i) => (
            <li key={i} className="relative pl-3 text-[13px] leading-snug text-[var(--canvas-body)] before:absolute before:left-0.5 before:top-[8px] before:h-1 before:w-1 before:rounded-full before:bg-[var(--canvas-accent)]">{it}</li>
          ))}
        </ul>
      );
    case 'table':
      return (
        <table className="w-full border-collapse text-[11px]">
          <thead><tr>{section.headers.map((h, c) => <th key={c} className="bg-[var(--canvas-th)] px-1.5 py-1 text-left font-semibold text-[var(--canvas-sum)]">{h}</th>)}</tr></thead>
          <tbody>{section.rows.map((r, ri) => <tr key={ri}>{r.map((cell, ci) => <td key={ci} className="border-t border-[var(--canvas-rule)] px-1.5 py-1 align-top text-[var(--canvas-body)]">{cell}</td>)}</tr>)}</tbody>
        </table>
      );
    case 'timeline':
      return (
        <div className="flex flex-col">
          {section.items.map((it, i) => (
            <div key={i} className="relative pb-2.5 pl-5 last:pb-0 before:absolute before:left-[3.5px] before:top-1 before:bottom-0 before:w-px before:bg-[var(--canvas-rule)] last:before:hidden after:absolute after:left-0 after:top-[3px] after:h-[9px] after:w-[9px] after:rounded-full after:border-2 after:border-[var(--canvas-accent)] after:bg-[var(--canvas-node)]">
              <div className="text-[11px] font-semibold text-[var(--canvas-accent-title)]">{it.time}</div>
              <div className="text-[12px] leading-snug text-[var(--canvas-body)]">{it.label}</div>
            </div>
          ))}
        </div>
      );
    case 'quote':
      return (
        <blockquote className="rounded-r-[10px] border-l-[3px] border-[var(--canvas-accent)] bg-[var(--canvas-th)] px-3 py-2 text-[12.5px] italic leading-relaxed text-[var(--canvas-body)]">
          {section.body}
          {section.source && <div className="mt-1 text-[11px] not-italic text-[var(--canvas-sum)]">— {section.source}</div>}
        </blockquote>
      );
    default:
      return null;
  }
}

// ── 下钻溯源抽屉（右侧）──
export function ConclusionDrillDrawer({
  open, label, detail, onClose, onReadOrigin,
}: {
  open: boolean;
  label: string;
  detail: NodeDetail | null;
  onClose: () => void;
  onReadOrigin?: () => void;
}) {
  return (
    <>
      <div
        className={'absolute inset-0 z-40 bg-black/25 transition-opacity ' + (open ? 'opacity-100' : 'pointer-events-none opacity-0')}
        onClick={onClose}
      />
      <aside
        className={
          'absolute right-0 top-0 z-50 flex h-full w-[400px] max-w-[90%] flex-col border-l border-[var(--canvas-rule)] bg-[var(--canvas-node)] shadow-2xl transition-transform duration-200 ' +
          (open ? 'translate-x-0' : 'translate-x-full')
        }
      >
        <div className="flex items-start gap-2 border-b border-[var(--canvas-rule)] px-4 py-3.5">
          <div className="flex-1">
            <div className="text-[10px] font-bold tracking-wide text-[var(--canvas-accent-title)]">溯源</div>
            <div className="mt-1 text-[14px] font-semibold leading-snug text-[var(--canvas-body)]">{label}</div>
          </div>
          <button onClick={onClose} className="flex h-7 w-7 flex-none items-center justify-center rounded-md text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)]"><X className="h-4 w-4" /></button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-4">
          {detail && detail.sections.length > 0
            ? detail.sections.map((s, i) => <SectionView key={i} section={s} />)
            : <div className="text-[12.5px] text-[var(--canvas-sum)]">这条要点暂无下钻内容。</div>}
        </div>
        {onReadOrigin && (
          <div className="border-t border-[var(--canvas-rule)] px-4 py-3">
            <button
              onClick={onReadOrigin}
              className="w-full rounded-[10px] bg-[var(--canvas-accent)] py-2 text-[13px] font-semibold text-white hover:opacity-90"
            >看原文 · 跳回书中这一处</button>
          </div>
        )}
      </aside>
    </>
  );
}
