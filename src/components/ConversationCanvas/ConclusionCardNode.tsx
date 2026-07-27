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
 *
 * 本文件（卡节点壳层）之外，渲染细节按域拆分到 conclusionCard/：
 *   types（数据契约）· meta（尺寸估算 + 版式标签）· editPrimitives（就地编辑基元）
 *   · subCard（内联子卡递归）· cardBody（各版式正文）。
 */

import { memo, useState } from 'react';
import { Handle, Position } from '@xyflow/react';
import { ChevronDown, BookOpen, MessageCirclePlus, Pencil } from 'lucide-react';
import { EdgeHandles, NodeTools } from './canvasNodePrimitives';
import { EditableText } from './conclusionCard/editPrimitives';
import { CardBody } from './conclusionCard/cardBody';
import { ARCH_LABEL } from './conclusionCard/meta';
import type { ConclusionCardData } from './conclusionCard/types';

// ── 向后兼容 re-export：外部（useIslandLayout / SubtopicDetailPanel / useCanvasNodes / 测试等）沿用旧入口 ──
export { estimateCardSize, ARCH_LABEL } from './conclusionCard/meta';
export { CardBody } from './conclusionCard/cardBody';
export type { CardItem, ConclusionCardData } from './conclusionCard/types';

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
            'nopan select-none flex items-center gap-2 h-10 w-full overflow-hidden cursor-pointer rounded-xl border bg-[var(--canvas-node)] px-3 shadow-sm transition-shadow hover:shadow-md ' +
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
          <EdgeHandles />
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
      <EdgeHandles />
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
