/**
 * agent/exitCheck.ts — 出口引用软校验（硬切阶段 3，方案 §2.5）
 *
 * 只打标，不拦截、不重试、不 fallback：旧管线的 assertCitationConsistency 硬闸把「引用对不上」
 * 变成用户拿不到答案，代价远大于收益。这里产出的标记进 trace 与验收统计，答案原样交付。
 *
 * 与 research/quoteVerification.ts 的分工：那套校验的对象是模型**自己声明的逐字引文**
 * （CitationQuote.quote，原文语言），agent 形态下没有这个字段——模型只在句尾打 [[cite:src_N]]。
 * 所以这里改成 v1 口径的「句子对语料」比对：取引用标记之前那一句答案文本，看它有没有一段
 * ≥16 个字符（归一化后）连续命中该证据的语料。中文答案 + 英文原文这类跨语言场景必然 miss，
 * 这正是「打标不拦截」的原因——mismatch 是给人看的信号，不是判决。
 */

import type { AgentEvidence } from './types';

/** 与 quoteVerification.MIN_VERIFIABLE_QUOTE_CHARS 同口径：短于此长度的片段对任何语料都成立 */
export const MIN_MATCH_CHARS = 16;

const CITE_PATTERN = /\[\[cite:(src_\d+)\]\]/g;
/** 句读边界：中文句末标点、分号与换行——待验句从最近一个边界之后开始 */
const SENTENCE_BOUNDARY = /[。！？；!?;\n]/;

export interface ExitCheckResult {
  /** 答案中出现过的别名，去重后按首次出现顺序排列 */
  citedAliases: string[];
  /** 答案没有标注任何引用 */
  zeroCitation: boolean;
  /** 引用了证据表里不存在的别名 */
  invalidIds: string[];
  /** 引用合法、但所在句子在该证据语料里对不上原文 */
  mismatchedAliases: string[];
}

/** 归一化：去掉全部空白（与 quoteVerification.normalizedLengthOf 同口径） */
function normalize(text: string): string {
  return text.replace(/\s+/g, '');
}

/**
 * 验真语料：book 优先用整段 chunk 原文（sourceFacts.text，snippet 是被截断过的），
 * 缺失时回落 snippet；web 没有「整段原文」概念，直接用 snippet（fetch_url 的 snippet
 * 本就是全文）。
 */
function corpusOf(evidence: AgentEvidence): string {
  if (evidence.sourceType === 'book') {
    const text = (evidence.sourceFacts as { text?: unknown }).text;
    if (typeof text === 'string' && text.length > 0) return text;
  }
  return evidence.snippet;
}

/** 归一化后的待验句里，是否存在长度 ≥ MIN_MATCH_CHARS 的连续子串命中语料 */
function hasVerbatimOverlap(sentence: string, corpus: string): boolean {
  if (sentence.length < MIN_MATCH_CHARS || corpus.length < MIN_MATCH_CHARS) return false;
  for (let start = 0; start + MIN_MATCH_CHARS <= sentence.length; start += 1) {
    if (corpus.includes(sentence.slice(start, start + MIN_MATCH_CHARS))) return true;
  }
  return false;
}

/** 取一条引用标记的待验句：上一个 cite 标记之后、最近一个句读边界之后的答案文本 */
function sentenceBefore(answer: string, from: number, to: number): string {
  const span = answer.slice(from, to);
  let boundary = -1;
  for (let i = span.length - 1; i >= 0; i -= 1) {
    if (SENTENCE_BOUNDARY.test(span[i])) {
      boundary = i;
      break;
    }
  }
  return span.slice(boundary + 1);
}

/**
 * 校验答案里的 [[cite:src_N]]。绝不改动 answer——返回值全是标记。
 *
 * 三类标记：
 * - zeroCitation：一个引用都没打（该查的没查、或查了不署名）；
 * - invalidIds：引用了证据表里没有的别名（模型编号）；
 * - mismatchedAliases：别名合法但所在句子在该证据语料里找不到逐字重合。
 *   待验句归一化后不足 MIN_MATCH_CHARS 时不判 mismatch——太短的句子本就无法验真，
 *   把「验不了」记成「对不上」只会污染统计。
 */
export function checkAnswerCitations(answer: string, evidence: AgentEvidence[]): ExitCheckResult {
  const corpusByAlias = new Map<string, string>();
  for (const entry of evidence) {
    if (!corpusByAlias.has(entry.alias)) corpusByAlias.set(entry.alias, normalize(corpusOf(entry)));
  }

  const citedAliases: string[] = [];
  const invalidIds: string[] = [];
  const mismatchedAliases: string[] = [];
  const seen = new Set<string>();
  const mismatched = new Set<string>();

  let cursor = 0;
  let match: RegExpExecArray | null;
  CITE_PATTERN.lastIndex = 0;
  while ((match = CITE_PATTERN.exec(answer)) !== null) {
    const alias = match[1];
    if (!seen.has(alias)) {
      seen.add(alias);
      citedAliases.push(alias);
    }
    const corpus = corpusByAlias.get(alias);
    if (corpus === undefined) {
      if (!invalidIds.includes(alias)) invalidIds.push(alias);
    } else {
      const sentence = normalize(sentenceBefore(answer, cursor, match.index));
      if (sentence.length >= MIN_MATCH_CHARS && !hasVerbatimOverlap(sentence, corpus) && !mismatched.has(alias)) {
        mismatched.add(alias);
        mismatchedAliases.push(alias);
      }
    }
    cursor = CITE_PATTERN.lastIndex;
  }

  return {
    citedAliases,
    zeroCitation: citedAliases.length === 0,
    invalidIds,
    mismatchedAliases,
  };
}
