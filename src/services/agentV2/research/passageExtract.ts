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
