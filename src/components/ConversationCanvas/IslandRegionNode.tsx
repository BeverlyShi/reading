/**
 * IslandRegionNode.tsx — 群岛软轮廓区（BEV-271 / BEV-274 · P3）
 *
 * islandMode 下，每个岛渲染成一块软轮廓矩形（虚线 + 淡色底），左上角是可编辑岛名 + 簇数角标。
 * 主题簇 pill 由 index.tsx 用 buildIslandLayout 的坐标摆进区域内（pill 是独立顶层节点，
 * 不是本节点的子节点）。
 *
 * 交互边界：轮廓本体 pointer-events:none —— 不拦截画布平移 / 不挡下层 pill 的点击；
 * 仅左上角 header（岛名 + 角标）pointer-events:auto，双击岛名即可改名（落库见 P4，本期先接 store）。
 */

import { memo, useEffect, useRef, useState } from 'react';
import type { Node, NodeProps } from '@xyflow/react';
import { ArrowDown, ArrowUp, Pin, Trash2 } from 'lucide-react';

export interface IslandRegionData {
  islandId: string;
  title: string;
  clusterCount: number;
  /** BEV-305：岛内全部簇的成员节点总数（用于「N 卡」文案） */
  cardCount?: number;
  /** 岛内全部簇总数（含子簇）；=1 时底板隐形化 */
  totalClusterCount?: number;
  /** 合成的「未分组」区不可改名 / 不可 pin */
  editable: boolean;
  /** 大纲 2.0：待整理区哨兵岛——弱化视觉（低饱和灰 + 虚线边框），落点几何与普通岛一致 */
  isInbox?: boolean;
  /** 大纲 2.0：研究主题中的正式章节；章序与空间坐标互不影响。 */
  chapterNumber?: number;
  chapterCount?: number;
  /** BEV-275 已 pin（手动定位 / 固定）：buildIslandLayout 视为固定不参与装箱 */
  pinned?: boolean;
  onSaveTitle?: (islandId: string, title: string) => void;
  onTogglePin?: (islandId: string) => void;
  onMoveChapter?: (islandId: string, direction: 'up' | 'down') => void;
  /** BEV-333：解散岛（全层级拍平）——有卡时显示 */
  onDisband?: (islandId: string) => void;
  /** BEV-333 右键新建簇：空簇（0 卡）时解散位换成删除按钮 */
  onDeleteEmpty?: (islandId: string) => void;
  /** BEV-333 右键新建簇：新建瞬间岛名自动进入编辑 */
  autoEditTitle?: boolean;
  /** BEV-333：拖动目标岛显形高亮 */
  isDropTarget?: boolean;
  /** BEV-333 框选 PR1：圈选命中——蓝描边显形（与 isDropTarget 同款视觉） */
  isBoxSelected?: boolean;
  [key: string]: unknown;
}
export type IslandRegionRFNode = Node<IslandRegionData, 'islandRegion'>;

function IslandRegionInner({ data }: NodeProps<IslandRegionRFNode>) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(data.title);
  const [hovered, setHovered] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (editing) inputRef.current?.select(); }, [editing]);
  useEffect(() => { if (!editing) setVal(data.title); }, [data.title, editing]);
  // BEV-333 右键新建簇：新建瞬间自动进入命名（与新建节点的 autoFocus 同口径）
  useEffect(() => { if (data.autoEditTitle) setEditing(true); }, [data.autoEditTitle]);

  const commit = () => {
    setEditing(false);
    const t = val.trim();
    if (t && t !== data.title) data.onSaveTitle?.(data.islandId, t);
    else setVal(data.title);
  };

  // 单簇岛底板隐形化：totalClusterCount===1 时底板/岛头默认不可见，hover 淡入虚线框
  // BEV-333：拖动目标岛强制显形高亮（即使单簇岛也显示）
  // BEV-333 右键新建簇：空岛（0 卡）恒显形——底板就是空簇的可视本体，隐形等于消失
  const isEmpty = (data.cardCount ?? 0) === 0;
  // 游离节点（单簇岛）不再隐形化：与多簇岛同样渲染淡紫底板 + 完整岛头（用户要求「游离节点统一带容器」）。
  // 框选命中：强高亮（14% 填充 + 光圈）。拖动落点：软化为**仅蓝描边**——不填充蓝底、不加光圈。
  // 否则拖节点出岛时鼠标划过的每个岛都会闪一块蓝（promote 落点反馈过重）；只留「可落入」的边框提示即可。
  const isBoxSelected = data.isBoxSelected ?? false;
  const isDragTarget = data.isDropTarget ?? false;
  const accentBorder = isBoxSelected || isDragTarget; // 蓝描边：框选 + 拖动落点都要
  const strongFill = isBoxSelected;                   // 填充 + 光圈：仅框选
  // 大纲 2.0：待整理区哨兵岛不是章节，视觉上要一眼弱于正式章节岛——灰虚线 + 近乎无填充；
  // 拖动落点 / 框选高亮仍照常生效（它就是一块普通岛底板，只是穿了件素衣服）。
  const isInbox = data.isInbox ?? false;
  const isChapter = data.chapterNumber != null;

  return (
    <div
      className="relative h-full w-full rounded-[28px] border transition-colors duration-150"
      style={{
        // BEV-333：岛体不再是拖拽面（旧「拖岛移动」退役）；pill 在更高 z 层覆于其上仍可点，岛外空白仍可平移。
        // 视觉对齐：
        // - 多簇岛（default）：1px 实线淡描边（accent 16% 混入）+ 10% 钴蓝底
        // - 岛（单簇/多簇一视同仁）：1px 实线淡描边（accent 16% 混入）+ 10% 钴蓝底
        // - 拖动落点（isDragTarget）：仅 accent 蓝描边显形（不填充、不加光圈——避免出岛时划过的岛闪蓝块）
        // - 框选命中（isBoxSelected）：强高亮 = accent 蓝描边 + 14% 填充 + 外圈 ring
        borderStyle: isInbox && !accentBorder ? 'dashed' : 'solid',
        borderColor: accentBorder
          ? 'var(--canvas-accent)'
          : isInbox
            ? 'var(--canvas-rule)'
            : 'color-mix(in srgb, var(--canvas-accent) 16%, var(--canvas-node-bd))',
        background: strongFill
          ? 'color-mix(in srgb, var(--canvas-accent) 14%, transparent)'
          : isInbox
            ? 'color-mix(in srgb, var(--canvas-sum) 6%, transparent)'
            : 'color-mix(in srgb, var(--canvas-accent) 10%, transparent)',
        boxShadow: strongFill
          ? '0 0 0 3px color-mix(in srgb, var(--canvas-accent) 14%, transparent)'
          : undefined,
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {/* header：岛名双击改名、pin 按钮（nodrag 防止触发拖动）。游离节点（单簇岛）与多簇岛一致，恒显完整岛头 */}
      <div
        className="absolute left-4 top-2.5 flex items-center gap-2 transition-opacity duration-150"
      >
        {/* 岛名（单簇岛=游离节点时，岛名与卡标题一致，作为容器标签一并显示） */}
        {editing ? (
          <input
            ref={inputRef}
            value={val}
            onChange={e => setVal(e.target.value)}
            onBlur={commit}
            onKeyDown={e => {
              if (e.key === 'Enter') commit();
              else if (e.key === 'Escape') { setVal(data.title); setEditing(false); }
            }}
            className="nodrag nopan w-40 rounded-md border border-[var(--canvas-accent)] bg-[var(--canvas-node)] px-2 py-0.5 text-sm font-semibold text-[var(--canvas-title)] outline-none"
          />
        ) : (
          <span
            onDoubleClick={() => data.editable && setEditing(true)}
            title={data.editable ? '双击改岛名' : undefined}
            className={
              'rounded-md px-1.5 py-0.5 text-[13px] font-semibold ' +
              (isInbox ? 'text-[var(--canvas-sum)] ' : 'text-[var(--canvas-title)] ') +
              (data.editable ? 'cursor-text hover:bg-[var(--canvas-accent-tint)]' : 'cursor-default opacity-70')
            }
          >
            {data.title || '未命名岛'}
          </span>
        )}
        {/* 研究主题使用章节语言；单书画布保留原群岛统计。 */}
        <span className="shrink-0 rounded-full bg-transparent text-[11px] font-medium text-[var(--canvas-sum)]" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {isChapter
            ? `第 ${data.chapterNumber} 章 · ${data.totalClusterCount ?? 0} 项`
            : `${data.clusterCount} 簇 · ${data.cardCount ?? 0} 卡`}
        </span>
        {isChapter && data.onMoveChapter && hovered && (
          <span className="flex shrink-0 items-center">
            <button
              type="button"
              disabled={data.chapterNumber === 1}
              title="上移一章（不改变画布位置）"
              onClick={e => { e.stopPropagation(); data.onMoveChapter?.(data.islandId, 'up'); }}
              className="nodrag nopan grid h-6 w-6 place-items-center rounded-md text-[var(--canvas-sum)] hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)] disabled:cursor-not-allowed disabled:opacity-25"
            >
              <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
            <button
              type="button"
              disabled={data.chapterNumber === data.chapterCount}
              title="下移一章（不改变画布位置）"
              onClick={e => { e.stopPropagation(); data.onMoveChapter?.(data.islandId, 'down'); }}
              className="nodrag nopan grid h-6 w-6 place-items-center rounded-md text-[var(--canvas-sum)] hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)] disabled:cursor-not-allowed disabled:opacity-25"
            >
              <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          </span>
        )}
        {data.editable && (
          <button
            type="button"
            className={
              'nodrag nopan flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors ' +
              (data.pinned
                ? 'bg-[var(--canvas-accent)] text-white'
                : 'text-[var(--canvas-sum)] hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]')
            }
            title={data.pinned ? '已固定：点按取消固定' : '固定此章节在画布中的位置'}
            onClick={e => { e.stopPropagation(); data.onTogglePin?.(data.islandId); }}
          >
            <Pin className="h-3.5 w-3.5" strokeWidth={1.75} fill={data.pinned ? 'currentColor' : 'none'} />
          </button>
        )}
        {/* BEV-333 右键新建簇：空簇（0 卡）解散位换删除按钮——没内容没什么可解散，直接删 */}
        {data.editable && !isChapter && hovered && isEmpty && (
          <button
            type="button"
            className="nodrag nopan flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-[var(--canvas-sum)] transition-colors hover:bg-destructive/10 hover:text-destructive"
            title="删除这个空簇"
            onClick={e => { e.stopPropagation(); data.onDeleteEmpty?.(data.islandId); }}
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        )}
        {/* BEV-333 解散按钮：全层级拍平，仅多簇岛显示 */}
        {data.editable && !isChapter && hovered && (data.totalClusterCount ?? 0) >= 2 && (
          <button
            type="button"
            className="nodrag nopan flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]"
            title="解散簇（节点保留）"
            onClick={e => { e.stopPropagation(); data.onDisband?.(data.islandId); }}
          >
            {/* 虚线方框 SVG icon （12px viewBox） */}
            <svg viewBox="0 0 12 12" className="h-3 w-3" strokeWidth={0.75} stroke="currentColor" fill="none">
              <rect x="2" y="2" width="8" height="8" strokeDasharray="1.5" rx="0.5" />
            </svg>
          </button>
        )}
      </div>
    </div>
  );
}

export const IslandRegionNodeComp = memo(IslandRegionInner, (a, b) => a.id === b.id && a.data === b.data);
