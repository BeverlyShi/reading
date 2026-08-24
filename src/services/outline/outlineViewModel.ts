/**
 * outline/outlineViewModel.ts — 大纲快照 → 大纲页要渲染的那棵树（大纲页 · 批 4）
 *
 * 库里的快照是一张扁平节点表（父指针 + position）加一张链接表，页面要的是「议题 → 观点 →
 * 材料」三层嵌套，外加每条观点身上挂的冲突/对比链接。这里只做这一次形状转换，纯函数：
 * 不碰库、不碰 React，方便单测。
 *
 * 链接是无向的（规范序 aNodeId < bNodeId），页面要在**两端**的观点上都显示一条，所以按
 * 节点 id 双向索引一遍；对端节点已经不在快照里（理论上删节点会连带删链接，防一手）就跳过。
 */
import type {
  OutlineConfidence, OutlineLinkKind, OutlineNode, OutlineSnapshot, OutlineSourceKind,
} from '@reading/core/outline';

export interface OutlineMaterialView {
  id: string;
  text: string;
  sourceKind: OutlineSourceKind | null;
  sourceChunkId: string | null;
  sourceLabel: string;
}

export interface OutlineLinkView {
  id: string;
  kind: OutlineLinkKind;
  note: string;
  /** 对端观点的原句（页面自己截断） */
  peerText: string;
}

export interface OutlineClaimView {
  id: string;
  text: string;
  body: string | null;
  confidence: OutlineConfidence;
  materials: OutlineMaterialView[];
  links: OutlineLinkView[];
}

export interface OutlineIssueView {
  id: string;
  text: string;
  claims: OutlineClaimView[];
}

/** 确信度三态的人话与视觉：符号 + 说明 + 颜色（沿用库里已有的语义色，不新造）。 */
export const CONFIDENCE_MARKS: Record<OutlineConfidence, {
  symbol: string;
  label: string;
  className: string;
}> = {
  confirmed: { symbol: '✓', label: '已证实', className: 'text-green-600' },
  doubtful: { symbol: '?', label: '存疑', className: 'text-amber-600 dark:text-amber-400' },
  pending: { symbol: '○', label: '待查', className: 'text-muted-foreground/70' },
};

/** confidence 缺省（老数据 / 非 claim 节点）一律按「待查」看。 */
export function confidenceOf(node: Pick<OutlineNode, 'confidence'>): OutlineConfidence {
  return node.confidence ?? 'pending';
}

export const LINK_KIND_LABELS: Record<OutlineLinkKind, string> = {
  conflict: '冲突',
  contrast: '对比',
};

/** 超过 n 个字就截断加省略号（中文按字数算，不玩宽度）。 */
export function truncate(text: string, n: number): string {
  const s = text.trim();
  return s.length > n ? `${s.slice(0, n)}…` : s;
}

/** body 的预览：只取第一段（空行分段），再按字数截断。 */
export function bodyPreview(body: string | null, n = 60): string {
  const first = (body ?? '').replace(/\r\n/g, '\n').split(/\n\s*\n+/)
    .map(seg => seg.trim()).find(seg => seg !== '');
  return first ? truncate(first.replace(/\n/g, ' '), n) : '';
}

/** 快照 → 页面那棵树。position 已经是同层顺序（写入时重排过），这里照它排。 */
export function buildOutlineView(snapshot: OutlineSnapshot): OutlineIssueView[] {
  const byPosition = (a: OutlineNode, b: OutlineNode) => a.position - b.position;
  const childrenOf = (parentId: string, kind: OutlineNode['kind']) =>
    snapshot.nodes.filter(n => n.parentId === parentId && n.kind === kind).slice().sort(byPosition);

  const textById = new Map(snapshot.nodes.map(n => [n.id, n.text]));
  const linksByNode = new Map<string, OutlineLinkView[]>();
  for (const link of snapshot.links) {
    for (const [self, peer] of [[link.aNodeId, link.bNodeId], [link.bNodeId, link.aNodeId]]) {
      const peerText = textById.get(peer);
      if (peerText === undefined) continue;
      const list = linksByNode.get(self) ?? [];
      list.push({ id: link.id, kind: link.kind, note: link.note, peerText });
      linksByNode.set(self, list);
    }
  }

  return snapshot.nodes
    .filter(n => n.parentId === null && n.kind === 'issue')
    .slice()
    .sort(byPosition)
    .map(issue => ({
      id: issue.id,
      text: issue.text,
      claims: childrenOf(issue.id, 'claim').map(claim => ({
        id: claim.id,
        text: claim.text,
        body: claim.body,
        confidence: confidenceOf(claim),
        materials: childrenOf(claim.id, 'material').map(m => ({
          id: m.id,
          text: m.text,
          sourceKind: m.sourceKind,
          sourceChunkId: m.sourceChunkId,
          sourceLabel: m.sourceLabel,
        })),
        links: linksByNode.get(claim.id) ?? [],
      })),
    }));
}
