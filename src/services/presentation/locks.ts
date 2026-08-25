import type { CanvasScope } from '@/services/canvasService';
import { executeBatchAtomic, getDb } from '@/services/db';

export type PresentationLockEntityType = 'region' | 'card';
export type PresentationLockAspect = 'layout' | 'presentation';

export interface PresentationEntityLocks {
  topicId: string;
  entityType: PresentationLockEntityType;
  entityId: string;
  layout?: boolean;
  presentation?: boolean;
}

interface LockRow {
  topic_id: string;
  entity_type: PresentationLockEntityType;
  entity_id: string;
  aspect: PresentationLockAspect;
  locked: number;
}

export interface PresentationChangedDetail {
  projectId: string;
  topicId: string;
}

const PRESENTATION_CHANGED_EVENT = 'canvas:presentation-changed';

export function emitPresentationChanged(detail: PresentationChangedDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(PRESENTATION_CHANGED_EVENT, { detail }));
}

export function subscribePresentationChanged(
  handler: (detail: PresentationChangedDetail) => void,
): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (event: Event) => {
    handler((event as CustomEvent<PresentationChangedDetail>).detail);
  };
  window.addEventListener(PRESENTATION_CHANGED_EVENT, listener);
  return () => window.removeEventListener(PRESENTATION_CHANGED_EVENT, listener);
}

export async function loadPresentationLocks(scope: CanvasScope): Promise<PresentationEntityLocks[]> {
  if (scope.kind !== 'project') return [];
  const db = await getDb();
  const rows = await db.select<LockRow[]>(
    `SELECT b.topic_id, b.entity_type, b.entity_id, a.aspect, a.locked
     FROM canvas_presentation_bindings b
     JOIN canvas_presentation_aspects a
       ON a.entity_type = b.entity_type AND a.entity_id = b.entity_id
     JOIN projects p ON p.id = ? AND p.source_topic_id = b.topic_id AND p.is_deleted = 0
     WHERE b.entity_type IN ('region', 'card')
       AND a.aspect IN ('layout', 'presentation')`,
    [scope.id],
  );
  const locks = new Map<string, PresentationEntityLocks>();
  for (const row of rows) {
    const key = `${row.entity_type}:${row.entity_id}`;
    const entry = locks.get(key) ?? {
      topicId: row.topic_id,
      entityType: row.entity_type,
      entityId: row.entity_id,
    };
    entry[row.aspect] = row.locked === 1;
    locks.set(key, entry);
  }
  return [...locks.values()];
}

export async function setPresentationLock(input: {
  scope: CanvasScope;
  entityType: PresentationLockEntityType;
  entityId: string;
  aspect: PresentationLockAspect;
  expectedLocked: boolean;
  locked: boolean;
}): Promise<void> {
  if (input.scope.kind !== 'project') throw new Error('只有项目画布支持 AI 呈现锁');
  const db = await getDb();
  const projects = await db.select<Array<{ topic_id: string }>>(
    `SELECT source_topic_id AS topic_id FROM projects
     WHERE id = ? AND is_deleted = 0 AND source_topic_id IS NOT NULL`,
    [input.scope.id],
  );
  const topicId = projects[0]?.topic_id;
  if (!topicId) throw new Error('当前项目没有可管理的大纲主题');
  await executeBatchAtomic([{
    sql: `UPDATE canvas_presentation_aspects
      SET locked = ?, updated_at = ?
      WHERE entity_type = ? AND entity_id = ? AND aspect = ? AND locked = ?
        AND EXISTS (
          SELECT 1 FROM canvas_presentation_bindings b
          JOIN projects p
            ON p.id = ? AND p.source_topic_id = b.topic_id AND p.is_deleted = 0
          WHERE b.topic_id = ? AND b.entity_type = ? AND b.entity_id = ?
        )`,
    params: [
      input.locked ? 1 : 0, Date.now(), input.entityType, input.entityId, input.aspect,
      input.expectedLocked ? 1 : 0, input.scope.id, topicId, input.entityType, input.entityId,
    ],
    expected_rows: 1,
  }]);
  emitPresentationChanged({ projectId: input.scope.id, topicId });
}
