import {
  forceSimulation,
  forceLink,
  forceManyBody,
  forceCenter,
  forceCollide,
} from 'd3-force';

interface InputNode {
  id: string;
  width: number;
  height: number;
}

interface InputEdge {
  source: string;
  target: string;
}

interface WorkerInput {
  nodes: InputNode[];
  edges: InputEdge[];
}

interface SimNode extends InputNode {
  x: number;
  y: number;
  index?: number;
}

self.onmessage = (e: MessageEvent<WorkerInput>) => {
  const { nodes, edges } = e.data;

  // 给每个节点一个不同的初始位置，避免全部重叠导致 d3-force 产生 NaN
  const radius = Math.max(50, nodes.length * 8);
  const simNodes: SimNode[] = nodes.map((n, i) => {
    const angle = (i / nodes.length) * 2 * Math.PI;
    return { ...n, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
  });
  const idToIndex = new Map(simNodes.map((n, i) => [n.id, i]));

  const simLinks = edges
    .filter(edge => idToIndex.has(edge.source) && idToIndex.has(edge.target))
    .map(edge => ({ source: idToIndex.get(edge.source)!, target: idToIndex.get(edge.target)! }));

  const simulation = forceSimulation<SimNode>(simNodes)
    .force('link', forceLink(simLinks).distance(120).strength(0.5))
    .force('charge', forceManyBody<SimNode>().strength(-300))
    .force('center', forceCenter(0, 0))
    .force('collide', forceCollide<SimNode>().radius(n => Math.max(n.width, n.height) / 2 + 10))
    .stop();

  const tickCount = Math.ceil(
    Math.log(simulation.alphaMin()) / Math.log(1 - simulation.alphaDecay()),
  );
  for (let i = 0; i < tickCount; i++) simulation.tick();

  self.postMessage({
    nodes: simNodes.map(n => ({ id: n.id, x: n.x, y: n.y })),
  });
};
