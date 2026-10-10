/**
 * rerankService.ts — 精排服务（BEV-328）
 * 使用 bge-reranker-v2-m3 对检索候选段落按相关度重排。
 * 地址与 Key 同 embeddingService（/v1/rerank），容错降级回纯 cosine 路径。
 */

import { appFetch } from './httpClient';
import { getSiliconflowKey, SILICONFLOW_BASE_URL } from './embeddingService';
import { getDb } from './db';
import { isTauri } from './env';
import { RERANK_MODEL } from './retrieval/constants';

export { RERANK_MODEL };

const MAX_RETRIES = 3;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffMs(attempt: number): number {
  return 500 * 2 ** attempt;
}

export interface RerankThresholds {
  tHigh: number;
  tLow: number;
}

/**
 * 解析 rerank 阈值配置。
 * @param raw settings 表中的 JSON 字符串（或 null/undefined）
 * @returns 解析后的阈值对象；格式错误/值越界时返回默认值
 */
export function parseRerankThresholds(raw: string | null | undefined): RerankThresholds {
  if (!raw) return { tHigh: 0.25, tLow: 0.15 };
  try {
    const obj = JSON.parse(raw);
    const tHigh = typeof obj.tHigh === 'number' ? obj.tHigh : null;
    const tLow = typeof obj.tLow === 'number' ? obj.tLow : null;
    // 检查值范围 [0, 1]
    if (tHigh !== null && tHigh >= 0 && tHigh <= 1 && tLow !== null && tLow >= 0 && tLow <= 1) {
      return { tHigh, tLow };
    }
  } catch {
    // 坏 JSON 或其他错误
  }
  return { tHigh: 0.25, tLow: 0.15 };
}

/** 模块级缓存（一次进程内只查一次数据库） */
let cachedThresholds: RerankThresholds | null = null;
let cachedWebThresholds: RerankThresholds | null = null;

/**
 * 读取 rerank 阈值配置（从 settings 表）。
 * 首次查询后缓存结果。
 */
export async function getRerankThresholds(): Promise<RerankThresholds> {
  if (cachedThresholds !== null) return cachedThresholds;

  try {
    const db = await getDb();
    const rows = await db.select<Array<{ value: string | null }>>(
      "SELECT value FROM settings WHERE key = 'rerank_thresholds'",
      [],
    );
    const value = rows.length > 0 ? rows[0].value : null;
    cachedThresholds = parseRerankThresholds(value);
  } catch (e) {
    console.warn('[rerank] Failed to read threshold config; using defaults:', e);
    cachedThresholds = { tHigh: 0.25, tLow: 0.15 };
  }

  return cachedThresholds;
}

/**
 * 读取 web rerank 阈值配置（从 settings 表，无配置用 web 侧标定默认值）。
 * 2026-07-12 标定（scripts/web-rerank-calibration.mjs，40 题两组）：web snippet 分数
 * 系统性偏【高】（搜索引擎已做过一层相关性筛选）——正例 top1 全体 ≥0.779、负例主体 <0.31。
 * 取 tHigh=0.60/tLow=0.45：正例 20/20 零误伤、负例召回 15-16/20；逃逸的「主题沾边但
 * 答非所问」型（虚构续作/私有信息搜出同主题真实页面）rerank 原理性抓不住，由 NLI 蕴含校验兜底。
 */
const WEB_DEFAULT_THRESHOLDS: RerankThresholds = { tHigh: 0.6, tLow: 0.45 };

export async function getWebRerankThresholds(): Promise<RerankThresholds> {
  if (cachedWebThresholds !== null) return cachedWebThresholds;

  try {
    const db = await getDb();
    const rows = await db.select<Array<{ value: string | null }>>(
      "SELECT value FROM settings WHERE key = 'web_rerank_thresholds'",
      [],
    );
    const value = rows.length > 0 ? rows[0].value : null;
    cachedWebThresholds = value ? parseRerankThresholds(value) : WEB_DEFAULT_THRESHOLDS;
  } catch (e) {
    console.warn('[rerank] Failed to read web threshold config; using web defaults:', e);
    cachedWebThresholds = WEB_DEFAULT_THRESHOLDS;
  }

  return cachedWebThresholds;
}

/**
 * 判定本轮是否弱命中（基于 rerank 分数）。
 * 空数组 → true（0 命中）；长度 <3 → 只看 top1 < tHigh；
 * 长度 ≥3 → 双条件 top1 < tHigh 且前 3 均值 < tLow。
 * @param scores 已排序的 rerank 分数数组（降序）
 * @param t 阈值配置
 */
export function judgeWeakHit(scores: number[], t: RerankThresholds): boolean {
  if (scores.length === 0) return true;
  if (scores.length < 3) {
    return scores[0] < t.tHigh;
  }
  // 长度 ≥3：双条件
  const top1 = scores[0];
  const top3Avg = (scores[0] + scores[1] + scores[2]) / 3;
  return top1 < t.tHigh && top3Avg < t.tLow;
}

/**
 * 检测查询文本的语言。
 * @param text 查询文本
 * @returns 'zh'（中文）/ 'en'（英文）/ 'other'
 */
export function detectQueryLang(text: string): 'zh' | 'en' | 'other' {
  if (!text) return 'other';

  // CJK 字符范围
  // i18n-exception: 按 CJK 字符估算 token 数（匹配内容）
  const cjkRegex = /[一-鿿㐀-䶿]/g;
  // ASCII 字母
  const asciiRegex = /[a-zA-Z]/g;

  const cjkMatches = text.match(cjkRegex) ?? [];
  const asciiMatches = text.match(asciiRegex) ?? [];

  const cjkRatio = cjkMatches.length / text.length;
  const asciiRatio = asciiMatches.length / text.length;

  if (cjkRatio > 0.2) return 'zh';
  if (asciiRatio > 0.5) return 'en';
  return 'other';
}

/**
 * 批量精排文档。
 * @param query 查询文本
 * @param documents 待排序文档文本列表
 * @returns 与 documents 下标对齐的 rerank 分数数组；部分返回或任何失败时返回空数组（防低分误触发过滤）
 */
export async function rerankDocuments(query: string, documents: string[]): Promise<number[]> {
  if (documents.length === 0) return [];

  const apiKey = await getSiliconflowKey();
  if (!apiKey) {
    console.warn('[rerank] No siliconflow key; skipping rerank');
    return [];
  }

  if (!isTauri()) {
    console.warn('[rerank] Not running in Tauri; skipping rerank');
    return [];
  }

  const url = `${SILICONFLOW_BASE_URL}/v1/rerank`;

  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await appFetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: RERANK_MODEL,
          query,
          documents,
        }),
      });
    } catch (e) {
      // 网络错误 → 可重试
      if (attempt < MAX_RETRIES) {
        await sleep(backoffMs(attempt));
        continue;
      }
      console.warn('[rerank] Network error; falling back to cosine only:', e);
      return [];
    }

    if (!res.ok) {
      const retryable = res.status === 429 || res.status >= 500;
      if (retryable && attempt < MAX_RETRIES) {
        await sleep(backoffMs(attempt));
        continue;
      }
      // 4xx 直接放弃（不可重试）
      const body = await res.text().catch(() => '');
      console.warn(`[rerank] HTTP ${res.status}; falling back to cosine only: ${body.slice(0, 120)}`);
      return [];
    }

    try {
      const data = await res.json();
      const results: Array<{ index: number; relevance_score: number }> = data.results ?? [];

      // 部分返回（缺失下标）→ 按失败处理，返回 [] 走降级路径（补 0 会被误当真实低分）
      if (results.length !== documents.length) {
        console.warn(`[rerank] Partial response: expected ${documents.length}, got ${results.length}; falling back to cosine only`);
        return [];
      }

      // 返回与 documents 下标对齐的分数数组
      const scores = new Array(documents.length);
      for (const { index, relevance_score } of results) {
        if (index >= 0 && index < documents.length) {
          scores[index] = relevance_score;
        }
      }
      return scores;
    } catch (e) {
      console.warn('[rerank] Failed to parse response; falling back to cosine only:', e);
      return [];
    }
  }
}
