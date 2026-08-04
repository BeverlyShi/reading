/**
 * embeddingService.ts
 * 调用自建代理转发至硅基流动 BAAI/bge-m3 生成文本向量（BEV-52）。
 *
 * 代理 URL 通过 VITE_EMBEDDING_PROXY_URL 构建时注入；鉴权 token 存于 macOS Keychain
 * （key 名 siliconflow-proxy），通过 invoke('get_api_key') 取回。
 * 仅负责"调 API + 重试"，落库与并发编排在调用方（runPhase1）。
 */

import { invoke } from '@tauri-apps/api/core';
import { appFetch } from './httpClient';
import { getDb } from './db';
import { getKeychainKey, saveKeychainKey } from './apiKeyStore';
import type { ParagraphChunk } from '../types/mindmap';
import { EMBEDDING_API_MODEL } from './retrieval/constants';

export { EMBEDDING_API_MODEL };

/**
 * .env 是 gitignore 的，git worktree（如 .claude/worktrees/_preview）里天然没有，
 * 此时 URL 会拼成 "undefined/v1/embeddings" 被 fetch scope 拦下，报错完全看不出根因。
 * 这里显式导出守卫，把「环境变量没配」直接说出来。
 */
export const EMBEDDING_PROXY_URL: string | undefined = import.meta.env.VITE_EMBEDDING_PROXY_URL;

export function requireEmbeddingProxyUrl(): string {
  if (!EMBEDDING_PROXY_URL) {
    throw new Error(
      'VITE_EMBEDDING_PROXY_URL 未配置：检查运行目录下的 .env（worktree 需从主仓库复制一份并重启 dev server）',
    );
  }
  return EMBEDDING_PROXY_URL;
}

/**
 * 落库/状态比对用的模型版本标记（BEV-377 第三步）：chunk 向量化文本已拼入
 * context_text，语义与纯 bge-m3 向量不同，需可区分——`@ctxN` 后缀非真实 API
 * 模型名，只用于 chunk_embeddings.model 落库与 indexingService 的存量重建判据。
 * 换分块/换上下文注释策略时递增后缀，驱动全存量书重分块+重嵌入。
 *
 * 章节定位缺失需求：曾一度升到 @ctx2 以驱动存量书全量重建（EPUB 章节名此前一直为空，
 * 旧注释里的章节定位是模型臆测的脏数据）。后按产品决策**回退到 @ctx1**——存量书不重跑，
 * 只有新导入的书走新链路（补章名 + 钉死开头格式的注释）。
 *
 * 代价是明确的：存量书的 context_text 仍带着臆测出来的章节定位（实测有把引言误标成
 * "第一章"的情况），继续参与检索。哪天决定清账，把这里升到 @ctx2 即可触发全量重建，
 * 无需另写脚本。单本重跑可用 devtools 的 __rechunkBook(bookId)。
 */
export const EMBEDDING_MODEL = 'BAAI/bge-m3@ctx1';
export const EMBEDDING_DIM = 1024;

/**
 * 单次 embedding 请求的累计字数上限。
 * paragraph_chunk 上限 1500 字，按 ~6000 字封顶 ≈ 单批最多约 4 个满 chunk，
 * 远低于 bge-m3 单条 8192 token，避免一次塞太多触发接口 400/413 整批失败。
 */
export const EMBED_MAX_BATCH_CHARS = 6000;
/** 单批条数兜底上限（小 chunk 极多时防止一批塞过多条） */
export const EMBED_MAX_BATCH_COUNT = 32;

/** 429 / 5xx / 网络错的最大重试次数 */
const MAX_RETRIES = 3;

/**
 * 通用「按字数预算」分批：累计字数超 maxChars 或条数达 maxCount 即封一批。
 * 单条超大也能独立成批（不会被丢弃）。
 *
 * @param items   待分批元素
 * @param charOf  取单个元素的字数
 * @param maxChars 单批累计字数上限
 * @param maxCount 单批条数上限（兜底）
 */
export function batchByCharBudget<T>(
  items: T[],
  charOf: (item: T) => number,
  maxChars: number,
  maxCount: number,
): T[][] {
  const batches: T[][] = [];
  let cur: T[] = [];
  let curChars = 0;

  for (const item of items) {
    const len = charOf(item);
    // 当前批非空，且加入会超字数预算或超条数 → 先封当前批
    if (cur.length > 0 && (curChars + len > maxChars || cur.length >= maxCount)) {
      batches.push(cur);
      cur = [];
      curChars = 0;
    }
    cur.push(item);
    curChars += len;
  }
  if (cur.length > 0) batches.push(cur);

  return batches;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function backoffMs(attempt: number): number {
  return 500 * 2 ** attempt; // 500 / 1000 / 2000
}

/**
 * 读取代理鉴权 token。
 * 优先级：VITE_PROXY_TOKEN 环境变量（仅 dev 构建有效）> macOS Keychain（生产签名包）。
 * 非 Tauri 环境或两者均为空时返回空串，调用方据此跳过向量化。
 */
const SETTINGS_KEY_SILICONFLOW = 'siliconflow_proxy_token';

export async function getSiliconflowKey(): Promise<string> {
  // dev fallback：未签名开发包无 Keychain entitlement，从 Vite env var 读取
  if (import.meta.env.VITE_PROXY_TOKEN) return import.meta.env.VITE_PROXY_TOKEN;
  // BEV-298 P0：Key 只存 Keychain（apiKeyStore 统一存取 + 历史明文行懒迁移），禁止入库
  return getKeychainKey('siliconflow-proxy', SETTINGS_KEY_SILICONFLOW);
}

export async function saveSiliconflowKey(key: string): Promise<void> {
  await saveKeychainKey('siliconflow-proxy', key, SETTINGS_KEY_SILICONFLOW);
}

/**
 * 批量向量化：一次请求处理多个文本，返回与输入顺序对齐的向量数组。
 * 429 / 5xx / 网络错指数退避重试；4xx 等不可重试错误直接抛出。
 *
 * @param texts  待向量化文本（与返回值按下标对齐）
 * @param apiKey siliconflow key
 * @returns      number[][]，每项为对应文本的向量
 */
export async function embedBatch(texts: string[], apiKey: string): Promise<number[][]> {
  if (texts.length === 0) return [];

  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await appFetch(`${requireEmbeddingProxyUrl()}/v1/embeddings`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: EMBEDDING_API_MODEL,
          input: texts,
          encoding_format: 'float',
        }),
      });
    } catch (e) {
      // 网络错误 → 可重试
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

    const data = await res.json();
    const items = data?.data;
    if (!Array.isArray(items) || items.length !== texts.length) {
      throw new Error(
        `[embedding] 返回向量数量不匹配：期望 ${texts.length}，实际 ${items?.length ?? 0}`,
      );
    }

    // 按 index 排序，防御 API 乱序返回
    return items
      .slice()
      .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
      .map((it) => it.embedding as number[]);
  }
}

/**
 * 单条文本向量化（语义检索 query 用）。复用 embedBatch，取首个向量。
 */
export async function embedQuery(text: string, apiKey: string): Promise<number[]> {
  const [vec] = await embedBatch([text], apiKey);
  return vec;
}

// ── 向量化编排（BEV-45：从 useBookImportPipeline 抽出，便于单测）──────────────

/** 跨章节向量化的并发上限（避免 429） */
export const EMBED_CONCURRENCY = 3;

/** write_chunk_embeddings_batch 的单条入参（camelCase，与 Rust serde 对齐） */
export interface ChunkEmbeddingPayload {
  chunkId: string;
  bookId: string;
  embedding: number[];
  dim: number;
  model: string;
  createdAt: number;
}

/** 向量化成功/失败的 chunk 计数 */
export interface EmbedCounters {
  ok: number;
  fail: number;
}

/** createLimiter 返回的调度函数类型 */
export type Limiter = <T>(task: () => Promise<T>) => Promise<T>;

/** 简易并发限流器：同时在跑的任务不超过 max，其余排队（FIFO） */
export function createLimiter(max: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  const next = () => {
    active--;
    queue.shift()?.();
  };
  return function run<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const exec = () => {
        active++;
        task().then(resolve, reject).finally(next);
      };
      if (active < max) exec();
      else queue.push(exec);
    });
  };
}

/**
 * 向量化一章的 paragraph_chunks 并落库。
 * 按字数预算分批请求；向量攒齐后一次性 write_chunk_embeddings_batch。
 * 单批失败只丢该批，不抛出，返回成功/失败计数。
 */
export async function embedChapterChunks(
  chunks: ParagraphChunk[],
  apiKey: string,
): Promise<EmbedCounters> {
  const payloads: ChunkEmbeddingPayload[] = [];
  let fail = 0;

  // BEV-377 第三步：向量化文本 = context_text（若已注释）+ 原 text，检索索引统一口径
  const embedTextOf = (c: ParagraphChunk) => (c.contextText ? `${c.contextText}\n${c.text}` : c.text);

  // 按字数预算分批，避免一次塞太多触发接口 400/413 导致整批失败
  const batches = batchByCharBudget(
    chunks,
    (c) => embedTextOf(c).length,
    EMBED_MAX_BATCH_CHARS,
    EMBED_MAX_BATCH_COUNT,
  );

  for (const slice of batches) {
    try {
      const vectors = await embedBatch(slice.map(embedTextOf), apiKey);
      const now = Date.now();
      slice.forEach((c, idx) => {
        payloads.push({
          chunkId: c.id,
          bookId: c.bookId,
          embedding: vectors[idx],
          dim: EMBEDDING_DIM,
          model: EMBEDDING_MODEL,
          createdAt: now,
        });
      });
    } catch (e) {
      fail += slice.length;
      console.warn(`[embedding] 批次失败（${slice.length} chunk）:`, e);
    }
  }

  if (payloads.length > 0) {
    try {
      await invoke('write_chunk_embeddings_batch', { embeddings: payloads });
    } catch (e) {
      console.warn('[embedding] 落库失败:', e);
      return { ok: 0, fail: fail + payloads.length };
    }
  }
  return { ok: payloads.length, fail };
}

/** 向量化挂载器：按章并发提交向量化任务，最后统一收尾汇总。 */
export interface EmbeddingMounter {
  /** 每章 chunk 落库后调用：并发受限地向量化该章（不阻塞调用方）。无 key 或空章节直接跳过。 */
  mountChapter(chunks: ParagraphChunk[]): void;
  /** 等待所有已挂载任务收尾，返回累计计数（拷贝） */
  finish(): Promise<EmbedCounters>;
}

/**
 * 全局向量化并发预算：所有挂载器默认共享同一条 FIFO 队列。
 *
 * 原先每次 createEmbeddingMounter 都新建一个 limiter，于是 N 个并发调用方
 * （批量导入时多本书各自 runPhase1、主题工作台里多本书各自 runBackfill）
 * 各开 EMBED_CONCURRENCY 条通道，实际打向 embedding 代理的并发是
 * N × EMBED_CONCURRENCY——10 本书就是 30 个并发批请求，稳定触发 429。
 * 改为模块级单例后，无论多少调用方，全局始终只有 EMBED_CONCURRENCY 条在飞。
 */
const globalEmbedLimiter: Limiter = createLimiter(EMBED_CONCURRENCY);

/**
 * 创建向量化挂载器，封装并发池 + promise 收集 + 计数。
 * 调用方（runPhase1）只需在每章落库后 mountChapter，最后 finish 汇总。
 *
 * @param apiKey siliconflow key；空串表示未配置，所有 mountChapter 静默跳过
 * @param limit  并发调度器，默认走全局预算 globalEmbedLimiter；仅在需要独立预算的
 *               场景（如单测）才传入自建 limiter
 */
export function createEmbeddingMounter(
  apiKey: string,
  limit: Limiter = globalEmbedLimiter,
): EmbeddingMounter {
  const promises: Promise<void>[] = [];
  const counters: EmbedCounters = { ok: 0, fail: 0 };

  return {
    mountChapter(chunks) {
      if (!apiKey || chunks.length === 0) return;
      promises.push(
        limit(() => embedChapterChunks(chunks, apiKey))
          .then((r) => {
            counters.ok += r.ok;
            counters.fail += r.fail;
          })
          .catch((e) => {
            counters.fail += chunks.length;
            console.warn('[embedding] 章节向量化异常:', e);
          }),
      );
    },
    async finish() {
      await Promise.allSettled(promises);
      return { ok: counters.ok, fail: counters.fail };
    },
  };
}

// ── 缺失 embedding 补偿（BEV-44）─────────────────────────────────────────────

/**
 * 查出某本书所有「已分块但缺向量」的 paragraph_chunks。
 * markPhase1Done 早于向量化收尾，若 App 中途关闭会留下缺口，这里据此补跑。
 */
export async function findChunksMissingEmbedding(bookId: string): Promise<ParagraphChunk[]> {
  const db = await getDb();
  const rows = await db.select<Record<string, unknown>[]>(
    `SELECT pc.id, pc.book_id, pc.chapter_chunk_id, pc.text, pc.char_count, pc.cfi_start, pc.cfi_end, pc.seq, pc.context_text
       FROM paragraph_chunks pc
       LEFT JOIN chunk_embeddings ce ON ce.chunk_id = pc.id
      WHERE pc.book_id = $1 AND (ce.chunk_id IS NULL OR ce.model != $2)
      ORDER BY pc.chapter_chunk_id, pc.seq`,
    [bookId, EMBEDDING_MODEL],
  );
  return rows.map((r) => ({
    id: r.id as string,
    bookId: r.book_id as string,
    chapterChunkId: r.chapter_chunk_id as string,
    text: r.text as string,
    charCount: (r.char_count as number) ?? 0,
    cfiStart: (r.cfi_start as string | null) ?? null,
    cfiEnd: (r.cfi_end as string | null) ?? null,
    seq: (r.seq as number) ?? 0,
    contextText: (r.context_text as string | null) ?? null,
    structGroupId: (r.struct_group_id as string | null) ?? null,
  }));
}

/**
 * 后台补跑某本书缺失的 embedding。
 * 复用 createEmbeddingMounter，按 chapter_chunk_id 分组以利用并发。
 * 落库走 write_chunk_embeddings_batch 的 upsert，天然幂等（重复触发不重复写）。
 *
 * @param bookId 书籍 ID
 * @param apiKey siliconflow key；空串表示未配置，直接返回 null（跳过）
 * @returns null（无 key 跳过）或累计计数；无缺失时返回 { ok: 0, fail: 0 }
 */
export async function backfillBookEmbeddings(
  bookId: string,
  apiKey: string,
): Promise<EmbedCounters | null> {
  if (!apiKey) return null;

  const missing = await findChunksMissingEmbedding(bookId);
  if (missing.length === 0) return { ok: 0, fail: 0 };

  // 按 chapter_chunk_id 分组（已按该列排序，连续切分即可），逐组并发挂载
  const mounter = createEmbeddingMounter(apiKey);
  let group: ParagraphChunk[] = [];
  let groupKey: string | null = null;
  for (const c of missing) {
    if (groupKey !== null && c.chapterChunkId !== groupKey) {
      mounter.mountChapter(group);
      group = [];
    }
    group.push(c);
    groupKey = c.chapterChunkId;
  }
  if (group.length > 0) mounter.mountChapter(group);

  return mounter.finish();
}
