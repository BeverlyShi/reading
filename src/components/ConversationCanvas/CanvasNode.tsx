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
 *
 * 大纲 2.0（阶段 3b）：
 * - 卡片双形态：按簇 node_kind 分支——问题卡浅暖底 `#FFF7EA` + 暖边 `#E7BA78`，观点卡不变；
 *   卡上不出类型标签，其余（选中/拖动/层级/材料）两者完全一致。
 * - 材料：卡底「N 条材料」入口，点开就地铺开正文（不开浮窗），展开态存簇级 card_expanded。
 *
 * 结构拆分（纯搬家）：基础件（类型/把手/EditableText）在 canvasNodePrimitives；积木渲染/编辑器/
 * CanvasNodeReadContent 在 canvasNodeSections；本文件保留卡壳（工具条/角标/融合正文/加块）与主组件。
 */

import { memo, Fragment, useRef, useEffect } from 'react';
import { type NodeProps } from '@xyflow/react';
import {
  ChevronRight, Layers, MessageSquareText,
} from 'lucide-react';
import type { NodeDetail, Section } from '@/services/canvasService';
import type { MergeMember, FusedSection } from './canvasMergeView';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { EditableText, EdgeHandles, NodeTools, type CanvasRFNode } from './canvasNodePrimitives';
import { AddSection, SectionBlock, SectionEditor, defaultSection } from './canvasNodeSections';

// 对外接口保持不变：把拆到子文件的公共符号在本模块原样再导出（import 站点零改动）。
export { EditableText, EdgeHandles, EDGE_HANDLE_SIDES, NodeTools } from './canvasNodePrimitives';
export type { CanvasNodeData, CanvasRFNode, EdgeHandleSide } from './canvasNodePrimitives';
export { CanvasNodeReadContent } from './canvasNodeSections';

// 卡内「＋ 添加内容」（AddSection）已搬入 canvasNodeSections（画布卡与详情页共用），此处仅导入。

// hover 工具条 NodeTools 已下沉 canvasNodePrimitives（BEV-333：子簇胶囊复用），本文件顶部原样再导出。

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
              ? <span className="flex-none rounded bg-[var(--canvas-accent-tint)] px-1 text-[10px] font-semibold text-[var(--canvas-accent-title)]">主</span>
              : <span className="flex-none max-w-[7rem] truncate text-[10px] text-[var(--canvas-sum)]" title={m.sourceBookTitle ? `《${m.sourceBookTitle}》` : undefined}>{m.sourceBookTitle ? `《${m.sourceBookTitle}》` : (m.batchOrdinal > 0 ? `第${m.batchOrdinal}次` : '')}</span>}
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

// 大纲 2.0：Agent 建的大纲节点 detail_json 恒为 NULL（见 lib.rs create_node），卡内容只有陈述句。
// 这类卡必须走完整卡壳渲染，故补一个合法空 detail；只读共享安全（编辑路径均以展开新对象落库）。
const EMPTY_CARD_DETAIL: NodeDetail = { role: 'point', summary: '', sections: [] };

function CanvasNodeCompInner({ id, data, selected: rfSelected }: NodeProps<CanvasRFNode>) {
  // 带陈述句的卡（cardTitle 非空）不允许掉进下面的「旧节点无 detail」小胶囊回退——
  // 那是给存量老数据的兼容层，大纲节点进去会渲成 112px 截断胶囊且与布局估高不符（行距拉空）。
  const detail = data.detail ?? (data.cardTitle != null ? EMPTY_CARD_DETAIL : null);
  const selected = data.selected ?? rfSelected;
  const editable = !!data.editable;
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 卸载清理：220ms 延迟打开详情的定时器不得在组件卸载后迟发
  useEffect(() => () => { if (clickTimerRef.current) clearTimeout(clickTimerRef.current); }, []);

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

  // BEV-297+：统一卡片簇（'card'）卡头——渲「陈述句」(cardTitle=cluster.title) 而非结论(label)，
  // 折叠态只剩陈述句、隐藏摘要；展开态才显示「摘要 + 积木」（结论不再上卡，仅详情面板可见）。
  const isCard = data.cardTitle != null;
  // BEV-333 公民统一：节点必属簇（游离节点已退役），卡头恒卡壳。
  // 折叠=完整陈述句（多行）；展开=陈述句 + 摘要 + 积木（与卡片展开同层级）。标题存 label（非簇 title）。
  const isPill = isCard; // 公民统一后节点必属簇，freePill 兼容层已随游离节点拆除
  // 卡片可展开的判据：card 有摘要或积木即可展开；存量节点沿用「有积木」。
  const showChevron = isCard ? (!!detail.summary || hasSections) : hasSections;
  // 标题栏下边线：其下有内容才画（card 折叠态标题栏即卡底，不画分隔线）。
  const showSummary = !isPill || expanded;
  const headBorder = isPill ? expanded : true;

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

  // 大纲 2.0：问题卡 = 浅暖底 + 暖边 + 暖字（PRD 12.7 / DESIGN_SPEC 5.0），其余交互与观点卡完全一致；
  // 卡上不出「问题」字样——形态只靠颜色区分。
  const isQuestion = data.nodeKind === 'question';
  // 大纲 2.0 阶段 4：Agent 变更标记（DESIGN_SPEC 9.3）——绿边框 #79B797 + 右上角 7px #31905D 变更点。
  // 边框色盖过观点 / 问题的常规边框（本次动过是更强的信息），底色与文字不动，形态语义不受影响。
  const changed = !!data.changed;
  const pillBorderCls = changed
    ? 'border-[#79b797]'
    : isQuestion ? 'border-[var(--canvas-question-bd)]' : 'border-[var(--canvas-rule)]';
  const pillBgCls = isQuestion ? 'bg-[var(--canvas-question-bg)]' : 'bg-[var(--canvas-node)]';
  const titleColorCls = isQuestion ? 'text-[var(--canvas-question-tx)]' : 'text-[var(--canvas-body)]';
  // 材料（大纲 2.0）：卡底数量入口 + 就地展开正文；展开态复用簇级 card_expanded 开关（落库）。
  const materials = data.materials ?? [];
  const showMaterials = isCard && materials.length > 0;
  const materialsOpen = !!data.materialsExpanded;
  // 关系（大纲 2.0 · PRD 12.4）：卡底第二个数量入口。本期纯展示，点击聚焦待 12.5 关系聚焦实现。
  const relationCount = data.relationCount ?? 0;
  const showRelations = isCard && relationCount > 0;
  const showBottomEntries = showMaterials || showRelations;

  const stateCls = expanded ? 'shadow-[var(--canvas-shadow-lg)]' : 'shadow-[var(--canvas-shadow)] hover:shadow-[var(--canvas-shadow-lg)]';
  const selectedCls = selected ? 'ring-2 ring-[var(--canvas-accent)]/45 ring-offset-1 ring-offset-background' : '';
  // 方案A：card 母簇卡头 = 白底、淡边、圆角的卡壳；大纲 2.0 起正文是完整陈述句（多行 12px/1.55）。
  // 存量节点保持旧壳（圆角 xl=14px）。
  const radiusCls = 'rounded-xl';
  // hover 微交互（PRD 12.8）：上移 1px + 边框加深 + 阴影略增强。位移走 CSS transform（不改布局盒，
  // 不触发 React Flow 重测量），reduced-motion 降级见 canvas.css。
  const hoverCls = isPill ? (isQuestion ? 'canvas-card canvas-card-question ' : 'canvas-card ') : '';

  return (
    <div className={'group relative transition-shadow ' + radiusCls + ' ' + hoverCls + (isPill ? 'w-[340px] ' : (expanded ? 'w-[272px] ' : 'w-[248px] ')) + `${stateCls} ${selectedCls}`}>
      <NodeTools
        id={id}
        onReadOrigin={data.hasSource ? data.onReadOrigin : undefined}
        onAsk={data.onAskFollowup}
        onDelete={effEditable ? (isCard && data.onDeleteNodeRow && data.clusterId ? (_id: string) => data.onDeleteNodeRow!(data.clusterId!) : data.onDeleteNode) : undefined}
      />
      <EdgeHandles />

      {/* Agent 变更点：卡右上角一颗白描边小绿点，与蓝色选中环井水不犯河水（PRD 12.7 最后一行） */}
      {changed && (
        <span
          data-testid="agent-change-dot"
          title="Agent 本次改动"
          className="pointer-events-none absolute right-[9px] top-[9px] z-10 h-[7px] w-[7px] rounded-full border-2 border-white bg-[#31905d]"
        />
      )}

      {/* 内层容器：card 用白底淡边卡壳（无左色轴）；存量保留钴蓝左色条。圆角靠子块自身控制。
          大纲 2.0：折叠态不再锁 40px 定高——高度由完整陈述句的行数自撑（布局估高同口径，
          见 canvasLayout.estimateCardHeadHeight）。canvas-card-shell 供 hover 边框加深选中。 */}
      <div
        className={'overflow-hidden border ' + (isPill ? 'canvas-card-shell ' + pillBgCls : 'bg-[var(--canvas-node)]') + ' ' + radiusCls + ' ' + (isPill ? pillBorderCls : 'border-[var(--canvas-node-bd)] border-l-[3px] border-l-[var(--canvas-accent)]')}
      >
        {/* card 卡头：整个区域单击打开详情页；陈述句双击改名（EditableText 支持）。
            延迟法：onClick 里 setTimeout ~220ms 后触发打开，onDoubleClick 进编辑时 clearTimeout 取消。
            大纲 2.0（PRD 12.4 / 12.7）：观点 / 问题陈述完整多行展示（不截断、不 clamp），
            正文 12px/1.55；徽章（×N / 另N处 / +N）与首行顶对齐。 */}
        {isPill ? (
          <div
            // nopan：本行是自定义拖动（useCardDrag）的抓取面——不加会被 React Flow 的画布平移
            // 抢走手势（两套系统同时听 pointerdown，平移赢 → 拖卡变成拖画布）
            className="nopan select-none flex items-start gap-2 px-3 py-2.5"
            role="button"
            tabIndex={0}
            onPointerDown={(e) => {
              // BEV-333：卡片拖动；抓取面用 select-none 阻止浏览器原生文本选区，保住单击与双击
              if ((e.target as HTMLElement).closest('.nodrag, input, button, [contenteditable]')) return;
              data.onDragPointerDown?.(e);
            }}
            onClick={() => {
              if (clickTimerRef.current) return; // 编辑中，容器 onClick 不触发
              clickTimerRef.current = setTimeout(() => {
                clickTimerRef.current = null;
                data.onToggleExpand?.(id);
              }, 220);
            }}
            onDoubleClick={() => {
              if (clickTimerRef.current) { clearTimeout(clickTimerRef.current); clickTimerRef.current = null; }
            }}
          >
            <div className="min-w-0 flex-1">
              {effEditable ? (
                <EditableText
                  value={isCard ? (data.cardTitle ?? '') : data.label}
                  placeholder={isCard ? '未命名话题' : '未命名'} singleLine
                  autoEdit={!!data.autoFocusTitle}
                  onEditStart={() => data.onSelect?.(id)}
                  // 卡头陈述句存簇 title；游离 pill 标题存节点 label
                  onCommit={isCard ? (t => data.onSaveCardTitle?.(t)) : saveLabel}
                  className={'whitespace-pre-wrap break-words text-xs font-semibold leading-[1.55] ' + titleColorCls}
                />
              ) : (
                <span className={'block whitespace-pre-wrap break-words text-xs font-semibold leading-[1.55] ' + titleColorCls}>{isCard ? data.cardTitle : data.label}</span>
              )
              }
            </div>
            {merge && (
              <MergeBadge count={merge.count} members={merge.members} onUnmerge={data.onUnmergeMember} onSetPrimary={data.onSetMergePrimary} />
            )}
            {!merge && !!data.crossRef && data.crossRef > 0 && (
              <span
                title="同一概念的不同侧面，另有提及"
                className="flex-none rounded-md bg-[var(--canvas-chip-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--canvas-sum)]"
              >另{data.crossRef}处</span>
            )}
            {/* BEV-305：折叠簇的隐藏后代计数，pill 内右侧（margin-left auto） */}
            {!!data.hiddenDescendants && data.hiddenDescendants > 0 && (
              <span
                title={`已收起 ${data.hiddenDescendants} 个子话题，点左侧站点展开`}
                className="ml-auto flex-none rounded-full px-2 py-0.5 text-[10px] font-semibold text-[var(--canvas-accent)]"
                style={{ background: 'color-mix(in srgb, var(--canvas-accent) 12%, var(--canvas-node))' }}
              >+{data.hiddenDescendants}</span>
            )}
          </div>
        ) : (
          /* 存量卡头（非 card 分支）保留原样式 */
          <div className={'flex items-start gap-2 bg-[var(--canvas-accent-tint)] px-3 py-2 ' + (headBorder ? 'border-b border-[var(--canvas-node-bd)]' : '')}>
            <span className="mt-1 h-2 w-2 flex-none rounded-full bg-[var(--canvas-accent)]" />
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
                className="flex-none rounded-md bg-[var(--canvas-chip-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--canvas-sum)]"
              >另{data.crossRef}处</span>
            )}
            {showChevron && (
              <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); data.onToggleExpand?.(id); }} className="nodrag mt-0.5 flex-none text-muted-foreground">
                <ChevronRight className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-90' : ''}`} />
              </button>
            )}
          </div>
        )}

        {/* 摘要：存量节点常驻；card 仅展开态显示（折叠只剩话题标题，见 isCard/showSummary） */}
        {showSummary && (
          <div className="px-3 pt-2 pb-2 text-xs leading-relaxed text-[var(--canvas-sum)]">
            {effEditable ? (
              <EditableText value={detail.summary} placeholder="一句话摘要…" onEditStart={() => data.onSelect?.(id)} onCommit={setSummary} className="text-[var(--canvas-sum)]" />
            ) : (
              <p className={expanded ? '' : 'line-clamp-3'}>{detail.summary}</p>
            )}
          </div>
        )}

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

        {/* 卡底双入口（大纲 2.0 · PRD 12.4）：材料数量 + 关系数量同一行。
            「N 条材料」点开就地铺开归纳材料正文，展开态存簇级 card_expanded（与结论卡同一个
            持久化开关），故刷新后仍保持展开；「N 条关系」本期纯展示（关系聚焦见 PRD 12.5）。 */}
        {showBottomEntries && (
          <div className="border-t border-[var(--canvas-rule)]">
            <div className="flex items-center gap-3 px-3 py-1 text-[11px] tabular-nums text-[var(--canvas-sum)]">
              {showMaterials && (
                <button
                  type="button"
                  onPointerDown={e => e.stopPropagation()}
                  onClick={e => { e.stopPropagation(); if (data.clusterId) data.onToggleMaterials?.(data.clusterId); }}
                  title={materialsOpen ? '收起材料' : '展开材料'}
                  className="nodrag flex items-center gap-1 text-left transition-colors hover:text-[var(--canvas-accent-title)]"
                >
                  <ChevronRight className={`h-3 w-3 transition-transform ${materialsOpen ? 'rotate-90' : ''}`} />
                  {materials.length} 条材料
                </button>
              )}
              {showRelations && (
                <span title="与其他观点的语义关系">{relationCount} 条关系</span>
              )}
            </div>
            {showMaterials && materialsOpen && (
              <ul className="space-y-1 px-3 pb-2">
                {materials.map(m => (
                  <li key={m.id} className="border-l-2 border-[var(--canvas-rule)] pl-2 text-[12px] leading-[1.55] text-[var(--canvas-sum)]">
                    {m.content}
                  </li>
                ))}
              </ul>
            )}
          </div>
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
