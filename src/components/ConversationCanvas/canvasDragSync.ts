/**
 * canvasDragSync.ts — 拖岛位移扇出给成员节点（纯逻辑、可单测）
 *
 * 背景（详见 docs/画布拖岛滞后-根因与跟手修复.md）：岛内成员（簇 pill、卡堆成员、空簇底板、
 * 站点）都是顶层独立 RF 节点（不是岛 islandRegion 的子节点），所以拖岛时 React Flow 每帧只给
 * 岛节点本体产出 position change——必须由本模块把岛的位移每帧扇出给同岛成员，成员才能跟手。
 */
import type { Node, NodeChange, NodePositionChange } from '@xyflow/react';

const ISLAND_PREFIX = 'island:';

/**
 * 把「岛节点的 position change」扇出为「岛 + 同岛全部成员节点的 position change」。
 *
 * 成员判定：`nodes` 中 `data.islandId === 裸岛id` 且 id ≠ 岛节点 id（islandId 由
 * useCanvasNodes / canvasSpineAssembly 在数据组装时写入，见方案）。非岛变更原样透传。
 *
 * @param changes 本帧 React Flow 产出的原始变更集
 * @param nodes 当前节点数组（用于查岛节点原位置 + 成员归属）
 */
export function expandIslandDragChanges(changes: NodeChange[], nodes: Node[]): NodeChange[] {
  const nodeById = new Map<string, Node>();
  for (const n of nodes) nodeById.set(n.id, n);

  const extra: NodeChange[] = [];
  for (const change of changes) {
    if (change.type !== 'position' || !change.position || !change.id.startsWith(ISLAND_PREFIX)) continue;
    const islandNode = nodeById.get(change.id);
    if (!islandNode) continue;
    const dx = change.position.x - islandNode.position.x;
    const dy = change.position.y - islandNode.position.y;
    if (dx === 0 && dy === 0) continue;

    const bareIslandId = change.id.slice(ISLAND_PREFIX.length);
    for (const n of nodes) {
      if (n.id === change.id) continue;
      if ((n.data as { islandId?: string } | undefined)?.islandId !== bareIslandId) continue;
      const memberChange: NodePositionChange = {
        id: n.id,
        type: 'position',
        position: { x: n.position.x + dx, y: n.position.y + dy },
        dragging: change.dragging,
      };
      extra.push(memberChange);
    }
  }

  return extra.length > 0 ? [...changes, ...extra] : changes;
}
