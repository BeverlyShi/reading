/**
 * canvas/changeMarks.ts — Agent 变更标记的数据源（大纲 2.0 · 阶段 4）
 *
 * 「哪些卡是 Agent 这次动过的」只有一个事实源：ChangeSet 两表。查询口径 = **status='applied'
 * 的 ChangeSet + status='applied' 的操作**——撤销 / 保留原状会把 ChangeSet 翻成 rolled_back，
 * 标记随之自动消失，不需要另写一条清除路径。标记因此跨会话可恢复：重开画布再查一次即可。
 *
 * 「知悉」口径（选最简的那个）：**点开 / 点到那张卡就算看过**，该簇的标记随即清除并落
 * localStorage（按主题分键）。不进数据库是因为它纯属这台设备上的观看痕迹，值不上一次 schema
 * 迁移；丢了最坏的结果是标记多留一会儿，不会丢数据也不会误导。
 *
 * 扫描量有上限：只看最近 MARK_SCAN_LIMIT 份已应用的 ChangeSet。再往前的变更早已是历史，
 * 全量扫描只会让每次开画布多读几十份操作。
 */

import { loadChangeOps, loadChangeSetsByStatus } from './changeSetStore';
import type { CanvasChangeOp } from './types';

/** 一次查询最多回溯几份已应用的 ChangeSet。 */
const MARK_SCAN_LIMIT = 20;

/** 每个主题最多记多少个「已知悉」的簇（超出丢最早的，够覆盖任何一次提炼的规模）。 */
const ACK_LIMIT = 200;

const ackKey = (topicId: string): string => `outline.changeAck.${topicId}`;

/** 最近一次 Agent 变更（侧栏摘要行 + 按次撤销入口）。 */
export interface LatestOutlineChange {
  /** = planId，撤销时原样交给 undoChangeSet。 */
  changeSetId: string;
  /** 执行器写下的那句摘要（首行即「已更新大纲」那一句）。 */
  summary: string;
  /** 本次实际写入的操作条数。 */
  opCount: number;
  createdAt: number;
}

export interface OutlineChangeMarks {
  /** 该打变更标记的簇 id（已应用、未撤销、用户还没知悉）。 */
  clusterIds: string[];
  /** 最近一次已应用的变更；一次都没有则 null。 */
  latest: LatestOutlineChange | null;
}

/** 落盘 payload 里本层要用的那两个字段（形状由 changeSetExecutor 写下，这里只读不改）。 */
interface MarkPayload {
  resolved?: { op?: string; clusterId?: string; fromClusterId?: string };
}

/**
 * 一条操作动到的簇。删除类不给——卡片已经不在画布上，没有可标记的对象；
 * 章节类（建章 / 改章名 / 调章序）也不给：变更点标在卡上，章节层的改动由侧栏摘要行交代。
 * 关系类标在起点观点上（大纲里那条关系也只挂在起点下）。
 */
function markedClusterOf(op: CanvasChangeOp): string | null {
  if (op.status !== 'applied' || op.opType === 'delete_node') return null;
  if (!op.payloadJson) return null;
  try {
    const payload = JSON.parse(op.payloadJson) as MarkPayload;
    return payload.resolved?.clusterId ?? payload.resolved?.fromClusterId ?? null;
  } catch {
    // 载荷损坏只影响这一条的标记，不该让整个画布查不出标记
    return null;
  }
}

/** 读本机已知悉的簇 id（localStorage 读坏一律当作「没知悉过」）。 */
export function loadAcknowledgedClusters(topicId: string): Set<string> {
  try {
    const raw = localStorage.getItem(ackKey(topicId));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    return new Set(Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

/** 记一笔「这张卡看过了」。写失败静默——标记多留一会儿而已。 */
export function acknowledgeClusterMark(topicId: string, clusterId: string): void {
  try {
    const acked = [...loadAcknowledgedClusters(topicId)];
    if (acked.includes(clusterId)) return;
    acked.push(clusterId);
    localStorage.setItem(ackKey(topicId), JSON.stringify(acked.slice(-ACK_LIMIT)));
  } catch (e) {
    console.warn('[outline] 记录变更知悉失败:', e);
  }
}

/**
 * 本主题当前该显示的变更标记。查两表 + 扣掉已知悉的，不做任何内存缓存——
 * 调用点只有「装载镜头 / 一次提炼跑完 / 撤销之后」这三处，每次都该看库里的现状。
 */
export async function loadOutlineChangeMarks(topicId: string): Promise<OutlineChangeMarks> {
  const sets = (await loadChangeSetsByStatus(topicId, 'applied')).slice(0, MARK_SCAN_LIMIT);
  if (sets.length === 0) return { clusterIds: [], latest: null };

  const acknowledged = loadAcknowledgedClusters(topicId);
  const clusterIds = new Set<string>();
  let latest: LatestOutlineChange | null = null;

  for (const set of sets) {
    const ops = await loadChangeOps(set.id);
    const applied = ops.filter(op => op.status === 'applied');
    // 列表按 created_at 倒序（loadChangeSetsByStatus 的口径），第一份就是最近一次
    if (!latest) {
      latest = {
        changeSetId: set.id,
        summary: (set.summaryJson ?? '').split('\n')[0] || '已更新大纲',
        opCount: applied.length,
        createdAt: set.createdAt,
      };
    }
    for (const op of applied) {
      const clusterId = markedClusterOf(op);
      if (clusterId && !acknowledged.has(clusterId)) clusterIds.add(clusterId);
    }
  }

  return { clusterIds: [...clusterIds], latest };
}
