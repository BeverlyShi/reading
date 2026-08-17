/**
 * SubtopicDetailPanel.tsx — BEV-295：子话题详情面板（取代子簇胶囊「就地展开」）。
 *
 * 背景：子簇（parentClusterId != null）以「子话题」胶囊落在画布上。旧交互点胶囊 = 就地展开成
 * 完整挂卡，链路式长内容原地铺开会撑爆画布（「满屏都是这个节点」）。改为点胶囊进本面板：
 * 覆盖画布区（不侵占右侧 Agent 栏），右侧阅读栏用 ConclusionCardContent 完整读一张卡。
 *
 * 导航（层级 + 定位 + 跳转）由「可折叠子树」ClusterSubtreeNav 承载。合一策略（BEV-295）：
 *  - 主题镜头：面板不自渲子树（showTree=false），改由左栏「大纲」收敛为该簇子树来导航（OutlineSidebar 复用同款 ClusterSubtreeNav）。
 *    大纲以三档停靠 rail 呈现（useDetailDockState + DetailOutlineRail）。
 *  - 单书镜头：无左栏大纲，面板自渲子树（showTree=true）作兜底。
 *
 * 交互原型：prototype/子话题详情页-方案G-子树导航-原型.html
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, ListTree } from 'lucide-react';
import type { CanvasCluster, CanvasMaterial, CanvasNode, NodeDetail, Section } from '@/services/canvasService';
import type { ClusterTreeNode } from './canvasTree';
import { CanvasNodeReadContent } from './CanvasNode';
import { CanvasNodeEditContent, MaterialSections } from './canvasNodeSections';
import { EditableText } from './canvasNodePrimitives';
import { ConclusionCardContent, type ConclusionCardData } from './ConclusionCardNode';
import { useDetailDockState } from './hooks/useDetailDockState';
import { DetailOutlineRail } from './DetailOutlineRail';

/** 一个子树节点下辖的后代簇总数（不含自身）。子簇胶囊/树节点的「簇·N」规模信号。 */
export function subtreeCount(node: ClusterTreeNode): number {
  return node.children.reduce((n, c) => n + 1 + subtreeCount(c), 0);
}

/** 从根到 targetId 的祖先 id 链（含 target 自身），用于展开当前节点的所有祖先。 */
function pathToNode(node: ClusterTreeNode, targetId: string, acc: string[] = []): string[] | null {
  if (node.id === targetId) return [...acc, node.id];
  for (const c of node.children) {
    const r = pathToNode(c, targetId, [...acc, node.id]);
    if (r) return r;
  }
  return null;
}

type TreeRowVariant = 'float' | 'rail';

function TreeRow({
  node, depth, currentId, clusterById, expanded, onToggle, onNavigate, variant = 'float',
}: {
  node: ClusterTreeNode;
  depth: number;
  currentId: string;
  clusterById: Map<string, CanvasCluster>;
  expanded: Set<string>;
  onToggle: (id: string) => void;
  onNavigate: (id: string) => void;
  variant?: TreeRowVariant;
}) {
  const cluster = clusterById.get(node.id);
  const hasKids = node.children.length > 0;
  const isOpen = expanded.has(node.id);
  const isCurrent = node.id === currentId;
  const cnt = hasKids ? subtreeCount(node) : 0;
  const kind = depth === 0 ? '母簇' : '子话题';

  // rail 变体：缩进 12px/级、小字号
  const isRail = variant === 'rail';
  const paddingLeft = 6 + depth * (isRail ? 12 : 14);
  const textSize = isRail ? 'text-[12px]' : 'text-[13px]';

  return (
    <div>
      <div
        className={
          `group flex cursor-pointer items-center gap-1 rounded-lg py-1.5 pr-2 leading-tight transition-colors ${textSize} ` +
          (isCurrent
            ? 'bg-[var(--canvas-accent-soft)] font-bold text-[var(--canvas-accent-title)]'
            : 'text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)]')
        }
        style={{ paddingLeft }}
        onClick={() => onNavigate(node.id)}
      >
        {/* 有子项渲箭头，无子项渲占位 */}
        {hasKids ? (
          <button
            type="button"
            aria-label={isOpen ? '折叠' : '展开'}
            className="flex h-4 w-4 flex-none items-center justify-center text-[var(--canvas-sum)] hover:text-[var(--canvas-accent)]"
            onClick={e => { e.stopPropagation(); onToggle(node.id); }}
          >
            {isOpen ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
          </button>
        ) : (
          <button
            type="button"
            className="flex h-4 w-4 flex-none items-center justify-center invisible"
          />
        )}
        <span className={'h-[6px] w-[6px] flex-none rounded-full ' + (isCurrent ? 'bg-[var(--canvas-accent)]' : 'bg-[var(--canvas-rule)]')} />
        {/* rail 变体：两行完整换行，无截断；float 变体：单行截断 */}
        <span className={`min-w-0 flex-1 ${isRail ? 'line-clamp-2' : 'truncate'}`}>
          {cluster?.title || '未命名'}
        </span>
        {/* rail 变体：仅有子条目出簇·N 徽章 */}
        {(!isRail || hasKids) && (
          <span className={'flex-none rounded px-1.5 py-px text-[10px] font-bold ' + (isCurrent ? 'bg-[var(--canvas-node)] text-[var(--canvas-accent-title)]' : 'bg-[var(--canvas-th)] text-[var(--canvas-sum)]')}>
            {hasKids ? `簇·${cnt}` : kind}
          </span>
        )}
      </div>
      {hasKids && isOpen && (
        <div>
          {node.children.map(c => (
            <TreeRow key={c.id} node={c} depth={depth + 1} currentId={currentId}
              clusterById={clusterById} expanded={expanded} onToggle={onToggle} onNavigate={onNavigate} variant={variant} />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 可折叠子树导航——「整棵簇（以顶层祖先为根）+ 当前节点高亮 + 逐层下钻」。
 * 详情面板（单书兜底）与左栏大纲（主题镜头收敛态）共用，保证两处层级视图口径一致。
 * 当前节点的祖先链恒展开；其余节点默认展开，除非用户手动折叠（collapsedIds）。
 */
export function ClusterSubtreeNav({
  root, currentId, clusterById, collapsedIds, onToggleCollapse, onNavigate, variant = 'float',
}: {
  root: ClusterTreeNode;
  currentId: string;
  clusterById: Map<string, CanvasCluster>;
  collapsedIds: Set<string>;
  onToggleCollapse: (id: string) => void;
  onNavigate: (id: string) => void;
  variant?: TreeRowVariant;
}) {
  const expanded = useMemo(() => {
    const anc = new Set(pathToNode(root, currentId) ?? [root.id]);
    const set = new Set<string>();
    const walk = (n: ClusterTreeNode) => {
      if (anc.has(n.id) || !collapsedIds.has(n.id)) set.add(n.id);
      n.children.forEach(walk);
    };
    walk(root);
    return set;
  }, [root, currentId, collapsedIds]);
  return (
    <TreeRow node={root} depth={0} currentId={currentId} clusterById={clusterById}
      expanded={expanded} onToggle={onToggleCollapse} onNavigate={onNavigate} variant={variant} />
  );
}

/** 折叠除当前节点祖先链外的全部容器节点（「全部折叠」用）。 */
export function collapseAllExceptPath(root: ClusterTreeNode, currentId: string): Set<string> {
  const anc = new Set(pathToNode(root, currentId) ?? []);
  const next = new Set<string>();
  const walk = (n: ClusterTreeNode) => {
    if (n.children.length && !anc.has(n.id)) next.add(n.id);
    n.children.forEach(walk);
  };
  walk(root);
  return next;
}

export function SubtopicDetailPanel({
  root, currentId, clusterById, readerData, cardNodes, materials, showTree,
  collapsedIds, onToggleCollapse, onCollapseAll, onNavigate, onClose,
  onSaveNode, onSaveClusterTitle, onSaveMaterial, onAddMaterial, onDeleteMaterial,
}: {
  /** 当前簇所属整棵簇的根（顶层祖先）的森林节点。 */
  root: ClusterTreeNode;
  currentId: string;
  clusterById: Map<string, CanvasCluster>;
  /** 当前簇的完整阅读数据（上层按画布同款装配，read-only）。null = 该簇无结论卡内容。 */
  readerData: ConclusionCardData | null;
  /** BEV-297 统一卡片簇的成员节点（按 orderIndex 排序）；与 readerData 互斥。 */
  cardNodes?: CanvasNode[] | null;
  /** 大纲 2.0 批次二：本观点的材料（按 orderIndex 排序），每条渲成一个积木分节。 */
  materials?: ReadonlyArray<CanvasMaterial>;
  /** 是否自渲左侧子树。主题镜头 false（改由左栏大纲导航）；单书镜头 true（无大纲，兜底）。 */
  showTree: boolean;
  collapsedIds: Set<string>;
  onToggleCollapse: (id: string) => void;
  onCollapseAll: () => void;
  onNavigate: (id: string) => void;
  onClose: () => void;
  /** 页内编辑（进出进回归·第二步，card 簇专用）：传入即把 cardNodes 渲成可编辑件；缺省只读（策展模式） */
  onSaveNode?: (id: string, label: string, detail: NodeDetail) => void;
  /** 页内改话题标题：传入即顶栏标题双击可改（落 cluster.title） */
  onSaveClusterTitle?: (clusterId: string, title: string) => void;
  /** 改一条材料的积木（= 改这条材料，来源转用户痕迹）；传入即材料区可编辑，缺省只读 */
  onSaveMaterial?: (materialId: string, block: Section) => void;
  /** 材料区「＋ 添加内容」= 手工新增一条材料 */
  onAddMaterial?: (type: Section['type']) => void;
  /** 删一条材料（材料分节自带的删除入口） */
  onDeleteMaterial?: (materialId: string) => void;
}) {
  const current = clusterById.get(currentId);
  const rootTitle = clusterById.get(root.id)?.title || '未命名';
  const containerRef = useRef<HTMLDivElement>(null);
  const dockStateComputed = useDetailDockState(containerRef);
  // 单书镜头（showTree=true）不使用停靠，恒为 'none'；主题镜头（showTree=false）用计算的档位
  const dockState = showTree ? 'none' : dockStateComputed;
  const [tocOpen, setTocOpen] = useState(true);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [outlineCollapsedIds, setOutlineCollapsedIds] = useState<Set<string>>(new Set());
  const toggleOutlineCollapse = useCallback((id: string) => {
    setOutlineCollapsedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);
  // 浮层「点选即关」：大纲项跳转（currentId 变化）后收起浮层。只关不开——
  // 开浮层唯一入口是「大纲」药丸，进详情/档位变窄都不得自动弹浮层盖卡（本次改版要修的问题①）。
  useEffect(() => { setOverlayOpen(false); }, [currentId]);

  return (
    <div
      ref={containerRef}
      className="absolute inset-0 z-30 flex flex-col bg-[var(--canvas-bg,#fbfaf8)]"
    >
      {/* 浮动药丸层：左上「← 返回画布」、右上「大纲」（仅主题镜头） */}
      <div className="pointer-events-none absolute top-4 left-4 right-4 z-40 flex items-center justify-between">
        <button
          type="button"
          className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-[var(--canvas-rule)] bg-[var(--canvas-node)] px-3 py-1.5 text-[13px] font-bold text-[var(--canvas-accent-title)] shadow-sm transition-colors hover:bg-[var(--canvas-accent-soft)] hover:border-[var(--canvas-accent)]"
          onClick={onClose}
        >
          ← 返回画布
        </button>
        {!showTree && (
          <button
            type="button"
            title="研究大纲"
            className={
              'pointer-events-auto inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-[13px] font-bold shadow-sm transition-colors ' +
              (dockState === 'none'
                ? overlayOpen
                  ? 'border-[var(--canvas-accent)] bg-[var(--canvas-accent-soft)] text-[var(--canvas-accent-title)]'
                  : 'border-[var(--canvas-rule)] bg-[var(--canvas-node)] text-[var(--canvas-body)] hover:bg-[var(--canvas-accent-soft)] hover:border-[var(--canvas-accent)]'
                : tocOpen
                  ? 'border-[var(--canvas-accent)] bg-[var(--canvas-accent-soft)] text-[var(--canvas-accent-title)]'
                  : 'border-[var(--canvas-rule)] bg-[var(--canvas-node)] text-[var(--canvas-body)] hover:bg-[var(--canvas-accent-soft)] hover:border-[var(--canvas-accent)]')
            }
            onClick={() => dockState === 'none' ? setOverlayOpen(o => !o) : setTocOpen(o => !o)}
          >
            <ListTree className="h-[15px] w-[15px]" /> 大纲
          </button>
        )}
      </div>

      {/* 主题镜头：整页滚动外层；单书镜头：内层滚动（原状） */}
      <div className={`flex min-h-0 flex-1 ${!showTree ? 'overflow-y-auto detail-panel-scroll' : ''}`}>
        {/* 两列组：正文 + rail（主题镜头时），或正文(单书时) */}
        <div className={`flex justify-center w-full ${dockState === 'tight' ? 'gap-[26px]' : 'gap-11'} ${!showTree ? 'pt-14' : ''}`}>
          {/* 子树导航（单书镜头兜底；主题镜头由左栏大纲承担或浮层，此处不渲染） */}
          {showTree && (
            <div className="flex w-[260px] flex-none flex-col border-r border-[var(--canvas-rule)] bg-[var(--canvas-node)]">
              <div className="flex flex-none items-center justify-between px-4 pb-2 pt-3">
                <span className="min-w-0 truncate text-[11px] font-bold uppercase tracking-wide text-[var(--canvas-sum)]" title={rootTitle}>
                  簇结构 · {rootTitle}
                </span>
                <button
                  type="button"
                  className="flex-none text-[11px] font-semibold text-[var(--canvas-accent)] hover:underline"
                  onClick={onCollapseAll}
                >
                  全部折叠
                </button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-8">
                <ClusterSubtreeNav root={root} currentId={currentId} clusterById={clusterById}
                  collapsedIds={collapsedIds} onToggleCollapse={onToggleCollapse} onNavigate={onNavigate} />
              </div>
            </div>
          )}

          {/* 阅读栏：主体正文列 */}
          <div className={showTree ? 'min-h-0 flex-1 overflow-y-auto' : 'flex-1'}>
            <div className="mx-auto w-full max-w-[640px] px-7 pb-7">
              {/* 标题下沉到页内：徽章 + 22px 加粗标题 + 12px 灰提示 */}
              <div className="mb-5 flex flex-col gap-2">
              <div className="flex items-center gap-1.5">
                <span className="flex-none rounded-md bg-[var(--canvas-accent-soft)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--canvas-accent-title)]">
                  {root.id === currentId ? '母簇' : '子话题'}
                </span>
              </div>
              {onSaveClusterTitle ? (
                <div className="min-w-0 flex-1">
                  <EditableText
                    value={current?.title ?? ''} placeholder="未命名话题" singleLine
                    onCommit={t => onSaveClusterTitle(currentId, t)}
                    className="text-[22px] font-bold text-[var(--canvas-body)]"
                  />
                </div>
              ) : (
                <span className="text-[22px] font-bold text-[var(--canvas-body)]">{current?.title || '未命名'}</span>
              )}
              <div className="text-[12px] text-[var(--canvas-sum)]">
                双击标题可重命名 · Esc 返回画布
              </div>
            </div>

              {/* 正文内容：存量结论卡 / 存量节点的积木照常渲染，材料区与其共存（存量不迁移） */}
              {readerData
                ? <ConclusionCardContent data={readerData} />
                : cardNodes?.map(n => onSaveNode
                    // 页内编辑（第二步）：与画布展开卡同一套编辑语言——双击改字段、积木就地增删改、底部加块
                    ? <CanvasNodeEditContent key={n.id} label={n.label} detail={n.detail}
                        onSave={(label, detail) => onSaveNode(n.id, label, detail)} />
                    : <CanvasNodeReadContent key={n.id} label={n.label} detail={n.detail} />)}
              {/* 材料区（大纲 2.0 批次二）：材料的唯一正式呈现。大纲卡可编辑时恒出（空态即
                  「＋ 添加内容」）；存量结论卡簇没有材料就不出，免得平白多一个空盒子。 */}
              {(materials && materials.length > 0) || (onAddMaterial && !readerData)
                ? <MaterialSections materials={materials ?? []}
                    onSave={onSaveMaterial} onAdd={onAddMaterial} onRemove={onDeleteMaterial} />
                : null}
              {!readerData && !cardNodes?.length && !materials?.length && !onAddMaterial && (
                <div className="rounded-2xl border border-dashed border-[var(--canvas-rule)] p-10 text-center text-[13px] text-[var(--canvas-sum)]">
                  这个子话题还没有结论卡内容。
                </div>
              )}
            </div>
          </div>

          {/* 大纲 rail（主题镜头）：三档停靠或浮层 */}
          {!showTree && (
            <DetailOutlineRail
              dockState={dockState}
              tocOpen={tocOpen}
              overlayOpen={overlayOpen}
              onOverlayToggle={() => setOverlayOpen(o => !o)}
              collapsedIds={outlineCollapsedIds}
              onToggleCollapse={toggleOutlineCollapse}
            />
          )}
        </div>
      </div>
    </div>
  );
}
