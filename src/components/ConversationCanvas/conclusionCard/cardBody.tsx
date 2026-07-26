/**
 * 各版式卡正文（一卡 = 一种逻辑关系）。从 ConclusionCardNode.tsx 拆出。
 * 容器版式（points / chain）：板块行 SectionRow，可编辑、要点可挂一层内联子卡。
 * 只读遗留版式（对比 / 单元 / 问题→方案 / 指标 / 分类层级）：照常渲染，不进编辑模式。
 */
import { useEffect, useRef, useState } from 'react';
import { MessageCirclePlus, Plus } from 'lucide-react';
import type { NodeSubCard } from '@/services/canvasService';
import { EditableText, EditOps, InlineAdd, LayoutPicker } from './editPrimitives';
import { LoopNote, SubCardView, fillTemplate, subCardSkeleton } from './subCard';
import { ARCH_LABEL } from './meta';
import type { CardItem, ConclusionCardData } from './types';

function bySlot(items: CardItem[], slot: string): CardItem[] {
  return items.filter(i => (i.slot ?? '') === slot);
}
const firstSlot = (items: CardItem[], slot: string): CardItem | undefined =>
  items.find(i => (i.slot ?? '') === slot);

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
