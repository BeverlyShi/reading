/**
 * retrieval/neighbors.ts — 邻块扩展的纯逻辑核心（BEV-378 A1，从
 * agentV2/research/tools/deliveryContext.ts 的 loadAdjacentChunkText 抽出）。
 *
 * 只决定「要取哪些 seq」与「怎么把邻块文本装配成交付块」，实际查库（按 chapter_chunk_id
 * + seq 查 paragraph_chunks）留在调用方（deliveryContext.ts 是 Tauri 适配器；评测侧
 * 走 Node 适配器）。
 *
 * 已知缺陷（BEV-368 方案 D 遗留的 C2，本阶段只标注不修）：
 * - 跨命中不去重：相邻两个命中会让同一段正文在交付文本里出现两次；
 * - 无全局预算：只有每命中 maxChars 的截断上限，没有跨候选的总字数预算。
 */

/** 邻块要取的 seq 号：当前命中 chunk 的前一个与后一个。 */
export function adjacentSeqs(seq: number): [number, number] {
  return [seq - 1, seq + 1];
}

export interface AdjacentBlockInput {
  bookTitle: string;
  chapterTitle?: string;
  /** 适配器按 seq 升序查回的邻块文本（join 前的原始行，通常是 2 段：前一段/后一段） */
  neighborTexts: string[];
  /** 单候选邻接上下文的截断上限（对齐 deliveryContext.ts 的 ADJACENT_CONTEXT_MAX_CHARS） */
  maxChars: number;
}

/**
 * 把邻块文本装配成交付块：「【邻接上下文 · 书名 · 章节】\n截断后的正文」。
 * 无邻块文本（适配器查不到 / 命中 chunk 本身已不存在）时返回 undefined，不产出空区块。
 */
export function assembleAdjacentContextBlock(input: AdjacentBlockInput): string | undefined {
  const joined = input.neighborTexts.join('\n');
  if (!joined) return undefined;
  const truncated = joined.slice(0, input.maxChars);
  const location = input.chapterTitle ? `《${input.bookTitle}》· ${input.chapterTitle}` : `《${input.bookTitle}》`;
  return `【邻接上下文 · ${location}】\n${truncated}`;
}
