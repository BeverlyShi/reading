/**
 * commands/presentationCleanup.ts — 画布呈现元数据（v91 三表）的孤儿清理。
 *
 * 大纲的写入口径是**整主题重写**：一次 revise/rollback/delete 就可能把旧节点 id 全废掉，
 * 而 canvas_presentation_bindings 里的 outline_node_ids_json 只是一串字符串，没有 FK 兜着
 * （v91 注释：pool 连接下 foreign_keys 不可靠），于是绑定行原样留在库里指向不存在的节点。
 *
 * 这里只删**呈现元数据**：绑定行与它的属性基线。canvas_cards / canvas_regions 一行不动——
 * 卡片是用户的内容，节点没了它降级成一张普通卡片，而不是跟着消失；canvas_presentations
 * 的总账行也不动，version 还要继续给冲突检测当计数用。
 */
import type { SqlExecutor } from '../db/types.js';
import type { OutlineStatement } from './outline.js';

export type PresentationEntityType = 'region' | 'card' | 'block';

/** 判定孤儿只用得上绑定行的这几列，宿主侧的行类型（多几列）能直接喂进来。 */
export interface PresentationBindingRef {
  entity_type: PresentationEntityType;
  entity_id: string;
  parent_entity_id: string | null;
  outline_node_ids_json: string;
}

export interface PresentationCleanupPlan {
  statements: OutlineStatement[];
  /** 被判为孤儿的实体，供调用方把内存里的同一批行一并排除。 */
  removed: Array<{ entityType: PresentationEntityType; entityId: string }>;
}

function parseNodeIds(raw: string): string[] {
  try {
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

/**
 * 纯函数版：给定该主题的全部绑定行与「现存活跃节点」，算出该清哪些行。
 *
 * 孤儿的判据刻意保守——引用的节点**一个都不在**才算孤儿。部分节点还在的绑定留着，
 * 下一次 present_outline 会把它修正过来；空数组（块级绑定允许不挂节点）同理不动。
 * 卡片绑定被删时，挂在它下面的块级绑定一并删：卡片已经降级为普通卡片，块级管理无从谈起。
 */
export function planPresentationCleanup(
  bindings: readonly PresentationBindingRef[],
  liveNodeIds: ReadonlySet<string>,
): PresentationCleanupPlan {
  const orphanCardIds = new Set<string>();
  const removed: PresentationCleanupPlan['removed'] = [];
  const seen = new Set<string>();

  const markRemoved = (binding: PresentationBindingRef) => {
    const key = `${binding.entity_type}:${binding.entity_id}`;
    if (seen.has(key)) return;
    seen.add(key);
    removed.push({ entityType: binding.entity_type, entityId: binding.entity_id });
  };

  for (const binding of bindings) {
    const ids = parseNodeIds(binding.outline_node_ids_json);
    if (ids.length === 0) continue;
    if (ids.some(id => liveNodeIds.has(id))) continue;
    if (binding.entity_type === 'card') orphanCardIds.add(binding.entity_id);
    markRemoved(binding);
  }
  for (const binding of bindings) {
    if (binding.entity_type !== 'block') continue;
    if (!binding.parent_entity_id || !orphanCardIds.has(binding.parent_entity_id)) continue;
    markRemoved(binding);
  }

  const statements: OutlineStatement[] = [];
  for (const { entityType, entityId } of removed) {
    statements.push({
      sql: 'DELETE FROM canvas_presentation_bindings WHERE entity_type = ? AND entity_id = ?',
      params: [entityType, entityId],
    });
    statements.push({
      sql: 'DELETE FROM canvas_presentation_aspects WHERE entity_type = ? AND entity_id = ?',
      params: [entityType, entityId],
    });
  }
  return { statements, removed };
}

/**
 * 查库版：读该主题的全部绑定行，返回该跟着这次大纲重写一起跑的清理语句（没孤儿就是空数组）。
 * 只算不落库，语句由调用方并进同一批原子执行——清理与重写必须同生共死。
 */
export async function preparePresentationCleanupStatements(
  db: SqlExecutor,
  topicId: string,
  liveNodeIds: ReadonlySet<string>,
): Promise<OutlineStatement[]> {
  const bindings = await db.select<PresentationBindingRef[]>(
    `SELECT entity_type, entity_id, parent_entity_id, outline_node_ids_json
       FROM canvas_presentation_bindings WHERE topic_id = ?`,
    [topicId],
  );
  return planPresentationCleanup(bindings, liveNodeIds).statements;
}
