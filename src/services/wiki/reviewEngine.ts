/**
 * reviewEngine — 逐条审查外部 agent 的改动（问题导向知识库 · 批 4a）
 *
 * 判定与逐条应用（pageReviewState / listChanges / acceptChange / revertChange）已搬进 @reading/core/review
 * （架构评审任务 14：知识库服务的索引与界面同一份口径）。这里只做两件事：
 *   · 给 core 注入编辑器口径（markdown → 原生主题的转换、列表块 id 的识别）；
 *   · 审查行的读写（wiki_page_state，DB 口子与 pageAttribution 同一套）。
 * 调用方的 import 一律不变。
 */

import { configureReviewEngine } from '@reading/core/review/engine';
import { listBlockTexts } from './blockIds';
import { migrateTopicMarkdown } from './topicDocument';
import type { NativeTopicDocument } from '@reading/core/service/migrations/nativeTopic';
import { createPageAttributionPorts, type PageAttributionPorts } from './pageAttribution';

export * from '@reading/core/review/engine';

configureReviewEngine({
  migrateMarkdown: text => migrateTopicMarkdown(text) as unknown as NativeTopicDocument,
  listBlockTexts,
});

/** 审查用的 DB 口子与归属是同一套 */
export type ReviewPorts = PageAttributionPorts;
export const createReviewPorts = createPageAttributionPorts;

export interface ReviewRow {
  rel: string;
  reviewSnapshot: string | null;
  reviewedAt: number | null;
  /** 用户在应用里写过这一页：只有这样的页才审 */
  editedByUser: boolean;
}

// ── 库那一侧（经契约，见 pageAttribution） ─────────────────────────────────

/** 一页的审查行；库里没有这一页就是 null（= 不审） */
export async function getReviewRow(
  root: string,
  rel: string,
  ports: ReviewPorts = createReviewPorts(),
): Promise<ReviewRow | null> {
  const row = await ports.reviewState(root, rel);
  return row ? { rel: row.rel, reviewSnapshot: row.reviewSnapshot, reviewedAt: row.reviewedAt, editedByUser: row.editedByUser } : null;
}

/**
 * 落一份快照。行不存在时补建（指纹按快照算，编辑者标位留空——那是对账的事）；
 * 已有行只动 review_snapshot / reviewed_at，不碰指纹与标位。reviewed_at 记落库那一刻。
 */
export async function saveSnapshot(
  root: string,
  rel: string,
  snapshot: string,
  ports: ReviewPorts = createReviewPorts(),
): Promise<void> {
  await ports.noteLocalChanges(root, { snapshots: [{ rel, snapshot }] });
}

/** 全部保留：快照直接对齐到当前全文，待审查条目一并清掉 */
export async function markReviewed(
  root: string,
  rel: string,
  content: string,
  ports: ReviewPorts = createReviewPorts(),
): Promise<void> {
  await saveSnapshot(root, rel, content, ports);
}
