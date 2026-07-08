/**
 * TreeStationNode.tsx — 岛内树形簇的站点圆形节点（BEV-305）
 *
 * 每个有子簇的顶层或子簇显示为一个实心圆（站点）：
 * - 一级簇：22px 直径、`--canvas-accent` 底色、白色 chevron down
 * - 子级簇：20px 直径、同色、同 chevron
 * - Collapsed 时 chevron 旋转 -90°
 * - 叶簇（无子簇）：10px 空心小圆点，无交互
 *
 * 点击站点切换折叠态（调 setClusterCollapsed）。
 * 不可拖、不可选（ReactFlow 原生 props）。
 */

import { NodeProps, Handle, Position } from '@xyflow/react';
import { useCallback } from 'react';
import { useCanvasStore } from '../../stores/canvasStore';
import type { CanvasCluster } from '../../services/canvasService';

interface TreeStationData {
  clusterId: string;
  cluster: CanvasCluster;
  hasChildren: boolean;
  depth: number; // 0 = 一级；>0 = 子级
}

/** 四向隐形把手：用于承载树枝边。Handle id = t-/s- + 朝向。 */
const HANDLE_CLS = '!w-1.5 !h-1.5 !min-w-0 !min-h-0 !border-0 !bg-transparent !opacity-0';
const HANDLE_SIDES: ReadonlyArray<readonly [string, Position]> = [
  ['top', Position.Top], ['right', Position.Right], ['bottom', Position.Bottom], ['left', Position.Left],
];
function StationHandles() {
  return (
    <>
      {HANDLE_SIDES.flatMap(([side, position]) => [
        <Handle key={'t-' + side} id={'t-' + side} type="target" position={position} className={HANDLE_CLS} />,
        <Handle key={'s-' + side} id={'s-' + side} type="source" position={position} className={HANDLE_CLS} />,
      ])}
    </>
  );
}

export function TreeStationNode({ data }: NodeProps) {
  const { clusterId, cluster, hasChildren, depth, isLineage } = data as unknown as (TreeStationData & { isLineage?: boolean });
  const setClusterCollapsed = useCanvasStore(s => s.setClusterCollapsed);

  const handleClick = useCallback(() => {
    if (hasChildren) {
      setClusterCollapsed(clusterId, !cluster.collapsed);
    }
  }, [clusterId, hasChildren, cluster.collapsed, setClusterCollapsed]);

  const isCollapsed = cluster.collapsed ?? false;
  const diameter = depth === 0 ? 22 : 20;

  if (!hasChildren) {
    // 叶簇：10px 空心小圆点
    return (
      <div className="tree-station-leaf">
        <div
          style={{
            width: '10px',
            height: '10px',
            borderRadius: '50%',
            border: '2px solid var(--canvas-accent)',
            cursor: 'default',
          }}
        />
        <StationHandles />
      </div>
    );
  }

  // 有子簇的站点：实心圆 + chevron
  return (
    <>
      <button
        onClick={handleClick}
        className="tree-station-button"
        aria-expanded={!isCollapsed}
        aria-label={`${isCollapsed ? '展开' : '折叠'} ${cluster.title || '簇'}`}
        style={{
          width: `${diameter}px`,
          height: `${diameter}px`,
          borderRadius: '50%',
          backgroundColor: 'var(--canvas-accent)',
          border: 'none',
          cursor: 'pointer',
          padding: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: 'white',
          fontSize: '12px',
          fontWeight: 'bold',
          transition: 'transform 150ms ease-out, ring 150ms ease-out',
          outline: isLineage ? '2px solid var(--canvas-accent)' : 'none',
          outlineOffset: '3px',
        }}
      >
        <span
          style={{
            transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
            transition: 'transform 150ms ease-out',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          ▼
        </span>
      </button>
      <StationHandles />
    </>
  );
}
