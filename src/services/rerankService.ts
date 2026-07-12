/**
 * rerankService.ts — 精排服务（BEV-328）
 * 使用 bge-reranker-v2-m3 对检索候选段落按相关度重排。
 * 代理同 embeddingService（/v1/rerank），容错降级回纯 cosine 路径。
 */

import { appFetch } from './httpClient';
import { getSiliconflowKey } from './embeddingService';
import { getDb } from './db';
import { isTauri } from './env';

export const RERANK_MODEL = 'BAAI/bge-reranker-v2-m3';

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
    console.warn('[rerank] 读取阈值配置失败，使用默认值:', e);
    cachedThresholds = { tHigh: 0.25, tLow: 0.15 };
  }

  return cachedThresholds;
}

/**
 * 读取 web rerank 阈值配置（从 settings 表）。
 * 暂沿用 book 阈值 (0.25/0.15)；后续标定后可独立调整。
 * TODO: BEV-329 D5 - 联网阈值标定
 */
export async function getWebRerankThresholds(): Promise<RerankThresholds> {
  if (cachedWebThresholds !== null) return cachedWebThresholds;

  try {
    const db = await getDb();
    const rows = await db.select<Array<{ value: string | null }>>(
      "SELECT value FROM settings WHERE key = 'web_rerank_thresholds'",
      [],
    );
    const value = rows.length > 0 ? rows[0].value : null;
    cachedWebThresholds = parseRerankThresholds(value);
  } catch (e) {
    console.warn('[rerank] 读取 web 阈值配置失败，使用默认值:', e);
    // 暂沿用 book 默认值
    cachedWebThresholds = { tHigh: 0.25, tLow: 0.15 };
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
    console.warn('[rerank] 无 siliconflow key，跳过精排');
    return [];
  }

  if (!isTauri()) {
    console.warn('[rerank] 非 Tauri 环境，跳过精排');
    return [];
  }

  const url = `${import.meta.env.VITE_EMBEDDING_PROXY_URL}/v1/rerank`;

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
      console.warn('[rerank] 网络错误，降级回纯 cosine:', e);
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
      console.warn(`[rerank] HTTP ${res.status}，降级回纯 cosine: ${body.slice(0, 120)}`);
      return [];
    }

    try {
      const data = await res.json();
      const results: Array<{ index: number; relevance_score: number }> = data.results ?? [];

      // 部分返回（缺失下标）→ 按失败处理，返回 [] 走降级路径（补 0 会被误当真实低分）
      if (results.length !== documents.length) {
        console.warn(`[rerank] 部分返回：期望 ${documents.length} 个，得到 ${results.length} 个，降级回纯 cosine`);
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
      console.warn('[rerank] 响应解析失败，降级回纯 cosine:', e);
      return [];
    }
  }
}
