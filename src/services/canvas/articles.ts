/**
 * canvas/articles.ts — 生成文章的产出物（canvas_articles / v82）读写。
 *
 * 文章是画布上的**持久节点**，不是一次性草稿：写作过程中的内容节流落库，中断了也留行。
 * 本层的读写口径以「范围」为轴 —— 范围 = 主题 + 章节（islandId 空串即整纲），
 * 一个范围只对应一个产出物，重写同一范围是覆盖而非新增（唯一约束见 v82）。
 * 表没有软删列：删除即硬删，撤销不在本层承诺。
 */
import { getDb } from '../db';
import { isTauri } from '../env';
import { execWithRetry } from './dbUtil';
import { toArticle, type ArticleRow } from './mappers';
import type { CanvasArticle } from './types';

/** 取某主题的全部产出物（画布渲染用，created_at 升序 = 先写的排前面）。非 Tauri → 空。 */
export async function loadArticles(topicId: string): Promise<CanvasArticle[]> {
  if (!isTauri()) return [];
  const db = await getDb();
  const rows = await db.select<ArticleRow[]>(
    'SELECT * FROM canvas_articles WHERE topic_id = ? ORDER BY created_at', [topicId],
  );
  return rows.map(toArticle);
}

/** 取某范围现有的产出物（覆盖复用时拿它的 id / created_at）。 */
async function findArticleByScope(topicId: string, islandId: string): Promise<CanvasArticle | null> {
  const db = await getDb();
  const rows = await db.select<ArticleRow[]>(
    'SELECT * FROM canvas_articles WHERE topic_id = ? AND island_id = ?', [topicId, islandId],
  );
  return rows[0] ? toArticle(rows[0]) : null;
}

/**
 * 开始一次写作：同范围已有产出物就**复用那一行**（正文清空、状态回 generating、换标题与要求），
 * 否则新建。复用时 id 与 createdAt 原样保留 —— 覆盖的是内容不是身份，画布节点不能因为
 * 重写一次就换个 id 跳到别处去。
 * 非 Tauri 环境不落库，但仍返回同形状的内存对象供调用方走完流程（同 ensureInboxIsland 口径）。
 */
export async function beginArticleWrite(input: {
  topicId: string; islandId?: string; title: string; instruction?: string;
}): Promise<CanvasArticle> {
  const islandId = input.islandId ?? '';
  const now = Date.now();
  const existing = isTauri() ? await findArticleByScope(input.topicId, islandId) : null;
  const article: CanvasArticle = {
    id: existing?.id ?? crypto.randomUUID(),
    topicId: input.topicId,
    islandId,
    title: input.title,
    content: '',
    status: 'generating',
    instruction: input.instruction ?? '',
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  if (!isTauri()) return article;
  const db = await getDb();
  // 复用走 UPDATE 而非 INSERT OR REPLACE：后者是删了重插，行本身换了个身份（rowid 变、
  // 按 created_at 并列时排序位置跳动），而这里要的恰恰是「同一行只换内容」。
  if (existing) {
    await execWithRetry(
      db,
      `UPDATE canvas_articles
          SET title = ?, content = ?, status = ?, instruction = ?, updated_at = ?
        WHERE id = ?`,
      [article.title, article.content, article.status, article.instruction, article.updatedAt, article.id],
    );
    return article;
  }
  await execWithRetry(
    db,
    `INSERT INTO canvas_articles
       (id, topic_id, island_id, title, content, status, instruction, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [article.id, article.topicId, article.islandId, article.title, article.content,
     article.status, article.instruction, article.createdAt, article.updatedAt],
  );
  return article;
}

/** 流式途中的节流落库：只动正文与 updated_at，状态与身份一概不碰。 */
export async function updateArticleContent(id: string, content: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db, 'UPDATE canvas_articles SET content = ?, updated_at = ? WHERE id = ?', [content, Date.now(), id],
  );
}

/** 写作收尾：终态 + 最终全文一次写死（中断态也带上写到当下的正文，不清空）。 */
export async function finishArticleWrite(id: string, input: {
  content: string; status: 'done' | 'aborted' | 'error';
}): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(
    db,
    'UPDATE canvas_articles SET content = ?, status = ?, updated_at = ? WHERE id = ?',
    [input.content, input.status, Date.now(), id],
  );
}

/** 硬删一条产出物（节点 / 面板的删除入口用）。 */
export async function deleteArticle(id: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await execWithRetry(db, 'DELETE FROM canvas_articles WHERE id = ?', [id]);
}
