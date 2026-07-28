/**
 * clusterEmbeddingService.ts — 簇向量化与召回（BEV-295 · 落位两阶段「召回 → 精判」的阶段一）
 *
 * 每个簇的向量表示 = 「(父簇标题 / )簇标题：节点标签…」，子簇拼上父簇标题弥补短标题语义不足。
 * 写入走 Rust `write_cluster_embeddings_batch`（upsert，覆盖旧向量）；召回走
 * `search_similar_clusters`（调用方圈定簇 id 池，Rust 只算 cosine）。
 *
 * 懒回填：召回结果带 missing（池内无向量的簇），当场补嵌再检索一次——存量旧簇
 * 无需一次性迁移，第一次被召回时自动补齐。
 *
 * 所有函数不可用即返回 null / 静默跳过（无 key / 非 Tauri / 网络失败），
 * 调用方据 null 退回全量精判——召回层永不让落位失败。
 */

import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './env';
import {
  embedBatch, embedQuery, getSiliconflowKey, EMBEDDING_API_MODEL, EMBEDDING_DIM,
} from './embeddingService';

/** 召回候选数（精判 prompt 只喂这么多簇） */
export const RECALL_TOP_K = 6;
/** 短路阈值：召回最高相似度低于此值 → 直接 independent，跳过 LLM 精判 */
export const RECALL_MIN_SIM = 0.35;

export interface ClusterEmbedSource {
  id: string;
  title: string | null;
  nodeLabels: string[];
  /** 父簇标题（子簇必填）：拼进向量文本，弥补子簇标题短、语义不完整 */
  parentTitle?: string | null;
}

export interface ClusterRecallHit {
  id: string;
  score: number;
}

interface RustClusterSearchResult {
  results: Array<{ clusterId: string; score: number }>;
  skipped: number;
  missing: string[];
}

/** 簇的向量文本：父标题（如有）+ 簇标题 + 节点标签。与 reprOf 同口径（标签截 6 条）。 */
export function clusterEmbedText(src: ClusterEmbedSource): string {
  const title = src.title?.trim() || '未命名';
  const prefix = src.parentTitle?.trim() ? `${src.parentTitle.trim()} / ` : '';
  const labels = src.nodeLabels.slice(0, 6).join('、');
  return labels ? `${prefix}${title}：${labels}` : `${prefix}${title}`;
}

async function writeEmbeddings(pairs: Array<{ id: string; vec: number[] }>): Promise<void> {
  if (pairs.length === 0) return;
  const now = Date.now();
  await invoke('write_cluster_embeddings_batch', {
    embeddings: pairs.map(p => ({
      clusterId: p.id,
      embedding: p.vec,
      dim: EMBEDDING_DIM,
      // BEV-377 第三步：簇向量文本（clusterEmbedText）不含 chunk 级上下文注释，
      // 落库模型标记用真实 API 模型名，不随 chunk_embeddings 的 EMBEDDING_MODEL 版本号走。
      model: EMBEDDING_API_MODEL,
      createdAt: now,
    })),
  });
}

/**
 * 向量化并存储一个簇（fire-and-forget 场景用）。失败静默——向量缺失由召回时懒回填兜底。
 */
export async function embedAndStoreCluster(src: ClusterEmbedSource): Promise<void> {
  if (!isTauri()) return;
  try {
    const key = await getSiliconflowKey();
    if (!key) return;
    const vec = await embedQuery(clusterEmbedText(src), key);
    await writeEmbeddings([{ id: src.id, vec }]);
  } catch (e) {
    console.warn('[cluster-embed] 向量化失败（召回时会懒回填）:', e);
  }
}

/**
 * 两阶段召回：对候选文本 embed 一次，在 pool（簇 id + 向量文本）内取 Top-K。
 * missing 的簇当场补嵌后重检一次。返回 null = 召回不可用（无 key / 非 Tauri / 失败），
 * 调用方退回全量精判。返回 [] = 池空。
 */
export async function recallSimilarClusters(
  candidateText: string,
  pool: ClusterEmbedSource[],
  topK: number = RECALL_TOP_K,
): Promise<ClusterRecallHit[] | null> {
  if (!isTauri()) return null;
  if (pool.length === 0) return [];
  try {
    const key = await getSiliconflowKey();
    if (!key) return null;
    const queryVec = await embedQuery(candidateText, key);
    const ids = pool.map(p => p.id);

    let res = await invoke<RustClusterSearchResult>('search_similar_clusters', {
      clusterIds: ids,
      queryEmbedding: queryVec,
      topK,
    });

    // 懒回填：池内没有向量的簇当场补嵌，再检索一次
    if (res.missing.length > 0) {
      const byId = new Map(pool.map(p => [p.id, p]));
      const toEmbed = res.missing.map(id => byId.get(id)).filter((p): p is ClusterEmbedSource => !!p);
      if (toEmbed.length > 0) {
        console.log(`[cluster-embed] 懒回填 ${toEmbed.length} 个存量簇向量`);
        const vecs = await embedBatch(toEmbed.map(clusterEmbedText), key);
        await writeEmbeddings(toEmbed.map((p, i) => ({ id: p.id, vec: vecs[i] })));
        res = await invoke<RustClusterSearchResult>('search_similar_clusters', {
          clusterIds: ids,
          queryEmbedding: queryVec,
          topK,
        });
      }
    }
    return res.results.map(r => ({ id: r.clusterId, score: r.score }));
  } catch (e) {
    console.warn('[cluster-embed] 召回失败，退回全量精判:', e);
    return null;
  }
}
