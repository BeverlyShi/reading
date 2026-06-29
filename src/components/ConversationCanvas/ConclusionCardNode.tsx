/**
 * ConclusionCardNode.tsx — BEV-285 / 阶段2：结论卡渲染（岛模式）。
 *
 * 一个 archetype != null 的簇在岛模式下渲成「一张结论卡」：结论先行(headline) + 按版式排布的要点；
 * 点要点 → 右侧抽屉下钻溯源（ConclusionDrillDrawer）。视觉用 app 的 --canvas-* 主题变量，
 * 与交互原型 prototype/结论卡-全流程原型.html 同款语言（要点式/清单枢纽/链路/对比/单元/问题方案）。
 *
 * 旧「节点+边」图簇（archetype == null）不走这里，仍由 clusterTitleNode / clusterGroup 渲染。
 */

import { memo } from 'react';
import { ChevronRight, X } from 'lucide-react';
import type { CanvasArchetype, NodeDetail, Section } from '@/services/canvasService';

// ── 布局尺寸估算（喂给 islandLayout 的 boxSizeOf，保证卡不与邻居重叠）──
const CARD_W = 340;
const CARD_W_WIDE = 392; // 对比式两栏更宽
const HEAD_H = 104;       // 主题 + 结论
const ITEM_H = 60;        // 单条要点高度估算

export function estimateCardSize(archetype: CanvasArchetype, itemCount: number): { w: number; h: number } {
  const n = Math.max(itemCount, 1);
  if (archetype === 'contrast') {
    const perCol = Math.ceil(n / 2);
    return { w: CARD_W_WIDE, h: HEAD_H + perCol * ITEM_H + 56 };
  }
  if (archetype === 'unit') return { w: CARD_W, h: HEAD_H + 120 };
  return { w: CARD_W, h: HEAD_H + n * ITEM_H + 24 };
}

// ── 数据契约（index.tsx 装配时填充）──
export interface CardItem {
  id: string;
  label: string;
  slot: string | null;
  hasDrill: boolean;
}
export interface ConclusionCardData {
  clusterId: string;
  title: string | null;
  headline: string | null;
  archetype: CanvasArchetype;
  items: CardItem[];
  isSelected?: boolean;
  isPlacing?: boolean;
  onOpenDrill: (nodeId: string) => void;
}

const ARCH_LABEL: Record<CanvasArchetype, string> = {
  points: '要点式', hublist: '清单·枢纽式', chain: '链路式',
  contrast: '对比式', unit: '单元式', problem_solution: '问题 → 方案',
};

// ── 可点要点行（通用）──
function Row({ item, index, onOpen }: { item: CardItem; index?: number; onOpen: (id: string) => void }) {
  const clickable = item.hasDrill;
  return (
    <div
      className={
        'group/row flex items-start gap-2.5 rounded-[10px] px-2.5 py-2 ' +
        (clickable ? 'nodrag cursor-pointer hover:bg-[var(--canvas-accent-soft)]' : '')
      }
      onPointerDown={clickable ? e => e.stopPropagation() : undefined}
      onClick={clickable ? e => { e.stopPropagation(); onOpen(item.id); } : undefined}
    >
      {typeof index === 'number' && (
        <span className="mt-0.5 flex h-[18px] w-[18px] flex-none items-center justify-center rounded-full bg-[var(--canvas-accent-soft)] text-[10px] font-bold text-[var(--canvas-accent-title)]">{index + 1}</span>
      )}
      <span className="flex-1 text-[12.5px] leading-snug text-[var(--canvas-body)]">{item.label}</span>
      {clickable && <ChevronRight className="mt-0.5 h-3.5 w-3.5 flex-none text-[var(--canvas-sum)] transition-transform group-hover/row:translate-x-0.5 group-hover/row:text-[var(--canvas-accent)]" />}
    </div>
  );
}

function bySlot(items: CardItem[], slot: string): CardItem[] {
  return items.filter(i => (i.slot ?? '') === slot);
}

// ── 各版式正文 ──
function CardBody({ data }: { data: ConclusionCardData }) {
  const { archetype, items, onOpenDrill } = data;

  if (archetype === 'contrast') {
    const left = bySlot(items, 'left');
    const right = bySlot(items, 'right');
    const col = (list: CardItem[]) => (
      <div className="flex-1 overflow-hidden rounded-[10px] border border-[var(--canvas-rule)]">
        {list.map(it => (
          <div key={it.id}
            className={'border-b border-[var(--canvas-rule)] px-2.5 py-2 text-[12px] leading-snug text-[var(--canvas-body)] last:border-b-0 ' + (it.hasDrill ? 'nodrag cursor-pointer hover:bg-[var(--canvas-accent-soft)]' : '')}
            onPointerDown={it.hasDrill ? e => e.stopPropagation() : undefined}
            onClick={it.hasDrill ? e => { e.stopPropagation(); onOpenDrill(it.id); } : undefined}>
            {it.label}
          </div>
        ))}
      </div>
    );
    return (
      <div className="flex items-start gap-2 px-2 pb-2">
        {col(left)}
        <span className="mt-3 flex-none rounded-full border border-[var(--canvas-rule)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--canvas-sum)]">VS</span>
        {col(right)}
      </div>
    );
  }

  if (archetype === 'chain') {
    const steps = items;
    return (
      <div className="flex flex-col px-2 pb-2">
        {steps.map((it, i) => (
          <div key={it.id}>
            <div
              className={'rounded-[10px] border border-[var(--canvas-rule)] bg-[var(--canvas-node)] px-3 py-2 shadow-sm ' + (it.hasDrill ? 'nodrag cursor-pointer hover:border-[var(--canvas-accent)]' : '')}
              onPointerDown={it.hasDrill ? e => e.stopPropagation() : undefined}
              onClick={it.hasDrill ? e => { e.stopPropagation(); onOpenDrill(it.id); } : undefined}>
              <div className="flex items-center gap-2">
                <span className="flex h-[18px] w-[18px] flex-none items-center justify-center rounded-md bg-[var(--canvas-accent)] text-[10px] font-bold text-white">{i + 1}</span>
                <span className="flex-1 text-[12.5px] font-semibold leading-snug text-[var(--canvas-body)]">{it.label}</span>
              </div>
            </div>
            {i < steps.length - 1 && <div className="mx-auto my-1 h-3 w-px bg-[var(--canvas-rule)]" />}
          </div>
        ))}
      </div>
    );
  }

  if (archetype === 'hublist') {
    const hub = bySlot(items, 'hub')[0];
    const rest = items.filter(i => i.id !== hub?.id);
    return (
      <div className="px-2 pb-2">
        {hub && (
          <div
            className={'mb-1.5 rounded-[10px] border border-[var(--canvas-accent)] bg-[var(--canvas-accent-soft)] px-3 py-2 ' + (hub.hasDrill ? 'nodrag cursor-pointer' : '')}
            onPointerDown={hub.hasDrill ? e => e.stopPropagation() : undefined}
            onClick={hub.hasDrill ? e => { e.stopPropagation(); onOpenDrill(hub.id); } : undefined}>
            <div className="text-[10px] font-bold text-[var(--canvas-accent-title)]">枢纽</div>
            <div className="mt-0.5 text-[12.5px] font-semibold leading-snug text-[var(--canvas-body)]">{hub.label}</div>
          </div>
        )}
        {rest.map(it => <Row key={it.id} item={it} onOpen={onOpenDrill} />)}
      </div>
    );
  }

  if (archetype === 'problem_solution') {
    const problem = bySlot(items, 'problem')[0];
    const solution = items.filter(i => i.id !== problem?.id);
    return (
      <div className="px-2 pb-2">
        {problem && (
          <div
            className={'mb-1.5 rounded-[10px] border border-[var(--canvas-rule)] bg-[var(--canvas-th)] px-3 py-2 ' + (problem.hasDrill ? 'nodrag cursor-pointer' : '')}
            onPointerDown={problem.hasDrill ? e => e.stopPropagation() : undefined}
            onClick={problem.hasDrill ? e => { e.stopPropagation(); onOpenDrill(problem.id); } : undefined}>
            <div className="text-[10px] font-bold text-[var(--canvas-sum)]">问题</div>
            <div className="mt-0.5 text-[12.5px] font-semibold leading-snug text-[var(--canvas-body)]">{problem.label}</div>
          </div>
        )}
        <div className="mb-1 text-[10px] font-bold tracking-wide text-[var(--canvas-sum)]">方案</div>
        {solution.map((it, i) => <Row key={it.id} item={it} index={i} onOpen={onOpenDrill} />)}
      </div>
    );
  }

  if (archetype === 'unit') {
    const u = items[0];
    return (
      <div className="px-3 pb-3">
        {u && (
          <div
            className={'rounded-[12px] border border-[var(--canvas-rule)] px-4 py-4 text-center ' + (u.hasDrill ? 'nodrag cursor-pointer hover:border-[var(--canvas-accent)]' : '')}
            onPointerDown={u.hasDrill ? e => e.stopPropagation() : undefined}
            onClick={u.hasDrill ? e => { e.stopPropagation(); onOpenDrill(u.id); } : undefined}>
            <div className="text-[14px] font-semibold leading-snug text-[var(--canvas-body)]">{u.label}</div>
          </div>
        )}
      </div>
    );
  }

  // points（默认）
  return (
    <div className="px-2 pb-2">
      {items.map((it, i) => <Row key={it.id} item={it} index={i} onOpen={onOpenDrill} />)}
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
      </div>
      {data.headline && (
        <div className="px-3.5 pb-2.5 pt-2 text-[14.5px] font-bold leading-snug text-[var(--canvas-body)]">
          <span className="mr-1.5 inline-block -translate-y-px rounded-md bg-[var(--canvas-accent)] px-1.5 py-0.5 align-middle text-[10px] font-bold text-white">结论</span>
          {data.headline}
        </div>
      )}
      <div className="mx-3.5 mb-1 h-px bg-[var(--canvas-rule)]" />
      <CardBody data={data} />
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
