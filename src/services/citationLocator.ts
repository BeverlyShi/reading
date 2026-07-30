/**
 * citationLocator.ts — BEV-155 方案 2：引用片段 → 句级 CFI 定位
 *
 * V1 已退役（BEV-379），本模块保留：BEV-378 P0 将把 locateQuote/verifyQuote 验真接入
 * V2 引用晋升链，勿作为死代码清理。
 *
 * 模型在回答里给出它依据的逐字原文片段（quote），这里把 quote 在所属段落 chunk 的
 * 句子序列中定位，得到需要高亮的句子 CFI（可跨多句）。定位失败时由 resolveCitations
 * 兜底为「整段各句 / 段落起点」。句子级 CFI 来自 sentences 表（chunk_id + seq_in_chunk）。
 */

import { getDb } from './db';
import { isTauri } from './env';
import type { Citation, CitationCandidate, CitationMarker } from './aiChatService';
import type { EvidenceEntry } from './aiChatLedger';
import * as trace from './aiChatTrace';

export interface ChunkSentence {
  text: string;
  cfiRange: string;
  seqInChunk: number;
}

/** BEV-329 PR2：网页证据引用类型（不涉及 CFI，纯网址和元数据） */
export interface WebCitation {
  id: number;          // W 编号
  url: string;
  pageTitle?: string;
  publishedAt?: string;
  fetchedAt?: string;
  quote: string;       // 原文片段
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
 * BEV-322 S5-③：单条引用解析（私有）。
 * 被 resolveCitations 和 resolveEvidenceCitations 共用，以复用逻辑而不是复制。
 */
async function resolveSingleCitation(
  _chunkIndex: number,
  quote: string,
  candidate: CitationCandidate | null | undefined,
  sentenceCache: Map<string, ChunkSentence[]>,
): Promise<{ trust: 'trusted' | 'paragraph' | 'unverified' | 'invalid'; jumpCfi: string; highlightCfis: string[] }> {
  if (!candidate) {
    // 越界 / 幻觉编号 → invalid
    return { trust: 'invalid', jumpCfi: '', highlightCfis: [] };
  }

  let sentences = sentenceCache.get(candidate.chunkId);
  if (!sentences) {
    sentences = await fetchChunkSentences(candidate.chunkId);
    sentenceCache.set(candidate.chunkId, sentences);
  }

  let jumpCfi = '';
  let highlightCfis: string[] = [];
  let trust: 'trusted' | 'paragraph' | 'unverified' | 'invalid' = 'invalid';

  if (!quote) {
    // 无逐字片段 → 段落级（无逐字声称风险）
    trust = 'paragraph';
    // 兜底：整段（有句子→逐句；否则→段落 cfiStart）
    if (sentences.length > 0) {
      highlightCfis = sentences.map(s => s.cfiRange);
      jumpCfi = highlightCfis[0] ?? candidate.cfiStart;
    } else if (candidate.cfiStart) {
      highlightCfis = [candidate.cfiStart];
      jumpCfi = candidate.cfiStart;
    }
  } else {
    // 有逐字片段 → 先验真
    const isVerified = verifyQuote(quote, candidate.text);
    if (isVerified) {
      // 验真成功 → 定位到句子
      trust = 'trusted';
      const loc = locateQuote(quote, sentences);
      if (loc) {
        highlightCfis = sentences.slice(loc.startIdx, loc.endIdx + 1).map(s => s.cfiRange);
        jumpCfi = highlightCfis[0] ?? '';
      }
      if (highlightCfis.length === 0) {
        // 定位失败但已验真，兜底整段
        if (sentences.length > 0) {
          highlightCfis = sentences.map(s => s.cfiRange);
          jumpCfi = highlightCfis[0] ?? candidate.cfiStart;
        } else if (candidate.cfiStart) {
          highlightCfis = [candidate.cfiStart];
          jumpCfi = candidate.cfiStart;
        }
      }
    } else {
      // 验真失败 → 编造/改写
      trust = 'unverified';
    }
  }

  return { trust, jumpCfi, highlightCfis };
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
    const resolved = await resolveSingleCitation(mk.chunkIndex, mk.quote, cand, sentenceCache);

    if (resolved.trust === 'invalid') {
      invalidCount++;
      continue;
    } else if (resolved.trust === 'unverified') {
      unverifiedCount++;
      continue;
    }
    // trusted or paragraph
    if (resolved.trust === 'trusted') verifiedCount++;

    result.push({
      no: ++no,
      chunkIndex: mk.chunkIndex,
      quote: mk.quote,
      text: mk.quote || (cand?.text.slice(0, 80) ?? ''),
      jumpCfi: resolved.jumpCfi,
      highlightCfis: resolved.highlightCfis,
      bookId: cand?.bookId,
      bookTitle: cand?.bookTitle,
      trust: resolved.trust,
    });
  }

  // BEV-304 trace：打点验真结果
  trace.traceCitationVerification(verifiedCount, unverifiedCount, invalidCount);
  return result;
}

/**
 * BEV-322 S5-③：E 编号 → Citation 解析。
 * 模型产 [E3] 标记，前端根据 E id 查账本 evidence，再据 sourceIndex 定位段落、建立 Citation。
 *
 * 分档决策：
 * - eId 查不到 → trust='invalid'（编造 E 编号），从正文删除（渲染层剥除）
 * - eId 查到，候选在 → 走 resolveSingleCitation 同款逻辑（verifyQuote + locateQuote + 分档）
 * - eId 查到，候选缺失（理论不该，防御）→ 用 entry 自带出处直接构造 paragraph 级（跳转 cfiStart，高亮整段）
 */
export async function resolveEvidenceCitations(
  eIds: number[],
  evidence: Array<{ id: number; quote: string; sourceIndex: number; chunkId: string; bookId?: string; bookTitle?: string; cfiStart: string; cfiEnd: string; source?: 'book' | 'web' }>,
  candidates: CitationCandidate[],
): Promise<Citation[]> {
  if (eIds.length === 0 || evidence.length === 0) return [];

  // BEV-329：E/W 编号各自独立序列，本函数只解析书内 [E n]。W 条目混进来会按数字 id
  // 顶替同号 E 条目（sourceIndex=0 → 垃圾定位），必须先剔除；W 引用渲染归 PR2。
  const bookEvidence = evidence.filter(e => e.source !== 'web');
  if (bookEvidence.length === 0) return [];

  const byEid = new Map(bookEvidence.map(e => [e.id, e]));
  const byIndex = new Map(candidates.map(c => [c.index, c]));
  const sentenceCache = new Map<string, ChunkSentence[]>();
  const result: Citation[] = [];
  let no = 0;

  for (const eId of eIds) {
    const entry = byEid.get(eId);
    if (!entry) {
      // eId 查不到 → invalid，正文删除该标记
      continue;
    }

    const cand = byIndex.get(entry.sourceIndex);
    const resolved = await resolveSingleCitation(entry.sourceIndex, entry.quote, cand, sentenceCache);

    // 若候选缺失或解析失败，但 eId 有效，兜底用账本出处直接构造段落级 Citation
    if (!cand || (resolved.trust === 'invalid' && entry.quote)) {
      // 账本 quote 可信，直接用 entry 出处构造 paragraph 级
      result.push({
        no: ++no,
        chunkIndex: entry.sourceIndex,
        quote: entry.quote,
        text: entry.quote,
        jumpCfi: entry.cfiStart,
        highlightCfis: [entry.cfiStart], // 兜底：段落起点
        bookId: entry.bookId,
        bookTitle: entry.bookTitle,
        trust: 'paragraph',
        evidenceId: eId, // 标记来自 E 路径
      });
    } else if (resolved.trust !== 'invalid' && resolved.trust !== 'unverified') {
      // resolved 成功（trusted 或 paragraph）
      result.push({
        no: ++no,
        chunkIndex: entry.sourceIndex,
        quote: entry.quote,
        text: entry.quote || (cand?.text.slice(0, 80) ?? ''),
        jumpCfi: resolved.jumpCfi,
        highlightCfis: resolved.highlightCfis,
        bookId: cand?.bookId ?? entry.bookId,
        bookTitle: cand?.bookTitle ?? entry.bookTitle,
        trust: resolved.trust,
        evidenceId: eId, // 标记来自 E 路径
      });
    }
    // 若 unverified（quote 不是子串），亦从正文删除（不构造 Citation）
  }

  return result;
}

/**
 * BEV-329 PR2：W 编号（网页引用）→ WebCitation 解析。
 * 过滤 source='web' 的账本条目，映射为可展示的 WebCitation 列表（不涉及 CFI）。
 *
 * 特性：
 * - W 编号序列与 E 独立
 * - 不做逐字校验（网页内容已在检索时校验过）
 * - 无 CFI 字段（外链直接打开）
 * - 不持久化（当轮有效，重启后标记被 injectCitationMarkers 清除）
 */
export function resolveWebCitations(
  wIds: number[],
  evidence: EvidenceEntry[],
): WebCitation[] {
  if (wIds.length === 0 || evidence.length === 0) return [];

  // 仅提取 source='web' 的条目
  const webEvidence = evidence.filter(e => e.source === 'web');
  if (webEvidence.length === 0) return [];

  // 构建 W id → entry 映射（W 编号独立序列）
  const byWid = new Map(webEvidence.map(e => [e.id, e]));

  const result: WebCitation[] = [];
  const seen = new Set<number>();
  for (const wId of wIds) {
    if (seen.has(wId)) continue; // 正文重复引用同一 W 编号只出一条
    seen.add(wId);
    const entry = byWid.get(wId);
    if (!entry || !entry.web) continue; // 编号无效或缺 web 字段

    result.push({
      id: wId,
      url: entry.web.url,
      pageTitle: entry.web.pageTitle,
      publishedAt: entry.web.publishedAt,
      fetchedAt: entry.web.fetchedAt,
      quote: entry.quote,
    });
  }

  return result;
}
