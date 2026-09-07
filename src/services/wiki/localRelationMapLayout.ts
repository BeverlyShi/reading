import { forceLink, forceManyBody, forceSimulation, forceX, forceY, type SimulationNodeDatum } from 'd3-force';
import { selectLocalRelationMap } from './relationMap';
import type { GraphPositions, RelationMap } from './relationMapTypes';
import { GRAPH_NODE_GAP, GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH } from './graphNodeMetrics';

export const LOCAL_GRAPH_HEIGHT = 330;

interface LayoutNode extends SimulationNodeDatum {
  id: string;
  x: number;
  y: number;
}

const SLOT_W = GRAPH_NODE_WIDTH + GRAPH_NODE_GAP;
const SLOT_H = GRAPH_NODE_HEIGHT + GRAPH_NODE_GAP;

/** Force coordinates are bounded and checked, then capacity is reduced by whole model groups. */
export function layoutLocalRelationMap(graph: RelationMap, centerId: string, width: number, height = LOCAL_GRAPH_HEIGHT): RelationMap & { positions: GraphPositions; hiddenCount: number } {
  for (let limit = 20; limit >= 0; limit -= 1) {
    const selected = selectLocalRelationMap(graph, centerId, limit);
    const nodes: LayoutNode[] = selected.nodes.map((node, i) => {
      const angle = i * Math.PI * (3 - Math.sqrt(5));
      const radius = 35 * Math.sqrt(i);
      return {
        id: node.id,
        x: node.id === centerId ? width / 2 : width / 2 + Math.cos(angle) * radius,
        y: node.id === centerId ? height / 2 : height / 2 + Math.sin(angle) * radius,
        ...(node.id === centerId ? { fx: width / 2, fy: height / 2 } : {}),
      };
    });
    const simulation = forceSimulation(nodes)
      .force('links', forceLink<LayoutNode, { source: string; target: string }>(selected.edges.map(edge => ({ source: edge.source, target: edge.target }))).id(node => node.id).distance(110).strength(0.08))
      .force('charge', forceManyBody().strength(-120))
      .force('x', forceX(width / 2).strength(0.025))
      .force('y', forceY(height / 2).strength(0.025))
      .stop();

    // Rectangle collision includes the label, unlike a circle force around the colored dot.
    const separate = () => {
      for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
          const a = nodes[i];
          const b = nodes[j];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const overlapX = SLOT_W - Math.abs(dx);
          const overlapY = SLOT_H - Math.abs(dy);
          if (overlapX <= 0 || overlapY <= 0) continue;
          const aFixed = a.id === centerId;
          const bFixed = b.id === centerId;
          const share = aFixed || bFixed ? 1 : 0.5;
          if (overlapX < overlapY) {
            const shift = (overlapX + 0.01) * (dx < 0 ? -1 : 1) * share;
            if (!aFixed) a.x -= shift;
            if (!bFixed) b.x += shift;
          } else {
            const shift = (overlapY + 0.01) * (dy < 0 ? -1 : 1) * share;
            if (!aFixed) a.y -= shift;
            if (!bFixed) b.y += shift;
          }
        }
      }
      for (const node of nodes) {
        node.x = Math.max(GRAPH_NODE_WIDTH / 2, Math.min(width - GRAPH_NODE_WIDTH / 2, node.x));
        node.y = Math.max(GRAPH_NODE_HEIGHT / 2, Math.min(height - GRAPH_NODE_HEIGHT / 2, node.y));
        if (node.id === centerId) { node.x = width / 2; node.y = height / 2; }
      }
    };
    for (let tick = 0; tick < 180; tick += 1) { simulation.tick(); separate(); }
    for (let pass = 0; pass < 160; pass += 1) separate();
    const fits = nodes.every((a, i) => nodes.slice(i + 1).every(b =>
      Math.abs(a.x - b.x) >= SLOT_W - 0.001 || Math.abs(a.y - b.y) >= SLOT_H - 0.001,
    ));
    if (fits || limit === 0) {
      return { ...selected, positions: Object.fromEntries(nodes.map(node => [node.id, { x: node.x, y: node.y }])) };
    }
  }
  // The zero-neighbor selection always fits; this only satisfies control-flow typing.
  throw new Error('Unable to place the center node');
}
