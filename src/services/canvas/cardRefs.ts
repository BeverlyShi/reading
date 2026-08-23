/**
 * canvas/cardRefs.ts — 卡片之间的引用关系（卡片引用与关联卡 · 批 1）
 *
 * 引用是活在 doc_json 里的 TipTap mark（`cardRef { cardId }`），没有引用表：谁引用了谁，
 * 由内存里整批卡片的文档 JSON 现扫出来。连线、孤儿判定、反向入口全部从这里派生。
 *
 * 纯函数层：不碰库、不碰 DOM，只吃 { id, docJson, collapsed } 这样的普通对象。TipTap 文档
 * 的结构在服务层依旧只当数据看——只认 content / marks 两个字段，其余节点类型一概递归穿过去。
 */

/** mark 的 type 名。编辑器扩展（批 2）与这里共用同一个常量，不要各写各的字符串。 */
export const CARD_REF_MARK = 'cardRef';

interface JsonNode {
  content?: unknown;
  marks?: unknown;
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null;

/** 深度优先扫一棵 TipTap 文档树，把 cardRef mark 上的 cardId 按出现顺序收进 out。 */
function walk(node: unknown, out: string[], seen: Set<string>): void {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, out, seen);
    return;
  }
  if (!isObj(node)) return;

  const marks = (node as JsonNode).marks;
  if (Array.isArray(marks)) {
    for (const mark of marks) {
      if (!isObj(mark) || mark.type !== CARD_REF_MARK) continue;
      const attrs = mark.attrs;
      const cardId = isObj(attrs) ? attrs.cardId : undefined;
      // 坏值当没有（画布层口径）：cardId 不是字符串 / 是空串的 mark 直接跳过
      if (typeof cardId !== 'string' || !cardId || seen.has(cardId)) continue;
      seen.add(cardId);
      out.push(cardId);
    }
  }
  walk((node as JsonNode).content, out, seen);
}

/** 从一份 docJson 里抽出被引用的卡片 id（去重、保序；空串 / 坏 JSON → []）。 */
export function extractCardRefs(docJson: string): string[] {
  if (!docJson) return [];
  let doc: unknown;
  try {
    doc = JSON.parse(docJson);
  } catch {
    return [];
  }
  const out: string[] = [];
  walk(doc, out, new Set());
  return out;
}

/**
 * docJson 字符串 → 引用列表的缓存。打字每停一拍就重扫全画布的文档太浪费，而 docJson 是不可变
 * 字符串，改一个字就是另一把钥匙，直接拿它当身份。上限满了整张清掉（画布规模是几十张卡，
 * 真 LRU 的记账成本比重扫还贵）。
 */
const REF_CACHE = new Map<string, string[]>();
const REF_CACHE_MAX = 500;

function cachedRefs(docJson: string): string[] {
  const hit = REF_CACHE.get(docJson);
  if (hit) return hit;
  const refs = extractCardRefs(docJson);
  if (REF_CACHE.size >= REF_CACHE_MAX) REF_CACHE.clear();
  REF_CACHE.set(docJson, refs);
  return refs;
}

/** 反向索引：被引用的卡 id → 引用它的卡 id 集合。没被引用过的卡不出现在 map 里。 */
export function buildRefIndex(
  cards: ReadonlyArray<{ id: string; docJson: string }>,
): Map<string, Set<string>> {
  const index = new Map<string, Set<string>>();
  for (const card of cards) {
    for (const target of cachedRefs(card.docJson)) {
      const sources = index.get(target);
      if (sources) sources.add(card.id);
      else index.set(target, new Set([card.id]));
    }
  }
  return index;
}

/**
 * 画布上要画的引用连线。两端都得是画布上真实存在、且没收起的卡——收起卡没有节点，
 * 连过去就是一根指着空气的线；自引用同理不画。
 */
export function deriveRefEdges(
  cards: ReadonlyArray<{ id: string; docJson: string; collapsed: boolean }>,
): Array<{ source: string; target: string }> {
  const onCanvas = new Set(cards.filter(c => !c.collapsed).map(c => c.id));
  const edges: Array<{ source: string; target: string }> = [];
  for (const card of cards) {
    if (card.collapsed) continue;
    for (const target of cachedRefs(card.docJson)) {
      if (target === card.id || !onCanvas.has(target)) continue;
      edges.push({ source: card.id, target });
    }
  }
  return edges;
}

/**
 * 孤儿：收起了、又没有任何**别的**卡引用它——既不在画布上，也没有入口点开，等于凭空消失。
 * 自引用不算数（一张卡引用自己救不了自己）。调用方拿它去提示 / 自动钉回画布。
 */
export function findOrphanCollapsed(
  cards: ReadonlyArray<{ id: string; docJson: string; collapsed: boolean }>,
): string[] {
  const index = buildRefIndex(cards);
  return cards
    .filter(c => {
      if (!c.collapsed) return false;
      const sources = index.get(c.id);
      if (!sources) return true;
      return ![...sources].some(s => s !== c.id);
    })
    .map(c => c.id);
}
