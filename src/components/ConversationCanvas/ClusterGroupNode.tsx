/**
 * ClusterGroupNode.tsx — 画布上的簇包围盒 group 节点（C2-S2 BEV-123）
 *
 * 浅色背景圆角框，右上角常驻一个低调的删除入口（hover 高亮）。
 * 点击删除 → 交给上层弹二次确认（data.onDelete 只负责触发确认，不直接删）。
 * 拖动该 group 时，React Flow 会带动其全部 child 节点一起平移。
 */

import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { Trash2, BookOpen, ChevronDown } from 'lucide-react';
import { EditableText } from './CanvasNode';

// 簇连线手柄（BEV-154 → BEV-213 四边）：四条边各一个，与概念卡手感统一。始终在 DOM 中
// （保证未选中的簇也能作为连线落点），视觉上仅在选中 / 悬停时显形为钴蓝小圆点。
// connectionMode=Loose 下单把手即可收发，四个都用 type="source"，由 id 记录是哪条边。
const C_HANDLE = (show: boolean) =>
  '!w-2.5 !h-2.5 !border-2 !border-background !bg-[var(--canvas-accent)] transition-opacity ' +
  (show ? '!opacity-100' : '!opacity-0 group-hover/cl:!opacity-60');
const C_HANDLE_SIDES: Array<['top' | 'right' | 'bottom' | 'left', Position]> = [
  ['top', Position.Top], ['right', Position.Right], ['bottom', Position.Bottom], ['left', Position.Left],
];

export interface ClusterGroupData {
  onRequestDelete: (clusterId: string) => void;
  /** 选中态由画布组件 state 驱动并透传，不依赖 React Flow 内部选中 */
  isSelected: boolean;
  /** 新簇加入后的短暂高亮（S3b：对话 → 画布即时反馈），由画布 state 驱动、定时清除 */
  isHighlighted?: boolean;
  /** BEV-174：刚提炼落地的新簇——持续的虚线发光框 + 角标「新」，直到用户编辑 / 撤销 / 下次提炼 */
  isNew?: boolean;
  /** 簇主题标题（BEV-153：QA 对提炼，空串=未命名主题） */
  title?: string;
  /** 双击簇标题手改落库 */
  onSaveTitle?: (clusterId: string, title: string) => void;
  /** 框选成簇刚建好：挂载即进入标题编辑，便于立刻命名 */
  autoEditTitle?: boolean;
  /** BEV-160 就近直达：本领地的来源书 id（仅全景里 book 锚领地有），有则显示「阅读这本」 */
  sourceBookId?: string | null;
  /** 点「阅读这本」→ 切到该来源书阅读（AC2 ①） */
  onReadSource?: (bookId: string) => void;
  /** BEV-260：层级树镜头下，点头部箭头收起本簇（box → 标题 pill）。非树镜头不传。 */
  onToggleCollapse?: (clusterId: string) => void;
  [key: string]: unknown;
}
export type ClusterGroupRFNode = Node<ClusterGroupData, 'clusterGroup'>;

function ClusterGroupNodeCompInner({ id, data }: NodeProps<ClusterGroupRFNode>) {
  const selected = data.isSelected;
  const highlighted = data.isHighlighted;
  const isNew = data.isNew;
  return (
    <div
      className={
        'group/cl relative w-full h-full rounded-xl border transition-all duration-300 ' +
        (selected
          ? 'border-[var(--canvas-accent)] ring-2 ring-[var(--canvas-accent)]/40 bg-[var(--canvas-accent-tint)]'
          // BEV-174 落地聚焦：新簇用「虚线 + 发光」持续标记，区别于 1.2s 的实线高亮脉冲
          : isNew
            ? 'border-dashed border-[var(--canvas-accent)] ring-4 ring-[var(--canvas-accent)]/25 bg-[var(--canvas-accent-tint)] shadow-[0_0_12px_-2px_var(--canvas-accent)]'
            : highlighted
              ? 'border-[var(--canvas-accent)] ring-4 ring-[var(--canvas-accent)]/30 bg-[var(--canvas-accent-tint)]'
              // BEV-226：主题领地底改用半透明软面板（--canvas-cluster-bg），与下沉点阵画布拉开，避免和画布底糊在一起
              : 'border-[var(--canvas-bd)] bg-[var(--canvas-cluster-bg)]')
      }
    >
      {/* 簇连线手柄（BEV-213）：四条边各一个，与概念卡四边手感统一 */}
      {C_HANDLE_SIDES.map(([sideId, pos]) => (
        <Handle key={sideId} id={sideId} type="source" position={pos} className={C_HANDLE(!!selected)} />
      ))}

      {/* BEV-174：角标「新」——左上角骑在边框上，提炼落地后一眼可辨「这次加了啥」 */}
      {isNew && (
        <span className="nodrag nopan absolute -top-2 left-2 z-10 rounded-full bg-[var(--canvas-accent)] px-1.5 py-px text-[10px] font-semibold leading-none text-white shadow-sm">
          新
        </span>
      )}

      {/* BEV-260：收起箭头（树镜头）——把展开的簇框收回标题 pill，与 pill 上的箭头同位同向 */}
      {data.onToggleCollapse && (
        <button
          type="button"
          onClick={e => { e.stopPropagation(); data.onToggleCollapse!(id); }}
          className="nodrag nopan absolute left-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-md text-[var(--canvas-sum)] transition-colors hover:bg-background/70"
          title="收起该簇"
          aria-label="收起该簇"
        >
          <ChevronDown className="h-3.5 w-3.5" />
        </button>
      )}

      {/* 簇主题标题（BEV-153）：左上角，双击就地改名；留出左侧收起 + 右上角删除入口的位置。
          标题提到 body-s（13px）：标题不小于卡内正文（原 12px 层级倒挂）。 */}
      <div className={(data.onToggleCollapse ? 'left-8' : 'left-3') + ' absolute right-9 top-1.5 text-[13px] font-semibold leading-snug'}>
        <EditableText
          value={data.title ?? ''}
          placeholder="未命名主题"
          singleLine
          autoEdit={!!data.autoEditTitle}
          onCommit={t => data.onSaveTitle?.(id, t)}
          className="text-[var(--canvas-accent-title)]"
        />
      </div>

      {/* BEV-160 就近直达：全景里 book 锚领地显示「阅读这本」→ 进该来源书阅读（AC2 ① 主入口） */}
      {data.sourceBookId && data.onReadSource && (
        <button
          type="button"
          onClick={e => { e.stopPropagation(); data.onReadSource!(data.sourceBookId!); }}
          className="nodrag nopan absolute bottom-1.5 right-1.5 inline-flex items-center gap-1 rounded-md bg-background/80 px-1.5 py-0.5 text-[10px] font-semibold text-[var(--canvas-accent)] opacity-0 transition-opacity hover:bg-background group-hover/cl:opacity-100"
          title="进入这本书阅读"
        >
          <BookOpen className="h-3 w-3" /> 阅读这本
        </button>
      )}

      <button
        type="button"
        onClick={e => { e.stopPropagation(); data.onRequestDelete(id); }}
        className={
          'nodrag nopan absolute top-1.5 right-1.5 flex items-center justify-center w-5 h-5 ' +
          'rounded-md bg-background/70 transition-opacity hover:opacity-100 hover:text-destructive ' +
          (selected ? 'opacity-100 text-destructive' : 'opacity-40 text-muted-foreground/50')
        }
        title="删除该图块"
        aria-label="删除该图块"
      >
        <Trash2 className="w-3 h-3" />
      </button>
    </div>
  );
}

// 同 CanvasNode：忽略每帧变化的位置字段，拖簇时 data 不变即跳过重渲染
export const ClusterGroupNodeComp = memo(
  ClusterGroupNodeCompInner,
  (a, b) => a.id === b.id && a.data === b.data,
);
