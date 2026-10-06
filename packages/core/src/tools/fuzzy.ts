/**
 * tools/fuzzy.ts — 按名字模糊匹配，不命中就给候选（贯穿六件工具的规矩之一）。
 *
 * 工具面 V2 对外**用名字不用 ID**：主题名、来源名、页面标题都是用户嘴里说的那个词，大小写、
 * 空格、只说半截都是常态。所以匹配分三层：精确 → 包含 → 相似。
 *
 * 关键在**不乱选**：包含命中多个时不挑一个继续，而是把候选还给模型让它问用户（评测用例
 * 「anthropic 今天有啥」盯的就是这一条）。一个都不像时按字符二元组的 Dice 系数排个相近清单，
 * 中英文同一套——中文没有分词也能靠二元组排出「Anthropic 博客」这类近邻。
 */

/** 匹配结果：hit 非空即唯一命中，否则 candidates 是给用户挑的候选（可能为空） */
export interface FuzzyMatch<T> {
  hit: T | null;
  candidates: T[];
}

const norm = (text: string) => text.trim().toLowerCase();

/** 字符二元组集合；一个字的名字退化成它自己，否则短名永远算不出相似度 */
function bigrams(text: string): string[] {
  if (text.length <= 1) return [text];
  const pairs: string[] = [];
  for (let i = 0; i < text.length - 1; i += 1) pairs.push(text.slice(i, i + 2));
  return pairs;
}

/** Dice 系数：2×交集 / 两边之和，0 = 毫不相干，1 = 完全一样 */
function dice(a: string, b: string): number {
  if (!a || !b) return 0;
  const left = bigrams(a);
  const right = bigrams(b);
  const pool = [...right];
  let shared = 0;
  for (const pair of left) {
    const at = pool.indexOf(pair);
    if (at >= 0) {
      shared += 1;
      pool.splice(at, 1);
    }
  }
  return (2 * shared) / (left.length + right.length);
}

/**
 * 按名字找一个东西。命中规则：唯一精确相等 → 唯一互相包含 → 都不成就给相近候选。
 * max 是候选条数上限，多了对模型没用，只会占上下文。
 */
export function matchByName<T>(
  query: string,
  items: readonly T[],
  nameOf: (item: T) => string,
  max = 5,
): FuzzyMatch<T> {
  const needle = norm(query);
  if (!needle) return { hit: null, candidates: [] };

  const exact = items.filter(item => norm(nameOf(item)) === needle);
  if (exact.length === 1) return { hit: exact[0], candidates: [] };

  const contains = items.filter(item => {
    const name = norm(nameOf(item));
    return name.includes(needle) || needle.includes(name);
  });
  if (contains.length === 1) return { hit: contains[0], candidates: [] };
  if (contains.length > 1) {
    const byLength = [...contains].sort((a, b) => nameOf(a).length - nameOf(b).length);
    return { hit: null, candidates: byLength.slice(0, max) };
  }

  const scored = items
    .map(item => ({ item, score: dice(needle, norm(nameOf(item))) }))
    .filter(entry => entry.score > 0)
    .sort((a, b) => b.score - a.score);
  return { hit: null, candidates: scored.slice(0, max).map(entry => entry.item) };
}

/** 一个都没匹配上时说的那句话：kind 是「来源」「主题」「页面」这类对外说法 */
export function noMatchMessage(kind: string, query: string, candidateNames: string[]): string {
  if (candidateNames.length === 0) return `没有叫「${query}」的${kind}，库里也没有相近的名字`;
  return `没有叫「${query}」的${kind}，相近的有：${candidateNames.join('、')}`;
}

/** 命中多个时说的那句话：把选择权交回用户，工具不替他挑 */
export function ambiguousMessage(kind: string, query: string, names: string[]): string {
  return `「${query}」匹配到多个${kind}：${names.join('、')}，请让用户指明是哪一个`;
}

/**
 * 没拿到唯一命中时该说哪句话：候选都「含着」用户给的那个词 = 匹配到多个，要用户挑；
 * 只是长得像 = 根本没有这个东西，是「相近的有 A、B」。两句话的下一步不一样，不能混着说。
 * labelOf 是候选的展示名（缺省就是名字）：重名的东西由调用方补上类型、短 ID、路径，
 * 用户分得清、模型也能原样传回来；判断是不是「匹配到多个」仍按 nameOf。
 */
export function unmatchedMessage<T>(
  kind: string,
  query: string,
  match: FuzzyMatch<T>,
  nameOf: (item: T) => string,
  labelOf: (item: T) => string = nameOf,
): string {
  const names = match.candidates.map(labelOf);
  const needle = norm(query);
  const ambiguous = match.candidates.length > 1 && match.candidates.every(item => {
    const name = norm(nameOf(item));
    return name.includes(needle) || needle.includes(name);
  });
  return ambiguous ? ambiguousMessage(kind, query, names) : noMatchMessage(kind, query, names);
}
