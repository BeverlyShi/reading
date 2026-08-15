/**
 * canvas/materialMerge.ts — 融合重写（两份同话题材料 → 一份消化过的材料）。
 *
 * 两层：
 *   - mergeCards：两张卡的渲染文本 → 一次 LLM 调用重写成一张整合卡（纯模型调用）。
 *   - mergeClusterInto：same_as 落地——用重写结果覆盖 target 簇，用户痕迹节点原样保留，
 *     重写失败退回拼接合并（绝不让落地失败）。
 */

import { callModel, normalizeCard, isEmptyCard, type ExtractedCard } from '../cardExtractService';
import { MERGE_SYSTEM_PROMPT, buildMergeUserPrompt } from '../prompts/cardExtract';
import { parseJsonLoose } from '../jsonParse';
import { isTauri } from '../env';
import { judgeDuplicate, type JudgeResult } from '../canvasDedupService';
import { renderClusterCardText, planLocalDedup } from '../canvasClusterDedupService';
import {
  mergeNodes, updateNodeCluster, deleteCluster, loadClusterNodes,
  insertNode, deleteNode, updateNodeOrderIndexes, updateClusterCardAuto, recordMergedSourceMessage,
} from '../canvasService';
import type { CanvasCluster, CanvasNode } from './types';

/**
 * BEV-295 same_as 整合重写：两张同话题卡的文本 → 一张整合卡（单次调用）。
 * 入参是调用方渲染好的卡片纯文本（主题/结论/积木），解析复用单卡契约。
 * 空卡（isEmptyCard）由调用方兜底退回拼接合并。
 */
export async function mergeCards(existingCardText: string, incomingCardText: string): Promise<ExtractedCard> {
  const content = await callModel(MERGE_SYSTEM_PROMPT, buildMergeUserPrompt(existingCardText, incomingCardText), {
    task: 'materialMerge',
  });
  return normalizeCard(parseJsonLoose(content));
}

// ── 落地（DB 操作，仅 Tauri）──────────────────────────────────────────────────
export interface ClusterDedupDeps {
  /** 可注入判定（测试打桩）；缺省走真实模型 judgeDuplicate。仅拼接兜底路径使用。 */
  judge?: (primary: CanvasNode, candidate: CanvasNode) => Promise<JudgeResult>;
  /** 可注入整合重写（测试打桩）；缺省走真实模型 mergeCards */
  rewrite?: (existingText: string, incomingText: string) => Promise<ExtractedCard>;
}

/** 用户痕迹节点（origin/nodeSource）与内容节点不进重写范围，整合后原样保留。 */
const isProtectedNode = (n: CanvasNode): boolean =>
  n.nodeType === 'content'
  || n.nodeSource === 'user'
  || n.detail?.origin === 'user'
  || n.detail?.origin === 'user-edited';

/**
 * same_as 落地（BEV-295 整合重写）：把候选簇并入 target。
 *
 * 主路径「整合重写」：两卡完整内容一次 LLM 调用重写成一张消化过的卡 →
 *   1) 卡面字段落 target（title/headline 在 target.userEdited 时保留原值，不覆盖用户改动）；
 *   2) target 的 AI 板块删除、重写板块插入；用户痕迹板块 / 内容节点原样保留、顺延排在末尾；
 *   3) 候选来源消息转记 target（保总结边界），删候选簇。
 *
 * 兜底路径「拼接合并」（重写失败 / 空卡）：候选节点改挂 + planLocalDedup 两两判重软合并，
 * 行为与 BEV-261 旧版一致。两条路径最后都删候选、转记来源。
 */
export async function mergeClusterInto(
  target: CanvasCluster,
  candidate: CanvasCluster,
  deps: ClusterDedupDeps = {},
): Promise<void> {
  if (!isTauri()) return;
  const targetNodes = await loadClusterNodes(target.id);
  const candidateNodes = await loadClusterNodes(candidate.id);

  const preserved = targetNodes.filter(isProtectedNode);
  const rewritable = targetNodes.filter(n => !isProtectedNode(n));

  const rewrite = deps.rewrite ?? mergeCards;
  try {
    const card = await rewrite(
      renderClusterCardText(target, rewritable),
      renderClusterCardText(candidate, candidateNodes),
    );
    if (isEmptyCard(card)) throw new Error('整合结果为空卡');

    // BEV-297：整合结果升级为统一卡片模型——archetype 置哨兵 'card'、headline 清空
    //（结论已入 node.label；target 被用户编辑过时 title/headline 保留原值不覆盖）。
    await updateClusterCardAuto(target.id, {
      title: target.userEdited ? undefined : (card.title || undefined),
      headline: target.userEdited ? undefined : '',
      archetype: 'card',
      loopNote: null,
    });
    for (const n of rewritable) await deleteNode(n.id);
    // 一卡一行：整合卡 = 单节点（结论 + 摘要 + 积木）；用户痕迹板块顺延其后原样保留
    await insertNode({
      id: crypto.randomUUID(),
      bookId: target.bookId,
      projectId: target.projectId,
      clusterId: target.id,
      label: card.conclusion,
      detail: { role: card.sections.length ? 'concept' : 'point', summary: card.summary, sections: card.sections, origin: 'ai' },
      orderIndex: 0,
      nodeSource: 'ai',
      derivedFromNodeId: null,
      positionX: 0,
      positionY: 0,
      positionLocked: false,
      createdAt: Date.now(),
    });
    if (preserved.length > 0) {
      await updateNodeOrderIndexes(preserved.map((n, i) => ({ id: n.id, orderIndex: i + 1 })));
    }
    console.log(`%c[cluster-merge]%c 整合重写 → 「${card.title}」 · ${card.sections.length} 积木 · 保留用户板块 ${preserved.length}`,
      'color:#0a7;font-weight:bold', 'color:inherit');
  } catch (e) {
    // 兜底：拼接合并（旧 BEV-261 行为）——绝不让 same_as 落地失败
    console.warn('[cluster-merge] 整合重写失败，退回拼接合并:', e);
    const judge = deps.judge ?? judgeDuplicate;
    for (const n of candidateNodes) {
      await updateNodeCluster(n.id, target.id, n.positionX, n.positionY, false);
    }
    const movedIds = new Set(candidateNodes.map(n => n.id));
    const merged = await loadClusterNodes(target.id);
    const moved = merged.filter(n => movedIds.has(n.id));
    const existing = merged.filter(n => !movedIds.has(n.id));
    const plans = await planLocalDedup(moved, existing, judge);
    for (const p of plans) await mergeNodes(p.primaryId, [p.secondaryId]);
  }

  if (candidate.sourceMessageId) {
    await recordMergedSourceMessage(target.id, candidate.sourceMessageId).catch(e =>
      console.warn('[cluster-merge] 来源转记失败（总结边界可能回退）:', e));
  }
  await deleteCluster(candidate.id);
}
