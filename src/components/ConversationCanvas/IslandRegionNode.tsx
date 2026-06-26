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

export interface IslandRegionData {
  islandId: string;
  title: string;
  clusterCount: number;
  /** 合成的「未分组」区不可改名 */
  editable: boolean;
  onSaveTitle?: (islandId: string, title: string) => void;
  [key: string]: unknown;
}
export type IslandRegionRFNode = Node<IslandRegionData, 'islandRegion'>;

function IslandRegionInner({ data }: NodeProps<IslandRegionRFNode>) {
  const [editing, setEditing] = useState(false);
  const [val, setVal] = useState(data.title);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { if (editing) inputRef.current?.select(); }, [editing]);
  useEffect(() => { if (!editing) setVal(data.title); }, [data.title, editing]);

  const commit = () => {
    setEditing(false);
    const t = val.trim();
    if (t && t !== data.title) data.onSaveTitle?.(data.islandId, t);
    else setVal(data.title);
  };

  return (
    <div
      className="relative h-full w-full rounded-[28px] border-2 border-dashed"
      style={{
        // 本体不拦鼠标：平移 / 点 pill 照常穿透
        pointerEvents: 'none',
        borderColor: 'var(--canvas-node-bd)',
        background: 'color-mix(in srgb, var(--canvas-accent) 4%, transparent)',
      }}
    >
      <div className="absolute left-4 top-2.5 flex items-center gap-2" style={{ pointerEvents: 'auto' }}>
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
            className="nodrag nopan w-40 rounded-md border border-[var(--canvas-accent)] bg-[var(--canvas-node)] px-2 py-0.5 text-[13px] font-bold text-[var(--canvas-title)] outline-none"
          />
        ) : (
          <span
            onDoubleClick={() => data.editable && setEditing(true)}
            title={data.editable ? '双击改岛名' : undefined}
            className={
              'rounded-md px-1.5 py-0.5 text-[13px] font-bold text-[var(--canvas-title)] ' +
              (data.editable ? 'cursor-text hover:bg-[var(--canvas-accent-tint)]' : 'cursor-default opacity-70')
            }
          >
            {data.title || '未命名岛'}
          </span>
        )}
        <span className="shrink-0 rounded-full bg-[var(--canvas-accent-tint)] px-1.5 py-0.5 text-[10px] font-bold text-[var(--canvas-accent-title)]">
          {data.clusterCount} 簇
        </span>
      </div>
    </div>
  );
}

export const IslandRegionNodeComp = memo(IslandRegionInner, (a, b) => a.id === b.id && a.data === b.data);
