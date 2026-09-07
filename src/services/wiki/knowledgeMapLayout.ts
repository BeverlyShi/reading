import {
  forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY,
} from 'd3-force';
import type { GraphPositions } from './relationMapTypes';

export interface KnowledgeLayoutInput {
  nodes: Array<{ id: string; width: number; height: number }>;
  edges: Array<{ source: string; target: string }>;
  positions: GraphPositions;
}

/** 老坐标是空间记忆；只让没有保存位置的新节点参与移动。 */
export function calculateKnowledgeLayout({ nodes, edges, positions }: KnowledgeLayoutInput): GraphPositions {
  if (!nodes.length) return {};
  const ids = new Set(nodes.map(n => n.id));
  const links = edges.filter(e => ids.has(e.source) && ids.has(e.target)).map(e => ({ ...e }));
  const old = nodes.filter(n => positions[n.id]);
  const origin = old.length ? {
    x: old.reduce((sum, n) => sum + positions[n.id].x, 0) / old.length,
    y: old.reduce((sum, n) => sum + positions[n.id].y, 0) / old.length,
  } : { x: 0, y: 0 };
  const radius = old.length
    ? Math.max(...old.map(n => Math.hypot(positions[n.id].x - origin.x, positions[n.id].y - origin.y))) + 180
    : Math.max(180, Math.sqrt(nodes.length) * 90);
  const simNodes = nodes.map((node, i) => {
    const saved = positions[node.id];
    const neighbors = links.flatMap(e => e.source === node.id ? [e.target] : e.target === node.id ? [e.source] : [])
      .map(id => positions[id]).filter(Boolean);
    const angle = i * Math.PI * (3 - Math.sqrt(5));
    const anchor = neighbors.length ? {
      x: neighbors.reduce((sum, p) => sum + p.x, 0) / neighbors.length,
      y: neighbors.reduce((sum, p) => sum + p.y, 0) / neighbors.length,
    } : origin;
    const distance = neighbors.length ? 140 : radius;
    const point = saved ?? { x: anchor.x + Math.cos(angle) * distance, y: anchor.y + Math.sin(angle) * distance };
    return { ...node, ...point, anchorX: point.x, anchorY: point.y, ...(saved ? { fx: saved.x, fy: saved.y } : {}) };
  });
  const sim = forceSimulation(simNodes)
    .force('link', forceLink<typeof simNodes[number], typeof links[number]>(links).id(n => n.id).distance(165).strength(0.3))
    .force('charge', forceManyBody().strength(-180))
    .force('collide', forceCollide<typeof simNodes[number]>().radius(n => Math.hypot(n.width, n.height) / 2 + 8).iterations(3))
    .force('x', forceX<typeof simNodes[number]>(n => n.anchorX).strength(0.025))
    .force('y', forceY<typeof simNodes[number]>(n => n.anchorY).strength(0.025))
    .stop();
  sim.tick(Math.ceil(Math.log(sim.alphaMin()) / Math.log(1 - sim.alphaDecay())));
  return Object.fromEntries(simNodes.map(n => [n.id, positions[n.id] ?? { x: n.x, y: n.y }]));
}
