/**
 * outline/outlineCards.ts — 「这张卡是大纲投出来的吗」（提炼到画布 · 批 3）
 *
 * 大纲投影卡在画布上是只读的：内容归大纲管，V1 的编辑入口只有 agent，用户在卡里改了字
 * 下一次投影也会被盖回去，不如从一开始就不给进编辑态。
 *
 * 判据不落在 canvas_cards 上（不为一个派生事实加列）：投影映射本来就存在
 * `outline_nodes.canvas_card_id`，画布按范围反查一次即可。范围是主题画布（project）时
 * 才有大纲可言，book 镜头恒为空集。
 */
import { getDb } from '@/services/db';
import { isTauri } from '@/services/env';
import type { CanvasScope } from '@/services/canvas/types';

/** 该范围内所有「由大纲投出来」的卡片 id。非 Tauri / 非主题画布 → 空集。 */
export async function listOutlineCardIds(scope: CanvasScope): Promise<Set<string>> {
  if (!isTauri() || scope.kind !== 'project') return new Set();
  const db = await getDb();
  const rows = await db.select<Array<{ canvas_card_id: string }>>(
    `SELECT n.canvas_card_id
       FROM outline_nodes n
       JOIN projects p ON p.source_topic_id = n.topic_id
      WHERE p.id = ? AND p.is_deleted = 0 AND n.canvas_card_id IS NOT NULL`,
    [scope.id],
  );
  return new Set(rows.map(r => r.canvas_card_id));
}
