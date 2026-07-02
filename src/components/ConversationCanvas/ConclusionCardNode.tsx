/**
 * ConclusionCardNode.tsx — BEV-285 / 阶段2：结论卡渲染（岛模式）。
 *
 * 一个 archetype != null 的簇在岛模式下渲成「一张结论卡」：结论先行(headline) + 按版式排布的要点。
 * BEV-294 / PR1 溯源简化：下钻抽屉（ConclusionDrillDrawer）退役——溯源收敛为展开态卡底一条
 * 统一「看原文」（卡级出处，走 cluster.sourceMessageId / 首要点的 node sources）。
 * 视觉用 app 的 --canvas-* 主题变量，与交互原型 prototype/结论卡-Node验证-v3.html 同款语言。
 *
 * 旧「节点+边」图簇（archetype == null）不走这里，仍由 clusterTitleNode / clusterGroup 渲染。
 */

import { memo } from 'react';
import { ChevronDown, BookOpen } from 'lucide-react';
import type { CanvasArchetype, NodeSubCard } from '@/services/canvasService';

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
  /** 折叠态：false=仅显示结论；true=原地展开全部要点。 */
  expanded: boolean;
  /** 点头部箭头切换折叠/展开（落库 + 触发岛重排）。 */
  onToggleExpand: (clusterId: string) => void;
  /** BEV-294 / PR1：展开态卡底「看原文」——卡级出处（回到生成这张卡的书中位置 / AI 回复）。 */
  onReadOrigin?: (clusterId: string) => void;
}

const ARCH_LABEL: Record<CanvasArchetype, string> = {
  points: '要点式', chain: '链路式', contrast: '对比式', unit: '单元式',
  // problem_solution / hierarchy：只读遗留版式（BEV-294 / PR2 起不再生成，存量卡照常渲染）
  problem_solution: '问题 → 方案', metric: '指标卡', hierarchy: '分类层级卡',
};

function bySlot(items: CardItem[], slot: string): CardItem[] {
  return items.filter(i => (i.slot ?? '') === slot);
}
const firstSlot = (items: CardItem[], slot: string): CardItem | undefined =>
  items.find(i => (i.slot ?? '') === slot);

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
  const { archetype, items } = data;

  // 链路式：编号块 + 向下箭头（有向序列：因果/步骤/时间/发展）
  if (archetype === 'chain') {
    return (
      <div className="flex flex-col px-4 pb-3.5">
        {items.map((it, i) => (
          <div key={it.id}>
            <div className="flex items-start gap-2.5 rounded-[10px] border border-[var(--canvas-rule)] px-3 py-2.5">
              <span className="flex h-5 w-5 flex-none items-center justify-center rounded-md bg-[var(--canvas-accent)] text-[11px] font-bold text-white">{i + 1}</span>
              <span className="flex-1 text-[12.5px] leading-snug text-[var(--canvas-body)]">{it.label}</span>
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
          <div key={it.id} className="py-1 text-[12px] leading-snug text-[var(--canvas-body)]">{it.label}</div>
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

  // 问题 → 方案：问题块 + 方案逐条（→ 标记）。只读遗留版式（BEV-294 / PR2 起不再生成）。
  if (archetype === 'problem_solution') {
    const problem = firstSlot(items, 'problem') ?? items[0];
    const sols = items.filter(i => i.id !== problem?.id);
    return (
      <div className="px-3.5 pb-3">
        {problem && (
          <div className="rounded-[10px] border border-[var(--canvas-rule)] bg-[var(--canvas-th)] px-3 py-2.5">
            <div className="text-[11px] font-bold text-[var(--canvas-sum)]">问题</div>
            <div className="mt-0.5 text-[12.5px] font-semibold leading-snug text-[var(--canvas-body)]">{problem.label}</div>
          </div>
        )}
        <div className="mb-1 mt-2.5 text-[11px] font-bold text-[var(--canvas-accent-title)]">方案</div>
        {sols.map(it => (
          <div key={it.id} className="flex items-start gap-2.5 rounded-[8px] px-0.5 py-1.5">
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
          <div className={'flex items-start gap-2.5 py-2 ' + (i > 0 ? 'border-t border-[var(--canvas-rule)]' : '')}>
            <span className="mt-[7px] h-[5px] w-[5px] flex-none rounded-full bg-[var(--canvas-accent)]" />
            <span className="flex-1 text-[12.5px] leading-relaxed text-[var(--canvas-body)]">{it.label}</span>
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
          {data.onReadOrigin && (
            <div className="mx-3.5 border-t border-dashed border-[var(--canvas-rule)] py-2">
              <button
                type="button"
                className="nodrag flex items-center gap-1.5 text-[11.5px] font-bold text-[var(--leaf,#8a6d3b)] hover:underline"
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
