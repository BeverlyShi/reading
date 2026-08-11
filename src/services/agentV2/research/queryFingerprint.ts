/**
 * research/queryFingerprint.ts — 检索 query 归一（BEV-363）
 *
 * 两处共用同一口径，必须同源：
 *  - planValidation：判同一问题下的 initialActions/nextActions 是否重复；
 *  - ResearchAttempt.queryFingerprint：让 Supervisor 看出「这个方向搜过且没收获」。
 * 两边若各写一份归一逻辑，判重结果会在大小写/空白上分叉。
 */

/** 折叠空白 + 转小写。不做分词与去停用词——那是检索侧的事，这里只求可比 */
export function fingerprintQuery(query: string): string {
  return query.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * BEV-371：v2 工具闸组合指纹——query + 工具 + 收窄后的目标范围。同 query 换工具、
 * 或同 query/工具换 targetRefs 都算不同方向，不该被判重（v1 的 fingerprintQuery 只管
 * query 本身，无法区分「同一句话搜不同书」）。targetIds 排序后拼接，保证顺序无关。
 */
export function attemptFingerprint(tool: string, query: string, targetIds: string[]): string {
  return `${fingerprintQuery(query)}|${tool}|${[...targetIds].sort().join(',')}`;
}

/**
 * P1-1（BEV-368 §8.7）：evidence-gap 组合指纹——gapId + 工具 + 目标范围，与
 * attemptFingerprint 正交的另一条判重轴：后者按 query 原文判「完全重复调用」，这条按
 * 「同一证据缺口 + 同工具 + 同范围」判「换了措辞但没有实质推进」，见
 * research/tools/toolGate.ts 新增闸门与 docs/agent-v2-retrieval-trace-issues-20260806.md
 * §8.7「推荐方案」。只在调用携带非空 gapId 时才由调用方计算并使用——不带 gapId 的调用
 * （老会话/降级）完全不受这条判重影响，继续只走 attemptFingerprint。
 *
 * #10「Probe 入口契约」：指纹成分不变，变的是**计数单位**——从「调用数」改为「占用过该组合的
 * 不同研究轮数」（persistence/registryAttemptStore.ts consumedGapFingerprints 按 turn_index
 * 聚合）。同一轮多条不同 query 共用一次，跨轮最多占两轮，第三轮才 duplicate_evidence_gap；
 * 完全相同的 query 仍由 attemptFingerprint 拦下。
 */
export function gapFingerprint(gapId: string, tool: string, targetRefs: string[]): string {
  return `${gapId.trim()}|${tool}|${[...targetRefs].sort().join(',')}`;
}

// ── query 相似度（特斯拉方案 4b + Busy Brain 同源指纹问题） ──────────────────────
//
// 上面三条指纹全是**全等比对**，于是同一个缺陷有两个方向的表现：
//  - 措辞微调即可绕过判重——Busy Brain trace 里模型连发三条近似 query（「Busy Brain Test 题目」
//    「Busy Brain Test 20 questions」…）全部逃过判重，把检索预算烧光；
//  - 反过来也答不了「这次算不算真的换了措辞」——特斯拉 trace 里 8/10 收盘数据当时确实在库，
//    只差一次加 "historical data" 的改写就能命中，预算却在改写发生前被同缺口判重耗尽。
// 所以补一把相似度尺子，两个方向共用同一套口径：
//  - research/tools/toolGate.ts 第 7 道闸问「够不够不同 → 放行」（isQuerySubstantiallyDifferent）；
//  - research/sufficiencyGate.ts 的防打转问「是不是太像 → 拦住」（isQuerySubstantiallySame）。
// 两问必须同源，否则会出现「一边判够不同放行、另一边判太像拦住」的自相矛盾。
// 纯 TS 实现、不引依赖：判重是硬闸路径，不值得为一把粗尺子背一个分词库。

/**
 * 无空格书写系统（汉字/假名）——这类字符按**单字**切，不按空白切词。
 * 刻意用单字而不是 bigram：bigram 会把「特斯拉收盘价」和「特斯拉 收盘价」切成两组不同词元
 * （跨空格的 bigram 断掉），而空白差异恰恰必须判成「实质相同」；单字对空白与词序天然免疫。
 * 代价是「同字不同词」会被高估相似度，由下面的高阈值兜住。
 */
const NO_SPACE_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

/** 其余语种的词元字符：字母与数字；标点/空白/符号一律当分隔符 */
const WORD_CHAR = /[\p{L}\p{N}]/u;

/**
 * 归一（折叠空白 + 小写，复用 fingerprintQuery）后切出的词元**集合**。用集合而非序列：
 * 词序调换属「实质相同」，不该被判成换了措辞。刻意不去停用词——停用词表是分语种的，维护
 * 成本与误伤面都比它能带来的精度高。
 */
function queryTokens(query: string): Set<string> {
  const tokens = new Set<string>();
  let buffer = '';
  const flush = () => {
    if (buffer) tokens.add(buffer);
    buffer = '';
  };
  for (const char of fingerprintQuery(query)) {
    if (NO_SPACE_SCRIPT.test(char)) {
      flush();
      tokens.add(char);
    } else if (WORD_CHAR.test(char)) {
      buffer += char;
    } else {
      flush();
    }
  }
  flush();
  return tokens;
}

/**
 * 两条 query 的词面相似度：Dice 系数 2|A∩B|/(|A|+|B|)，取值 0..1，1 = 词元集合完全相同。
 * 选 Dice 不选 Jaccard：两者单调等价（换算只影响阈值取值），但 Dice 对「加了一两个限定词」
 * 掉分更平缓，阈值更好定。任一侧切不出词元（空 query）时按 0 处理——无从比较就不判相同。
 */
export function querySimilarity(a: string, b: string): number {
  const left = queryTokens(a);
  const right = queryTokens(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const token of left) if (right.has(token)) shared += 1;
  return (2 * shared) / (left.size + right.size);
}

/**
 * 「实质相同」的相似度阈值。取 0.9 是刻意的高位：
 *  - 判「相同」的门槛必须窄到只剩措辞微调、词序调换、大小写/空白差异——这几类的 Dice 都在
 *    0.92~1.0；
 *  - 特斯拉那次救命改写（7 个词元的 query 加 "historical data" 两个限定词）Dice 恰好 0.875，
 *    必须落在「不同」侧才放得出去；
 *  - 这把尺子在 toolGate 第 7 道闸的角色是「第 3 轮的逃生口」，后面还有换措辞绝对上限与总检索
 *    预算两道兜底，宁可放宽也不要把唯一一次有效改写堵死。
 */
const SUBSTANTIALLY_SAME_SIMILARITY = 0.9;

/** 两条 query 是否「实质相同」——防打转侧（sufficiencyGate）的判定入口 */
export function isQuerySubstantiallySame(a: string, b: string): boolean {
  return querySimilarity(a, b) >= SUBSTANTIALLY_SAME_SIMILARITY;
}

/**
 * 候选 query 相对一批已试 query 是否「实质不同」——换措辞侧（toolGate 第 7 道闸）的判定入口，
 * 与 isQuerySubstantiallySame 是同一把尺子的正反两面。priors 为空时返回 true（没有可比对象，
 * 谈不上重复）；调用方若要求「拿不到历史就保守拒绝」，需自己先判 priors 非空。
 */
export function isQuerySubstantiallyDifferent(candidate: string, priors: readonly string[]): boolean {
  return !priors.some(prior => isQuerySubstantiallySame(candidate, prior));
}
