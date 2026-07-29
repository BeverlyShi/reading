/**
 * research/passageExtract.ts — 网页正文 → 少量相关段落的确定性提取（BEV-373）
 *
 * read_page 的核心：不整页注入 transcript，只挑与研究问题相关的 2～3 段。纯代码、零模型
 * 调用——结构分段（空行聚段 + 短行标题线索）之后按词面重叠度（简化版 BM-lite：tf × idf，
 * idf 就地按本页段落集合现算）打分取 top。
 *
 * 必须是确定性纯函数：同输入同输出（打分相同时按 paragraphIndex 升序 tie-break），这是
 * read_page 幂等重放（同一 actionId 的技术重试/崩溃恢复）不需要真的重新走一遍模型或落一份
 * 「提取结果」快照的前提——重放时只要重新喂同一份原始正文，就能确定性地重建同一组段落。
 *
 * hasSubstantivePassage（BEV-378）是抽取前置的质量闸：判断抓到的正文里是否存在至少一段
 * 「像样的正文」，用于挡住反爬/壳页/导航菜单类页面——这类页面按长度阈值也能凑出「段落」，
 * 但读起来毫无实质内容，不该产出候选。
 */

import { TRANSCRIPT_RESULT_MAX_CHARS } from './limits';

export interface ExtractedPassage {
  text: string;
  paragraphIndex: number;
  heading?: string;
}

export interface ExtractPassagesInput {
  content: string;
  resolvedQuestion: string;
  query: string;
}

const MIN_PARAGRAPH_LENGTH = 40;
const MAX_HEADING_LENGTH = 40;
const MAX_PASSAGES = 3;

interface RawParagraph {
  text: string;
  heading?: string;
  paragraphIndex: number;
}

/** 中文标点里最常见的句读符号；标题线索行不应包含它们 */
const SENTENCE_PUNCTUATION_RE = /[。.!?！？]/;

function segmentParagraphs(content: string): RawParagraph[] {
  const lines = content.split(/\r?\n/);
  const blocks: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.trim() === '') {
      if (current.length > 0) {
        blocks.push(current);
        current = [];
      }
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) blocks.push(current);

  const paragraphs: RawParagraph[] = [];
  let pendingHeading: string | undefined;
  let index = 0;
  for (const block of blocks) {
    if (block.length === 1) {
      const line = block[0].trim();
      const looksLikeHeading = line.length > 0
        && line.length <= MAX_HEADING_LENGTH
        && !SENTENCE_PUNCTUATION_RE.test(line);
      if (looksLikeHeading) {
        pendingHeading = line;
        continue;
      }
    }
    const text = block.join(' ').replace(/\s+/g, ' ').trim();
    if (text.length < MIN_PARAGRAPH_LENGTH) continue;
    paragraphs.push({ text, heading: pendingHeading, paragraphIndex: index });
    index += 1;
    pendingHeading = undefined;
  }
  return paragraphs;
}

/** 拉丁词 + CJK 二元切分（简化分词，不依赖分词库） */
function tokenize(text: string): string[] {
  const tokens: string[] = [];
  const latinMatches = text.match(/[A-Za-z0-9]+/g) ?? [];
  for (const word of latinMatches) tokens.push(word.toLowerCase());
  const cjkRuns = text.match(/[一-鿿]+/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.push(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i += 1) tokens.push(run.slice(i, i + 2));
  }
  return tokens;
}

const LINK_LIST_LINE_MAX_LENGTH = 25;

/**
 * 判断一个由连续非空行构成的块是不是更像"链接列表"（导航菜单/侧边栏），而非正文段落：
 * 块内多数非空行长度低于 LINK_LIST_LINE_MAX_LENGTH——正文段落一般不会呈现这种逐行短促的
 * 规律，导航链接堆叠起来才会。
 */
function isLinkListBlock(lines: string[]): boolean {
  const nonEmpty = lines.map(line => line.trim()).filter(line => line.length > 0);
  if (nonEmpty.length === 0) return false;
  const shortCount = nonEmpty.filter(line => line.length < LINK_LIST_LINE_MAX_LENGTH).length;
  return shortCount / nonEmpty.length > 0.5;
}

/**
 * read_page 抓取质量闸（BEV-378）：判断抓到的正文里是否存在至少一段「像样的正文」——
 * 长度达标（≥ MIN_PARAGRAPH_LENGTH）且不是链接列表拼接。反爬/重 JS/壳页往往整页都是
 * 导航菜单短行堆叠，segmentParagraphs 按拼接后总长度过滤会误判这类堆叠为合格段落；
 * 必须回到分块阶段的逐行长度分布才能识别出「一堆短链接拼成一条长文本」这种情况。
 *
 * 不合格时 tools/readPage.ts 直接把该次 read_page settle 为 failed('extraction_junk')，
 * 不调用 extractPassages、不登记候选——垃圾抽取不该产出候选，模型只能引用其检索摘要。
 */
export function hasSubstantivePassage(content: string): boolean {
  const lines = content.split(/\r?\n/);
  const blocks: string[][] = [];
  let current: string[] = [];
  for (const line of lines) {
    if (line.trim() === '') {
      if (current.length > 0) {
        blocks.push(current);
        current = [];
      }
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) blocks.push(current);

  for (const block of blocks) {
    if (block.length === 1) {
      const line = block[0].trim();
      const looksLikeHeading = line.length > 0
        && line.length <= MAX_HEADING_LENGTH
        && !SENTENCE_PUNCTUATION_RE.test(line);
      if (looksLikeHeading) continue;
    }
    const text = block.join(' ').replace(/\s+/g, ' ').trim();
    if (text.length < MIN_PARAGRAPH_LENGTH) continue;
    if (isLinkListBlock(block)) continue;
    return true;
  }
  return false;
}

export function extractPassages(input: ExtractPassagesInput): ExtractedPassage[] {
  const paragraphs = segmentParagraphs(input.content);
  if (paragraphs.length === 0) return [];

  const queryTokens = new Set([...tokenize(input.resolvedQuestion), ...tokenize(input.query)]);
  if (queryTokens.size === 0) return [];

  const paragraphTokens = paragraphs.map(p => tokenize(p.text));
  const documentCount = paragraphs.length;
  const documentFrequency = new Map<string, number>();
  for (const term of queryTokens) {
    let count = 0;
    for (const tokens of paragraphTokens) {
      if (tokens.includes(term)) count += 1;
    }
    documentFrequency.set(term, count);
  }

  const scored = paragraphs.map((paragraph, i) => {
    const tokens = paragraphTokens[i];
    const termFrequency = new Map<string, number>();
    for (const token of tokens) termFrequency.set(token, (termFrequency.get(token) ?? 0) + 1);

    let score = 0;
    for (const term of queryTokens) {
      const tf = termFrequency.get(term);
      const df = documentFrequency.get(term);
      if (!tf || !df) continue;
      // +1 平滑：df 覆盖全部段落时 idf 不会被压到 0，仍保留区分度
      const idf = Math.log((documentCount + 1) / df);
      score += tf * idf;
    }
    return { paragraph, score };
  });

  const relevant = scored.filter(s => s.score > 0);
  relevant.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.paragraph.paragraphIndex - b.paragraph.paragraphIndex;
  });

  return relevant.slice(0, MAX_PASSAGES).map(({ paragraph }) => ({
    text: paragraph.text.slice(0, TRANSCRIPT_RESULT_MAX_CHARS),
    paragraphIndex: paragraph.paragraphIndex,
    ...(paragraph.heading ? { heading: paragraph.heading } : {}),
  }));
}
