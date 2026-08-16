/**
 * canvas/claimEmbedding.ts — 观点级向量召回（大纲 2.0 · 阶段 3a）
 *
 * PRD 13.5：「系统可以通过向量召回准备少量可能相关的既有观点，减少 Agent 在完整大纲中遍历；
 * 召回单位是观点陈述」。旧链路（clusterEmbeddingService）的召回单位是**卡片簇**，向量文本是
 * 「父簇标题 / 簇标题：节点标签…」这样的拼接串；大纲 2.0 里标题本身就是一句完整判断，
 * 所以这里的向量文本**就是观点陈述本身**，不再拼任何上下文。本模块不依赖旧服务的任何导出
 * （它在阶段 5 整文件删除），只复用两条与向量表打交道的 Rust 命令。
 *
 * 存储沿用 `cluster_embeddings` 表（零迁移）：大纲 2.0 的「一个观点」落库就是一个簇，
 * 主键 cluster_id 与观点 id 逐字相同，另建一张表只是把同一个键的向量拆成两处。新旧写入方的
 * 边界：旧链路只在提炼落位时写它自己的簇 repr，新链路只在 ChangeSet 写入观点时写观点陈述，
 * 两者对同一个 id 是 upsert 覆盖（阶段 3a–4 并存期内后写的赢，两份文本描述的都是同一个判断，
 * 退化程度可接受）；阶段 5 删掉旧链路后本模块是唯一写入方，那张表随之改由观点陈述口径独占，
 * 「停写留表标 legacy」的处置改为**转交新写入方**，不再需要 DROP，也不需要新迁移。
 *
 * 三条纪律照旧链路：
 *   1. 不可用即静默缺席（无 key / 非 Tauri / 网络失败）——召回层永不让写入或提炼失败；
 *   2. 懒回填：召回结果里 missing 的观点当场补嵌再检一次，存量不做一次性迁移；
 *   3. 写入时机挂在 ChangeSet 落库之后，失败不阻断写入（补偿口径见 syncClaimEmbeddings）。
 */

import { invoke } from '@tauri-apps/api/core';
import {
  embedBatch, embedQuery, getSiliconflowKey, EMBEDDING_API_MODEL, EMBEDDING_DIM,
} from '../embeddingService';
import { isTauri } from '../env';

/** 候选观点条数（给模型的提示只列这么多）。 */
export const CLAIM_RECALL_TOP_K = 5;

/** 相似度低于此值不作为候选：够不上「可能是同一个判断」，列出来只是噪音。 */
export const CLAIM_RECALL_MIN_SIM = 0.35;

/** 召回池里的一个既有观点：id + 观点陈述（懒回填要用陈述重新算向量）。 */
export interface ClaimEmbedSource {
  id: string;
  text: string;
}

export interface ClaimRecallHit {
  id: string;
  text: string;
  score: number;
}

interface RustClusterSearchResult {
  results: Array<{ clusterId: string; score: number }>;
  skipped: number;
  missing: string[];
}

/**
 * 观点的向量文本 = 观点陈述本身。
 *
 * 这一行就是与旧链路的全部差异：大纲 2.0 的观点标题是完整判断句（PRD 5.2），拼父标题、
 * 拼节点标签只会把「这句话断言了什么」稀释成「这一堆内容大致关于什么」，而查重问的正是前者。
 */
export function claimEmbedText(text: string): string {
  return text.trim();
}

async function writeEmbeddings(pairs: Array<{ id: string; vec: number[] }>): Promise<void> {
  if (pairs.length === 0) return;
  const now = Date.now();
  await invoke('write_cluster_embeddings_batch', {
    embeddings: pairs.map(p => ({
      clusterId: p.id,
      embedding: p.vec,
      dim: EMBEDDING_DIM,
      // 观点陈述不含 chunk 级上下文注释，落库模型标记用真实 API 模型名（同旧链路口径）
      model: EMBEDDING_API_MODEL,
      createdAt: now,
    })),
  });
}

/**
 * 把一批观点的陈述向量化并落库（upsert 覆盖同 id 的旧向量）。
 *
 * **失败静默**：调用点是 ChangeSet 写入完成之后，那时大纲已经改好了——为一次 embedding 失败
 * 把已经成功的写入报成失败，或者更糟，把它回滚掉，都是拿主链路给辅助能力陪葬。缺失的向量由
 * 召回时的懒回填补上（recallSimilarClaims 的 missing 分支），所以这里丢一次并不会永久缺席。
 */
export async function syncClaimEmbeddings(claims: ClaimEmbedSource[]): Promise<void> {
  const wanted = claims.filter(claim => claimEmbedText(claim.text));
  if (!isTauri() || wanted.length === 0) return;
  try {
    const key = await getSiliconflowKey();
    if (!key) return;
    const vecs = await embedBatch(wanted.map(claim => claimEmbedText(claim.text)), key);
    await writeEmbeddings(wanted.map((claim, i) => ({ id: claim.id, vec: vecs[i] })));
  } catch (e) {
    console.warn('[claim-embed] 观点向量化失败（召回时会懒回填）:', e);
  }
}

/**
 * 在给定观点池内召回与 statement 最像的前 topK 个。
 *
 * 返回 null = 召回不可用（非 Tauri / 无 key / 失败），调用方据此**静默缺席**，不要编一个空结果
 * 当成「大纲里没有相似观点」——那是两件事，后者会诱导模型直接新建重复观点。
 * 返回 [] = 池空或全部低于阈值。
 */
export async function recallSimilarClaims(
  statement: string,
  pool: ClaimEmbedSource[],
  topK: number = CLAIM_RECALL_TOP_K,
): Promise<ClaimRecallHit[] | null> {
  const query = claimEmbedText(statement);
  if (!isTauri() || !query) return null;
  if (pool.length === 0) return [];
  try {
    const key = await getSiliconflowKey();
    if (!key) return null;
    const queryVec = await embedQuery(query, key);
    const ids = pool.map(item => item.id);
    const search = () => invoke<RustClusterSearchResult>('search_similar_clusters', {
      clusterIds: ids,
      queryEmbedding: queryVec,
      topK,
    });

    let res = await search();
    // 懒回填：池内没有向量的观点当场补嵌，再检索一次——存量观点第一次被召回时自动补齐
    if (res.missing.length > 0) {
      const byId = new Map(pool.map(item => [item.id, item]));
      const toEmbed = res.missing
        .map(id => byId.get(id))
        .filter((item): item is ClaimEmbedSource => !!item && !!claimEmbedText(item.text));
      if (toEmbed.length > 0) {
        console.log(`[claim-embed] 懒回填 ${toEmbed.length} 个存量观点向量`);
        const vecs = await embedBatch(toEmbed.map(item => claimEmbedText(item.text)), key);
        await writeEmbeddings(toEmbed.map((item, i) => ({ id: item.id, vec: vecs[i] })));
        res = await search();
      }
    }

    const byId = new Map(pool.map(item => [item.id, item]));
    return res.results
      .filter(hit => hit.score >= CLAIM_RECALL_MIN_SIM && byId.has(hit.clusterId))
      .map(hit => ({ id: hit.clusterId, text: byId.get(hit.clusterId)!.text, score: hit.score }));
  } catch (e) {
    console.warn('[claim-embed] 观点召回失败（本次不给候选提示）:', e);
    return null;
  }
}

/**
 * 候选提示那一段（给模型看）：前 N 个、带相似度与观点陈述。
 *
 * 空命中返回空串——**静默缺席**是契约的一部分：一句「没找到相似观点」会被模型当成系统已经替它
 * 查过重，从而跳过自己该做的陈述比对，而召回只是注意力辅助，从来不是判定。
 */
export function claimCandidateHint(hits: ClaimRecallHit[]): string {
  if (hits.length === 0) return '';
  const lines = hits.map(hit => `- [${hit.id}] ${hit.text}（相似度 ${hit.score.toFixed(2)}）`);
  return [
    '大纲里与本次内容语义最接近的既有观点（系统按向量召回，仅供优先核对，不是判定结论）：',
    ...lines,
    '逐条比对陈述：说的是同一个判断就补材料到它名下，只是话题相近就照常新建。',
  ].join('\n');
}
