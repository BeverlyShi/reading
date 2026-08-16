/**
 * canvasNodePrimitives.tsx — CanvasNode 的基础件（从 CanvasNode.tsx 纯搬家，零行为改动）
 *
 * 职责：① 节点数据契约 `CanvasNodeData` / RF 节点类型 `CanvasRFNode`；
 *       ② 四边连线把手 `EdgeHandles`（BEV-213）；③ 就地编辑基元 `EditableText`（BEV-153）。
 * 这些是渲染件/编辑件/主组件共用的底座，独立成文件供 CanvasNode.tsx 与 canvasNodeSections.tsx 引用。
 */
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { Handle, Position, type Node } from '@xyflow/react';
import { BookOpen, CornerDownRight, Trash2 } from 'lucide-react';
import type { ClusterNodeKind, NodeDetail } from '@/services/canvasService';
import type { MergeMember, FusedSection } from './canvasMergeView';

// hover 工具条：看原文 + 深入追问 + 删除（浮于节点上方）。CanvasNode（成员行/卡头）与
// ConclusionCardNode（子簇胶囊）共用——两处按钮集合与语义必须一致，故从 CanvasNode.tsx 搬来共享文件。
// 依赖外层容器带 `group relative`：group-hover 显形、absolute bottom-full 定位。
export function NodeTools({ id, onReadOrigin, onAsk, onDelete }: { id: string; onReadOrigin?: (id: string) => void; onAsk?: (id: string) => void; onDelete?: (id: string) => void }) {
  if (!onReadOrigin && !onAsk && !onDelete) return null;
  return (
    <div className="nodrag absolute bottom-full right-0 z-10 pb-1.5 opacity-0 pointer-events-none transition-opacity group-hover:opacity-100 group-hover:pointer-events-auto">
      <div className="flex items-center gap-0.5 rounded-lg border border-border bg-card p-0.5 shadow-md">
        {onReadOrigin && (
          <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onReadOrigin(id); }} className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-[var(--canvas-accent-title)] hover:bg-[var(--canvas-accent-tint)]">
            <BookOpen className="h-3 w-3" /> 看原文
          </button>
        )}
        {onAsk && (
          <button type="button" onClick={e => { e.stopPropagation(); onAsk(id); }} className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-anchor hover:bg-anchor/10">
            <CornerDownRight className="h-3 w-3" /> 深入追问
          </button>
        )}
        {onDelete && (
          <button type="button" onPointerDown={e => e.stopPropagation()} onClick={e => { e.stopPropagation(); onDelete(id); }} className="flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-destructive hover:bg-destructive/10">
            <Trash2 className="h-3 w-3" /> 删除
          </button>
        )}
      </div>
    </div>
  );
}

export interface CanvasNodeData {
  label: string;
  /** 富节点详情；null/缺省 = 旧节点，回退小标签 */
  detail?: NodeDetail | null;
  /**
   * 统一卡片簇（'card'）卡头显示的「观点 / 问题陈述」(= cluster.title)。非空 → 本节点是 card 卡头：
   * 卡头渲 cardTitle（完整多行、不截断，PRD 12.4）而非结论(label)，且折叠态隐藏摘要（摘要仅展开态显示）。
   * 缺省 → 存量老要点/概念节点，照旧渲 label + 常驻摘要。
   */
  cardTitle?: string;
  /** card 卡头改标题 → 存到簇 title（updateClusterTitle），不写结论(label) */
  onSaveCardTitle?: (title: string) => void;
  /** BEV-305：折叠簇的隐藏后代数（卡头「+N」徽章），仅卡头装配；0/缺省不显示 */
  hiddenDescendants?: number;
  /**
   * 大纲 2.0：观点 / 问题形态（= cluster.node_kind）。'question' 走浅暖底 + 暖边（PRD 12.7），
   * 不上类型标签；缺省 / 'claim' 维持白底观点卡。
   */
  nodeKind?: ClusterNodeKind;
  /**
   * 大纲 2.0：本观点的归纳材料（canvas_materials 行；旧卡回退节点详情，见 useClusterMaterials）。
   * 非空 → 卡底出「N 条材料」入口，展开就地铺开正文（不开浮窗，PRD 12.8）。
   */
  materials?: ReadonlyArray<{ id: string; content: string }>;
  /**
   * 大纲 2.0：本观点参与的语义关系条数（端点落在本簇上的连线，口径同大纲骨架档 relationCountsOf）。
   * >0 → 卡底出「N 条关系」入口（本期纯展示，点击聚焦见 PRD 12.5）。
   */
  relationCount?: number;
  /**
   * 大纲 2.0：本卡是 Agent 这次写入 / 改动的（按 ChangeSet 查得，见 services/canvas/changeMarks）。
   * true → 绿边框 + 右上角变更点（DESIGN_SPEC 9.3）；点开这张卡即算知悉，标记随之清除。
   */
  changed?: boolean;
  /** 材料是否展开（复用簇级 card_expanded 持久化开关） */
  materialsExpanded?: boolean;
  /** 切换材料展开（落库 card_expanded） */
  onToggleMaterials?: (clusterId: string) => void;
  /** 展开态（由上层组件 state 驱动，不落库） */
  expanded?: boolean;
  /** 所属簇是否有对话来源（source_message_id 非空），决定「来自对话」入口是否显示 */
  hasSource?: boolean;
  /** 选中态（BEV-153 自管：elementsSelectable=false 下 RF 的 selected 恒 false，故经 data 透传） */
  selected?: boolean;
  /** 开启卡内就地编辑（BEV-153） */
  editable?: boolean;
  /** 刚新建的节点：挂载即聚焦标题（右键新建 / 把手拖出建点的即时命名） */
  autoFocusTitle?: boolean;
  onToggleExpand?: (id: string) => void;
  onJumpToSource?: (id: string) => void;
  /** S5 BEV-132：从本节点发起「深入追问」（hover 工具条触发） */
  onAskFollowup?: (id: string) => void;
  /** BEV-248：从本节点「看原文」→ 召回左侧阅读面板进原书这一处（hover 工具条触发） */
  onReadOrigin?: (id: string) => void;
  /** 编辑落库：写回整节点 label + detail（node_source 置 user） */
  onSaveNode?: (id: string, label: string, detail: NodeDetail) => void;
  /** 所属簇的 id（卡头时需要删整簇） */
  clusterId?: string;
  /** 删除整节点 */
  onDeleteNode?: (id: string) => void;
  /** 删除整个簇（节点行）——卡头与胶囊触发 */
  onDeleteNodeRow?: (clusterId: string) => void;
  /** 进入编辑时选中本节点（驱动选中环） */
  onSelect?: (id: string) => void;
  /** 加入第一个积木后，确保本节点展开 */
  onEnsureExpanded?: (id: string) => void;
  /** 合并卡元数据（BEV-204）：count>1 时本卡是合并卡——带 ×N 角标、来源列表、融合积木 */
  merge?: { count: number; members: MergeMember[]; fused: FusedSection[] };
  /** 来源列表「拆出」：把某成员移出合并组 */
  onUnmergeMember?: (id: string) => void;
  /** 来源列表「设为主」：把某成员设为合并组代表 */
  onSetMergePrimary?: (id: string) => void;
  /** 侧面标记数（BEV-204-B facet）：本卡被几条「同一实体不同侧面」建议牵涉 → 卡上标「另N处也讲到」 */
  crossRef?: number;
  /** BEV-333：卡片拖动 pointerdown 回调（卡头绑定） */
  onDragPointerDown?: (e: React.PointerEvent) => void;
  [key: string]: unknown;
}
export type CanvasRFNode = Node<CanvasNodeData, 'canvasNode'>;

// 四边连线把手（BEV-213）：四条边各一个，命中区为贴边窄带（边缘任意处可抓拉线），
// 视觉是居中小圆点——hover 卡片时渐显作「四边可拉」提示，连线/悬停时放大高亮为主色。
// connectionMode=Loose 下单把手即可收发，故四个都用 type="source"，由 id 记录是哪条边
// （'top'|'right'|'bottom'|'left'），供连线锚定「拉出边 / 落下边」。
const SIDE_POS: Record<'top' | 'right' | 'bottom' | 'left', Position> = {
  top: Position.Top, right: Position.Right, bottom: Position.Bottom, left: Position.Left,
};
export const EDGE_HANDLE_SIDES = ['top', 'right', 'bottom', 'left'] as const;
export type EdgeHandleSide = (typeof EDGE_HANDLE_SIDES)[number];

export function EdgeHandles() {
  return (
    <>
      {EDGE_HANDLE_SIDES.map(side => {
        const horizontal = side === 'top' || side === 'bottom';
        return (
          <Handle
            key={side}
            id={side}
            type="source"
            position={SIDE_POS[side]}
            className={
              'group/h !rounded-none !border-0 !bg-transparent flex items-center justify-center ' +
              (horizontal ? '!h-3.5 !w-[55%] ' : '!w-3.5 !h-[45%] ')
            }
          >
            <span
              className="pointer-events-none h-2 w-2 rounded-full border border-background bg-[var(--canvas-handle)] opacity-0 transition-all duration-150 group-hover:opacity-100 group-hover:bg-[var(--canvas-accent)] group-hover/h:!h-2.5 group-hover/h:!w-2.5 group-hover/h:!bg-[var(--canvas-accent)]"
            />
          </Handle>
        );
      })}
    </>
  );
}

/**
 * EditableText — 默认普通文本（整卡可拖）；双击才进入编辑（聚焦+全选），失焦/Enter/Esc 提交。
 * 编辑态加 nodrag + pointerDown stopPropagation，让选字不触发画布拖拽；非编辑态不拦截，整卡可拖。
 * autoEdit：新建节点的标题挂载即进入编辑，便于立刻命名。
 */
export function EditableText({
  value, placeholder, onCommit, className = '', singleLine = false, autoEdit = false, onEditStart, idleClamp = false,
}: {
  value: string;
  placeholder?: string;
  onCommit: (v: string) => void;
  className?: string;
  singleLine?: boolean;
  autoEdit?: boolean;
  onEditStart?: () => void;
  /** 静止态封 3 行 + 省略号（仅非编辑态生效；编辑时不裁，见 card 话题标题） */
  idleClamp?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState(autoEdit);

  // 进入编辑：灌入当前值、聚焦并全选
  useEffect(() => {
    if (!editing) return;
    const el = ref.current;
    if (!el) return;
    el.textContent = value;
    // 聚焦滚动劫持防御（一期白屏同型病根）：focus/选区都会让浏览器悄悄滚动 overflow:hidden 的祖先容器
    // （含 RF 各层与页面布局容器），RF 的 transform 体系不感知原生滚动 → 内容整体滚出可视区。
    // preventScroll 只管 focus 本身，WebKit 对 addRange 选区仍可能异步滚动——故快照全部祖先滚动位，
    // 同步恢复一次 + rAF 再补一拍。
    const snapshot: Array<[Element, number, number]> = [];
    for (let p = el.parentElement; p; p = p.parentElement) {
      snapshot.push([p, p.scrollLeft, p.scrollTop]);
    }
    const restore = () => {
      for (const [p, left, top] of snapshot) {
        if (p.scrollLeft !== left) p.scrollLeft = left;
        if (p.scrollTop !== top) p.scrollTop = top;
      }
    };
    el.focus({ preventScroll: true });
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = window.getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    restore();
    const raf = requestAnimationFrame(restore);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  const commit = () => {
    const text = ref.current?.textContent ?? '';
    setEditing(false);
    if (text !== value) onCommit(text);
  };

  const enterEdit = (e: ReactMouseEvent) => {
    e.stopPropagation(); // 双击编辑：阻断冒泡到画布（避免缩放/选中抖动）
    if (!editing) { onEditStart?.(); setEditing(true); }
  };

  if (!editing) {
    return (
      <div
        onDoubleClick={enterEdit}
        title="双击编辑"
        className={'whitespace-pre-wrap break-words rounded-sm px-1 -mx-1 ' + (idleClamp ? 'line-clamp-3 ' : '') + className}
      >
        {value || <span className="text-[var(--canvas-sum)]">{placeholder}</span>}
      </div>
    );
  }
  return (
    <div
      ref={ref}
      contentEditable
      suppressContentEditableWarning
      className={'nodrag select-text cursor-text whitespace-pre-wrap break-words rounded-sm px-1 -mx-1 outline-none bg-[var(--canvas-accent-soft)] ring-1 ring-[var(--canvas-accent)] ' + className}
      onPointerDown={e => e.stopPropagation()}
      onKeyDown={e => {
        if (singleLine && e.key === 'Enter') { e.preventDefault(); commit(); }
        else if (e.key === 'Escape') { e.preventDefault(); commit(); }
      }}
      onBlur={commit}
    />
  );
}
