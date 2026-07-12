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
import { Pin, Split } from 'lucide-react';

export interface IslandRegionData {
  islandId: string;
  title: string | null;
  clusterCount: number;
  /** BEV-305：岛内全部簇的成员节点总数（用于「N 卡」文案） */
  cardCount?: number;
  /** 合成的「未分组」区不可改名 / 不可 pin */
  editable: boolean;
  /** BEV-275 已 pin（手动定位 / 固定）：buildIslandLayout 视为固定不参与装箱 */
  pinned?: boolean;
  /** BEV-337：新建簇立即进编辑态 */
  autoRename?: boolean;
  onSaveTitle?: (islandId: string, title: string) => void;
  onDeleteIsland?: (islandId: string) => void;
  onTogglePin?: (islandId: string) => void;
  /** BEV-335 解散簇：拆容器不删内容 */
  onDisband?: (islandId: string) => void;
  /** BEV-335 解散按钮是否可用（多于 1 个顶层节点） */
  canDisband?: boolean;
  /** BEV-335 T3：右键岛菜单（屏幕坐标 + 岛 id） */
  onContextMenu?: (islandId: string, x: number, y: number) => void;
  /** BEV-337：新建簇命名完成后推撤销栈（空岛无簇） */
  onPushUndoAfterRename?: (islandId: string, title: string) => Promise<void>;
  /** BEV-337：新建节点命名完成后推撤销栈（岛+单簇+节点） */
  onPushUndoAfterRenameNode?: (islandId: string, title: string) => Promise<void>;
  /** BEV-337 T1：空岛按钮 → 在该岛创建单簇并进编辑态 */
  onCreateClusterInIsland?: (islandId: string) => void | Promise<void>;
  [key: string]: unknown;
}
export type IslandRegionRFNode = Node<IslandRegionData, 'islandRegion'>;

function IslandRegionInner({ data }: NodeProps<IslandRegionRFNode>) {
  const [editing, setEditing] = useState(data.autoRename ?? false);
  const [val, setVal] = useState(data.title ?? '');
  const inputRef = useRef<HTMLInputElement>(null);
  const autoRenameConsumedRef = useRef(false);
  const committingRef = useRef(false);

  useEffect(() => { if (editing) inputRef.current?.select(); }, [editing]);
  useEffect(() => { if (!editing) setVal(data.title ?? ''); }, [data.title, editing]);
  // BEV-337：autoRename 标记触发进编辑态（新建簇立即命名）
  // 仅在首次接收信号时激活，进入后立即标记已消费防止重复；信号清除时重置 ref
  useEffect(() => {
    if (data.autoRename && !autoRenameConsumedRef.current && !editing) {
      autoRenameConsumedRef.current = true;
      setEditing(true);
    } else if (!data.autoRename) {
      // 信号被清除（上游 pendingRenameIslandId 清了）→ 重置 ref 以备下次使用
      autoRenameConsumedRef.current = false;
    }
  }, [data.autoRename, editing]);

  const commit = async () => {
    // V3：防止 Enter 与 blur 双触发 → 进行中直接 return
    if (committingRef.current) return;
    committingRef.current = true;

    try {
      setEditing(false);
      const t = val.trim();
      // BEV-337：未命名空岛 → 静默删除；已命名 → 保存
      if (t) {
        if (t !== data.title) {
          data.onSaveTitle?.(data.islandId, t);
          // Z1：新建簇/节点命名完成后推撤销栈（根据 clusterCount 区分）
          if (data.autoRename) {
            if (data.clusterCount > 0 && data.onPushUndoAfterRenameNode) {
              // 新建节点：岛+单簇，undo = 删簇级联删岛
              await data.onPushUndoAfterRenameNode(data.islandId, t);
            } else if (data.clusterCount === 0 && data.onPushUndoAfterRename) {
              // 新建簇：空岛，undo = 删岛
              await data.onPushUndoAfterRename(data.islandId, t);
            }
          }
        }
      } else if (!data.title) {
        // 从未有过名字（新建）→ 删除
        data.onDeleteIsland?.(data.islandId);
      } else {
        // 有过名字，现在清空 → 保留并重置（不允许清空已命名岛）
        setVal(data.title);
      }
    } finally {
      committingRef.current = false;
    }
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!data.editable) return;
    e.preventDefault();
    e.stopPropagation(); // F6：阻止冒泡到画布的 handlePaneContextMenu
    data.onContextMenu?.(data.islandId, e.clientX, e.clientY);
  };

  return (
    <div
      data-island-id={data.islandId}
      className={'relative h-full w-full rounded-[24px] border ' + (data.editable ? 'cursor-move' : '')}
      style={{
        // 整个岛体即拖拽面（移动该岛）；pill 在更高 z 层覆于其上仍可点，岛外空白仍可平移。
        // 视觉对齐：1px 实线淡描边（accent 16% 混入）+ 10% 钴蓝底（接近原型深度）。
        borderColor: 'color-mix(in srgb, var(--canvas-accent) 16%, var(--canvas-node-bd))',
        background: 'color-mix(in srgb, var(--canvas-accent) 10%, transparent)',
      }}
      onContextMenu={handleContextMenu}
    >
      {/* Z2 空岛按钮：new node CTA */}
      {data.clusterCount === 0 && !editing && (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <button
            type="button"
            className="nodrag nopan pointer-events-auto rounded-lg border border-dashed border-[var(--canvas-accent)] bg-transparent px-3 py-1.5 text-xs font-medium text-[var(--canvas-sum)] transition-colors hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]"
            title="新建节点"
            onClick={e => {
              e.stopPropagation();
              data.onCreateClusterInIsland?.(data.islandId);
            }}
          >
            ＋ 新建节点（或拖卡片进来）
          </button>
        </div>
      )}
      {/* header：岛名双击改名、pin 按钮（nodrag 防止触发拖动） */}
      <div className="absolute left-4 top-2.5 flex items-center gap-2">
        {editing ? (
          <input
            ref={inputRef}
            value={val}
            onChange={e => setVal(e.target.value)}
            onBlur={() => { commit().catch(console.error); }}
            onKeyDown={e => {
              if (e.key === 'Enter') { commit().catch(console.error); }
              else if (e.key === 'Escape') { setVal(data.title ?? ''); setEditing(false); }
            }}
            className="nodrag nopan w-40 rounded-md border border-[var(--canvas-accent)] bg-[var(--canvas-node)] px-2 py-0.5 text-sm font-semibold text-[var(--canvas-title)] outline-none"
          />
        ) : (
          <span
            onDoubleClick={() => data.editable && setEditing(true)}
            title={data.editable ? '双击改簇名' : undefined}
            className={
              'rounded-md px-1.5 py-0.5 text-[13px] font-semibold text-[var(--canvas-title)] ' +
              (data.editable ? 'cursor-text hover:bg-[var(--canvas-accent-tint)]' : 'cursor-default opacity-70')
            }
          >
            {data.title || '未命名簇'}
          </span>
        )}
        {/* 「N 节点 · N 卡」文案（tabular-nums 对齐数字） */}
        <span className="shrink-0 rounded-full bg-transparent text-[11px] font-medium text-[var(--canvas-sum)]" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {data.clusterCount} 节点 · {data.cardCount ?? 0} 卡
        </span>
        {data.editable && (
          <>
            <button
              type="button"
              className={
                'nodrag nopan flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors ' +
                (data.pinned
                  ? 'bg-[var(--canvas-accent)] text-white'
                  : 'text-[var(--canvas-sum)] hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]')
              }
              title={data.pinned ? '已固定：点按取消固定（重新分组时可被重排）' : '固定此簇位置（拖动 / 重新分组时不被移动）'}
              onClick={e => { e.stopPropagation(); data.onTogglePin?.(data.islandId); }}
            >
              <Pin className="h-3.5 w-3.5" strokeWidth={1.75} fill={data.pinned ? 'currentColor' : 'none'} />
            </button>
            {/* BEV-335：解散按钮（虚线方框、中性色调） */}
            <button
              type="button"
              disabled={!data.canDisband}
              className={
                'nodrag nopan flex h-6 w-6 shrink-0 items-center justify-center rounded-md transition-colors ' +
                (data.canDisband
                  ? 'text-[var(--canvas-sum)] hover:bg-[var(--canvas-accent-tint)] hover:text-[var(--canvas-accent-title)]'
                  : 'text-[var(--canvas-sum)] opacity-40 cursor-not-allowed')
              }
              title={data.canDisband ? '解散簇：拆分为独立小节点' : '只有一个顶层节点，无可解散'}
              onClick={e => { e.stopPropagation(); data.onDisband?.(data.islandId); }}
            >
              <Split className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export const IslandRegionNodeComp = memo(IslandRegionInner, (a, b) => a.id === b.id && a.data === b.data);
