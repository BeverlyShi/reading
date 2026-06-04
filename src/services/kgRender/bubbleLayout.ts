import type { GraphData } from './graphBuilder';
import type { LayoutResult } from './elkLayout';
import { estimateNodeSize } from './elkLayout';

const WORKER_TIMEOUT_MS = 5000;

function gridFallbackPos(index: number, total: number): { x: number; y: number } {
  const cols = Math.ceil(Math.sqrt(total));
  const col = index % cols;
  const row = Math.floor(index / cols);
  return { x: col * 180, y: row * 80 };
}

type SizedNode = { id: string; width: number; height: number };
type SimpleEdge = { source: string; target: string };

export async function computeBubbleLayout(graphData: GraphData): Promise<LayoutResult> {
  const sizedNodes: SizedNode[] = graphData.nodes.map(n => ({
    id: n.id,
    ...estimateNodeSize(n),
  }));

  const edges: SimpleEdge[] = graphData.centripetalEdges.map(e => ({
    source: e.source_node_id,
    target: e.target_node_id,
  }));

  try {
    return await runWorker(sizedNodes, edges);
  } catch {
    return runMainThreadFallback(sizedNodes, edges);
  }
}

function runWorker(nodes: SizedNode[], edges: SimpleEdge[]): Promise<LayoutResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL('../../workers/forceWorker.ts', import.meta.url),
      { type: 'module' },
    );

    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error('forceWorker timeout'));
    }, WORKER_TIMEOUT_MS);

    worker.onmessage = ({ data }: MessageEvent<{ nodes: Array<{ id: string; x: number; y: number }> }>) => {
      clearTimeout(timer);
      worker.terminate();

      const posMap = new Map(data.nodes.map(n => [n.id, n]));
      const resultNodes = nodes.map((n, i) => {
        const pos = posMap.get(n.id) ?? { x: 0, y: 0 };
        const x = Number.isFinite(pos.x) ? pos.x : gridFallbackPos(i, nodes.length).x;
        const y = Number.isFinite(pos.y) ? pos.y : gridFallbackPos(i, nodes.length).y;
        return { id: n.id, x, y, width: n.width, height: n.height };
      });

      if (resultNodes.some(n => !Number.isFinite(n.x) || !Number.isFinite(n.y))) {
        console.warn('[bubbleLayout] Worker returned NaN positions, using grid fallback');
      }

      resolve({ nodes: resultNodes, edges: [] });
    };

    worker.onerror = err => {
      clearTimeout(timer);
      worker.terminate();
      reject(err);
    };

    worker.postMessage({ nodes, edges });
  });
}

async function runMainThreadFallback(nodes: SizedNode[], edges: SimpleEdge[]): Promise<LayoutResult> {
  const { forceSimulation, forceLink, forceManyBody, forceCenter, forceCollide } =
    await import('d3-force');

  type SimNode = SizedNode & { x: number; y: number; index?: number };
  const radius = Math.max(50, nodes.length * 8);
  const simNodes: SimNode[] = nodes.map((n, i) => {
    const angle = (i / nodes.length) * 2 * Math.PI;
    return { ...n, x: Math.cos(angle) * radius, y: Math.sin(angle) * radius };
  });
  const idToIndex = new Map(simNodes.map((n, i) => [n.id, i]));

  const simLinks = edges
    .filter(e => idToIndex.has(e.source) && idToIndex.has(e.target))
    .map(e => ({ source: idToIndex.get(e.source)!, target: idToIndex.get(e.target)! }));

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

  return {
    nodes: simNodes.map(n => ({ id: n.id, x: n.x, y: n.y, width: n.width, height: n.height })),
    edges: [],
  };
}
