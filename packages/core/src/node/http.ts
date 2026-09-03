/**
 * node/http.ts — 无头侧的 embedding / rerank 调用（直连硅基流动）。
 *
 * 刻意**不复用前端 embeddingService / rerankService**：那两个走 Tauri 的 appFetch
 * 与前端 apiKeyStore，Node 里都不存在。模型名、请求体、重试口径与它们逐条对齐，
 * 唯一的差别是 Key 来源——这边直接读系统钥匙串。
 *
 * 本文件不 import 任何前端模块。
 */

import { EMBEDDING_API_MODEL, RERANK_MODEL, SILICONFLOW_BASE_URL } from '../retrieval/constants.js';
import { getApiKey } from '../keychain/index.js';
import type { SqlExecutor } from '../db/types.js';

/** 钥匙串里的 provider 名，与前端 embeddingService.getSiliconflowKey 一致 */
const KEY_PROVIDER = 'siliconflow';
/** 改名前的 provider 名（BYOK 收口把「代理 token」正名为硅基流动 API Key），只读兜底 */
const LEGACY_KEY_PROVIDER = 'siliconflow-proxy';
/** settings 表里的历史明文行（BEV-298 之前的存法），无头侧只读不迁移 */
const SETTINGS_KEY_SILICONFLOW = 'siliconflow_proxy_token';

/** 429 / 5xx / 网络错的最大重试次数（同 embeddingService） */
const MAX_RETRIES = 3;

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function backoffMs(attempt: number): number {
  return 500 * 2 ** attempt; // 500 / 1000 / 2000
}

/**
 * 硅基流动 API Key。顺序：系统钥匙串新名 → 旧名（改名前的条目）→ settings 表的历史明文行。
 *
 * **只读不回写**：app 内的 apiKeyStore 读到旧名/历史明文行会做一次性懒迁移（回写钥匙串 + 删行），
 * 无头侧不掺和——它可能与 app 同时开着，迁移这种带删除的动作只该有一个负责人。
 */
export async function resolveApiKey(db?: SqlExecutor): Promise<string> {
  try {
    const fromKeychain = getApiKey(KEY_PROVIDER) || getApiKey(LEGACY_KEY_PROVIDER);
    if (fromKeychain) return fromKeychain;
  } catch (e) {
    console.warn(`[core/http] 钥匙串读取失败（${KEY_PROVIDER}），退到 settings 历史行:`, e);
  }

  if (!db) return '';
  try {
    const rows = await db.select<Array<{ value: string | null }>>(
      'SELECT value FROM settings WHERE key = ?',
      [SETTINGS_KEY_SILICONFLOW],
    );
    return rows[0]?.value ?? '';
  } catch {
    return '';
  }
}

export interface NodeHttp {
  /** query 文本 → embedding（1024 维）。无 Key / 网络失败一律 throw，由检索核心降级捕获。 */
  embedQuery(text: string): Promise<number[]>;
  /** 精排：返回与 documents 等长的分数数组；任何失败返回 []（降级回纯 cosine，同前端）。 */
  rerank(query: string, documents: string[]): Promise<number[]>;
}

/** 建一套无头侧的 embedding / rerank 调用。Key 在首次调用时解析（启动不该因缺 Key 而崩）。 */
export function createNodeHttp(db?: SqlExecutor): NodeHttp {
  return {
    async embedQuery(text: string): Promise<number[]> {
      const apiKey = await resolveApiKey(db);
      if (!apiKey) throw new Error('未配置 硅基流动 API Key，请在设置中填写。');

      for (let attempt = 0; ; attempt++) {
        let res: Response;
        try {
          res = await fetch(`${SILICONFLOW_BASE_URL}/v1/embeddings`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              model: EMBEDDING_API_MODEL,
              input: [text],
              encoding_format: 'float',
            }),
          });
        } catch (e) {
          if (attempt < MAX_RETRIES) {
            await sleep(backoffMs(attempt));
            continue;
          }
          throw e;
        }

        if (!res.ok) {
          const retryable = res.status === 429 || res.status >= 500;
          if (retryable && attempt < MAX_RETRIES) {
            await sleep(backoffMs(attempt));
            continue;
          }
          const body = await res.text().catch(() => '');
          throw new Error(`siliconflow ${res.status}: ${body.slice(0, 120)}`);
        }

        const data = (await res.json()) as { data?: Array<{ index?: number; embedding: number[] }> };
        const items = data?.data;
        if (!Array.isArray(items) || items.length !== 1) {
          throw new Error(`[embedding] 返回向量数量不匹配：期望 1，实际 ${items?.length ?? 0}`);
        }
        // 按 index 排序，防御 API 乱序返回（同 embedBatch）
        return items
          .slice()
          .sort((a: { index?: number }, b: { index?: number }) => (a.index ?? 0) - (b.index ?? 0))
          .map((it: { embedding: number[] }) => it.embedding)[0];
      }
    },

    async rerank(query: string, documents: string[]): Promise<number[]> {
      if (documents.length === 0) return [];
      let apiKey: string;
      try {
        apiKey = await resolveApiKey(db);
      } catch (e) {
        console.warn('[core/http] 精排取 Key 失败，降级回纯 cosine:', e);
        return [];
      }
      if (!apiKey) {
        console.warn('[core/http] 无 siliconflow key，跳过精排');
        return [];
      }

      for (let attempt = 0; ; attempt++) {
        let res: Response;
        try {
          res = await fetch(`${SILICONFLOW_BASE_URL}/v1/rerank`, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ model: RERANK_MODEL, query, documents }),
          });
        } catch (e) {
          if (attempt < MAX_RETRIES) {
            await sleep(backoffMs(attempt));
            continue;
          }
          console.warn('[core/http] rerank 网络错误，降级回纯 cosine:', e);
          return [];
        }

        if (!res.ok) {
          const retryable = res.status === 429 || res.status >= 500;
          if (retryable && attempt < MAX_RETRIES) {
            await sleep(backoffMs(attempt));
            continue;
          }
          const body = await res.text().catch(() => '');
          console.warn(`[core/http] rerank HTTP ${res.status}，降级回纯 cosine: ${body.slice(0, 120)}`);
          return [];
        }

        try {
          const data = (await res.json()) as { results?: Array<{ index: number; relevance_score: number }> };
          const results = data.results ?? [];
          // 部分返回（缺失下标）→ 按失败处理，返回 [] 走降级路径（补 0 会被误当真实低分）
          if (results.length !== documents.length) {
            console.warn(
              `[core/http] rerank 部分返回：期望 ${documents.length} 个，得到 ${results.length} 个，降级回纯 cosine`,
            );
            return [];
          }
          const scores = new Array<number>(documents.length);
          for (const { index, relevance_score } of results) {
            if (index >= 0 && index < documents.length) scores[index] = relevance_score;
          }
          return scores;
        } catch (e) {
          console.warn('[core/http] rerank 响应解析失败，降级回纯 cosine:', e);
          return [];
        }
      }
    },
  };
}
