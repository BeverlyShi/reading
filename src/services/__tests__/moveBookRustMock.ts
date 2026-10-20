/**
 * BEV-298 P1 后 moveBookToTopic 走主进程单事务命令 move_book_to_topic。
 * 前端行为测试（节点跟随 / 成员同步 / 钉住）仍需驱动真实数据变化，这里在测试
 * 内存库上原样执行该命令的 SQL 序列（语义镜像，供 invoke mock 路由调用；原子性本身由
 * packages/core 的 commands/__tests__/deleteAndMove.test.ts 覆盖）。
 */
import { getDb } from '../db';

export interface MoveBookInput {
  bookId: string;
  topicId: string | null;
  source: string;
}

export async function simulateMoveBookToTopic({ bookId, topicId, source }: MoveBookInput): Promise<void> {
  const db = await getDb();
  const [cur] = await db.select<Array<{ topic_id: string | null }>>(
    'SELECT topic_id FROM books WHERE id = ?', [bookId],
  );
  const oldTopicId = cur?.topic_id ?? null;
  await db.execute(
    'UPDATE books SET topic_id = ?, topic_source = ? WHERE id = ?',
    [topicId, source, bookId],
  );
  if (oldTopicId === topicId) return;

  const projectOfTopic = async (tid: string | null): Promise<string | null> => {
    if (!tid) return null;
    const [p] = await db.select<Array<{ id: string }>>(
      'SELECT id FROM projects WHERE source_topic_id = ? AND is_deleted = 0 LIMIT 1', [tid],
    );
    return p?.id ?? null;
  };

  const oldProjectId = await projectOfTopic(oldTopicId);
  if (oldProjectId) {
    await db.execute('DELETE FROM project_books WHERE project_id = ? AND book_id = ?', [oldProjectId, bookId]);
    await db.execute('DELETE FROM project_included_books WHERE project_id = ? AND book_id = ?', [oldProjectId, bookId]);
    await db.execute(
      `UPDATE canvas_nodes SET is_deleted = 1 WHERE project_id = ? AND node_type = 'content' AND content_book_id = ?`,
      [oldProjectId, bookId],
    );
  }

  const newProjectId = await projectOfTopic(topicId);
  if (newProjectId) {
    await db.execute(
      'INSERT OR IGNORE INTO project_books (project_id, book_id, added_at) VALUES (?, ?, ?)',
      [newProjectId, bookId, Date.now()],
    );
  }
}
