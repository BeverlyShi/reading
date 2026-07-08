/**
 * TreeStationNode.tsx — 岛内树形簇的站点圆形节点（BEV-305）
 *
 * 站点分级样式（原型规格）：
 * - 一级簇（depth=0）：22px 实心圆、accent 底色、白色 SVG chevron + 常驻光环 box-shadow
 * - 子级簇（depth>0）：20px 白底 + 2px accent 描边、accent 色 SVG chevron + 常驻光环
 * - 叶簇（无子）：10px 小圆点、2px 边框 color-mix(accent 55%, transparent)、底色填 node
 * - Collapsed 时 chevron 旋转 -90°（150-200ms 过渡）
 * - 光环（有子站点）：常驻 0 0 0 3px 14% mix；hover 时 5px 24% mix；血缘高亮时 5px 30% mix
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
    // 叶簇：10px 小圆点、2px 边框 color-mix(accent 55%, transparent)、底色 node
    return (
      <div className="tree-station-leaf">
        <div
          style={{
            width: '10px',
            height: '10px',
            borderRadius: '50%',
            border: '2px solid',
            borderColor: 'color-mix(in srgb, var(--canvas-accent) 55%, transparent)',
            backgroundColor: 'var(--canvas-node)',
            cursor: 'default',
          }}
        />
        <StationHandles />
      </div>
    );
  }

  // 有子簇的站点：
  // 一级（depth=0）：22px 实心圆、accent 底、白色 SVG chevron
  // 子级（depth>0）：20px 白底 + 2px accent 描边、accent 色 SVG chevron
  // 光环：常驻 0 0 0 3px 14% mix；blood lineage 时改为 0 0 0 5px 30% mix
  const isParent = depth === 0;
  const circleStyle = isParent
    ? { backgroundColor: 'var(--canvas-accent)', borderColor: 'transparent', border: 'none' }
    : { backgroundColor: 'var(--canvas-node)', borderColor: 'var(--canvas-accent)', border: '2px solid' };
  const chevronColor = isParent ? 'white' : 'var(--canvas-accent)';
  const glowOpacity = isLineage ? 30 : 14;
  const glowRadius = isLineage ? '5px' : '3px';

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
          ...circleStyle,
          cursor: 'pointer',
          padding: 0,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          transition: 'transform 150ms ease-out, box-shadow 200ms ease-out',
          boxShadow: `0 0 0 ${glowRadius} color-mix(in srgb, var(--canvas-accent) ${glowOpacity}%, transparent)`,
        }}
      >
        {/* SVG chevron down：10px viewBox、path "M2 3.5 L5 6.5 L8 3.5"、strokeWidth 1.8、round cap/join、collapsed 旋转 -90° */}
        <svg
          width="10"
          height="10"
          viewBox="0 0 10 10"
          style={{
            transform: isCollapsed ? 'rotate(-90deg)' : 'rotate(0deg)',
            transition: 'transform 150ms ease-out',
          }}
        >
          <path
            d="M2 3.5 L5 6.5 L8 3.5"
            stroke={chevronColor}
            strokeWidth="1.8"
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </button>
      <StationHandles />
    </>
  );
}
