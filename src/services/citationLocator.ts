/**
 * citationLocator.ts — BEV-155 方案 2：引用片段 → 句级 CFI 定位
 *
 * 模型在回答里给出它依据的逐字原文片段（quote），这里把 quote 在所属段落 chunk 的
 * 句子序列中定位，得到需要高亮的句子 CFI（可跨多句）。定位失败时由 resolveCitations
 * 兜底为「整段各句 / 段落起点」。句子级 CFI 来自 sentences 表（chunk_id + seq_in_chunk）。
 */

import { getDb } from './db';
import { isTauri } from './env';
import type { Citation, CitationCandidate, CitationMarker } from './aiChatService';
import * as trace from './aiChatTrace';

export interface ChunkSentence {
  text: string;
  cfiRange: string;
  seqInChunk: number;
}

/** 取某段落 chunk 下的句子（按 chunk 内顺序），每句带自己的 CFI。 */
export async function fetchChunkSentences(chunkId: string): Promise<ChunkSentence[]> {
  if (!isTauri() || !chunkId) return [];
  try {
    const db = await getDb();
    const rows = await db.select<{ text: string; cfi_range: string; seq_in_chunk: number | null }[]>(
      `SELECT text, cfi_range, seq_in_chunk
         FROM sentences
        WHERE chunk_id = ?
        ORDER BY seq_in_chunk`,
      [chunkId],
    );
    return rows
      .filter(r => !!r.cfi_range)
      .map(r => ({ text: r.text, cfiRange: r.cfi_range, seqInChunk: r.seq_in_chunk ?? 0 }));
  } catch (e) {
    console.warn('[citation] 取句子失败:', e);
    return [];
  }
}

/**
 * 引用验真的规范化：
 * - 折叠所有空白（空格、换行、制表符）
 * - 统一中英文引号（""''）为直引号（""）
 * - 统一中英文冒号（：:）为中文冒号（：）
 * 不转小写，保留大小写差异用于验真，但验真时做大小写不敏感匹配。
 */
function normalizeForVerification(s: string): string {
  return s
    .replace(/\s+/g, '') // 去除所有空白
    .replace(/['']/g, '"') // 中英文单引号 → 直引号
    .replace(/[""]/g, '"') // 中文双引号 → 直引号
    .replace(/[:：]/g, '：'); // 中英文冒号 → 中文冒号
}

/** 归一化：折叠空白、去首尾、转小写，便于跨大小写/换行匹配。 */
function norm(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** 两串的最长公共子串长度（quote 短、句子中等，规模可接受）。 */
function longestCommonSubstr(a: string, b: string): number {
  if (!a || !b) return 0;
  const m = a.length, n = b.length;
  let prev = new Array<number>(n + 1).fill(0);
  let best = 0;
  for (let i = 1; i <= m; i++) {
    const cur = new Array<number>(n + 1).fill(0);
    for (let j = 1; j <= n; j++) {
      if (a[i - 1] === b[j - 1]) {
        cur[j] = prev[j - 1] + 1;
        if (cur[j] > best) best = cur[j];
      }
    }
    prev = cur;
  }
  return best;
}

/**
 * 在 chunk 的句子序列里定位 quote，返回覆盖到的句子下标区间 [startIdx, endIdx]；定位不到返回 null。
 * 策略：① 规范化拼接串里精确子串匹配 → 映射回覆盖的句子；② 失败时取与 quote 公共子串最长的句子（模糊兜底）。
 */
export function locateQuote(
  quote: string,
  sentences: ChunkSentence[],
): { startIdx: number; endIdx: number } | null {
  const q = norm(quote);
  if (!q || sentences.length === 0) return null;

  // 规范化拼接 + 记录每句在拼接串里的 [s, e) 偏移（句间补一个空格分隔）
  const spans: { s: number; e: number }[] = [];
  let acc = '';
  for (const sent of sentences) {
    const t = norm(sent.text);
    const start = acc.length;
    acc += t;
    spans.push({ s: start, e: acc.length });
    acc += ' ';
  }

  // ① 精确子串
  const pos = acc.indexOf(q);
  if (pos !== -1) {
    const qEnd = pos + q.length;
    let startIdx = 0;
    let endIdx = sentences.length - 1;
    for (let i = 0; i < spans.length; i++) {
      if (spans[i].e > pos) { startIdx = i; break; }
    }
    for (let i = spans.length - 1; i >= 0; i--) {
      if (spans[i].s < qEnd) { endIdx = i; break; }
    }
    if (endIdx < startIdx) endIdx = startIdx;
    return { startIdx, endIdx };
  }

  // ② 模糊兜底：与 quote 公共子串最长的句子
  let best = -1;
  let bestLen = 0;
  for (let i = 0; i < sentences.length; i++) {
    const len = longestCommonSubstr(q, norm(sentences[i].text));
    if (len > bestLen) { bestLen = len; best = i; }
  }
  // 阈值：至少命中 8 个字符，或覆盖 quote 一半，避免乱配
  if (best >= 0 && bestLen >= Math.max(8, Math.floor(q.length * 0.5))) {
    return { startIdx: best, endIdx: best };
  }
  return null;
}

/**
 * 逐字校验：检查 quote 是否真的出现在 chunkText 中（规范化后）。
 * 用于判断引用真伪，防止模型编造/改写引文。
 * 返回 true 当且仅当规范化后的 quote 是规范化后 chunkText 的子串（大小写不敏感）。
 */
export function verifyQuote(quote: string, chunkText: string): boolean {
  if (!quote || !chunkText) return false;
  const q = normalizeForVerification(quote).toLowerCase();
  const text = normalizeForVerification(chunkText).toLowerCase();
  return text.includes(q);
}

/**
 * 把回答里抽到的标记（含逐字片段）逐条解析成可跳转/高亮的 Citation。
 * BEV-304 引用逐字校验门：先验真、再分档、才定位。
 * - 编号无效（越界）→ trust='invalid'，不进结果
 * - 编号有效，无 quote → trust='paragraph'，高亮整段（无逐字声称）
 * - 编号有效，quote 是原文子串 → trust='trusted'，定位到句子高亮
 * - 编号有效，quote 不是子串（编造/改写）→ trust='unverified'，不进结果
 * 句子查询按 chunk 缓存，避免同段重复查库。
 */
export async function resolveCitations(
  markers: CitationMarker[],
  candidates: CitationCandidate[],
): Promise<Citation[]> {
  if (markers.length === 0 || candidates.length === 0) return [];
  const byIndex = new Map(candidates.map(c => [c.index, c]));
  const sentenceCache = new Map<string, ChunkSentence[]>();
  const result: Citation[] = [];
  let no = 0;
  let verifiedCount = 0;
  let unverifiedCount = 0;
  let invalidCount = 0;

  for (const mk of markers) {
    const cand = byIndex.get(mk.chunkIndex);
    if (!cand) {
      // 越界 / 幻觉编号 → invalid
      invalidCount++;
      continue;
    }

    let sentences = sentenceCache.get(cand.chunkId);
    if (!sentences) {
      sentences = await fetchChunkSentences(cand.chunkId);
      sentenceCache.set(cand.chunkId, sentences);
    }

    let jumpCfi = '';
    let highlightCfis: string[] = [];
    let trust: 'trusted' | 'paragraph' | 'unverified' | 'invalid' = 'invalid';

    if (!mk.quote) {
      // 无逐字片段 → 段落级（无逐字声称风险）
      trust = 'paragraph';
      // 兜底：整段（有句子→逐句；否则→段落 cfiStart）
      if (sentences.length > 0) {
        highlightCfis = sentences.map(s => s.cfiRange);
        jumpCfi = highlightCfis[0] ?? cand.cfiStart;
      } else if (cand.cfiStart) {
        highlightCfis = [cand.cfiStart];
        jumpCfi = cand.cfiStart;
      }
    } else {
      // 有逐字片段 → 先验真
      const isVerified = verifyQuote(mk.quote, cand.text);
      if (isVerified) {
        // 验真成功 → 定位到句子
        trust = 'trusted';
        const loc = locateQuote(mk.quote, sentences);
        if (loc) {
          highlightCfis = sentences.slice(loc.startIdx, loc.endIdx + 1).map(s => s.cfiRange);
          jumpCfi = highlightCfis[0] ?? '';
        }
        if (highlightCfis.length === 0) {
          // 定位失败但已验真，兜底整段
          if (sentences.length > 0) {
            highlightCfis = sentences.map(s => s.cfiRange);
            jumpCfi = highlightCfis[0] ?? cand.cfiStart;
          } else if (cand.cfiStart) {
            highlightCfis = [cand.cfiStart];
            jumpCfi = cand.cfiStart;
          }
        }
        verifiedCount++;
      } else {
        // 验真失败 → 编造/改写
        trust = 'unverified';
        unverifiedCount++;
        // 不进结果列表、正文会被清掉
        continue;
      }
    }

    result.push({
      no: ++no,
      chunkIndex: mk.chunkIndex,
      quote: mk.quote,
      text: mk.quote || cand.text.slice(0, 80),
      jumpCfi,
      highlightCfis,
      bookId: cand.bookId,
      bookTitle: cand.bookTitle,
      trust,
    });
  }

  // BEV-304 trace：打点验真结果
  trace.traceCitationVerification(verifiedCount, unverifiedCount, invalidCount);
  return result;
}
