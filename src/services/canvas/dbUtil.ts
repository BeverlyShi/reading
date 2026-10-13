/**
 * canvas/dbUtil.ts — 落库基础设施：连接类型 / 忙重试 / 锚点断言 / 镜头列白名单。
 */
import { getDb } from '../db';
import i18n from '@/i18n';

/**
 * scope → SQL 锚点列名的**运行时**白名单（闭合映射表，非纯类型注解——类型会被擦除，
 * `as any` 即可绕过）。凡按镜头拼列名的 SQL 一律取自这里，禁止改为动态来源。
 */
export const SCOPE_COL = { book: 'book_id', project: 'project_id' } as const;

export type DbLike = Awaited<ReturnType<typeof getDb>>;
/** 单条写入，遇到 "database is locked"(SQLITE_BUSY) 时短暂等待并重试 */
export async function execWithRetry(
  db: DbLike,
  sql: string,
  params: unknown[],
  retries = 4,
): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await db.execute(sql, params);
      return;
    } catch (e) {
      const msg = String(e);
      if (attempt < retries && /database is locked|code:\s*5/i.test(msg)) {
        await new Promise(r => setTimeout(r, 150 * (attempt + 1)));
        continue;
      }
      // 多态锚点 CHECK 违例 → 转友好错误，不把裸 SQLite 报文抛到 UI（承接 A-1 spike 约束3 / G3）
      if (/CHECK constraint/i.test(msg)) {
        throw new Error(i18n.t('app:canvas.invalidAnchor'));
      }
      throw e;
    }
  }
}

/**
 * 锚点不变量（G3）：写入前断言「book / project 锚恰好一个非空」，把非法写入挡在 DB CHECK 之前、
 * 给出可定位的错误。book 路径（projectId=null）天然通过。
 */
export function assertExactlyOneAnchor(bookId: string | null, projectId: string | null, what: string): void {
  const n = (bookId != null ? 1 : 0) + (projectId != null ? 1 : 0);
  if (n !== 1) {
    throw new Error(i18n.t('app:canvas.invalidAnchorDetail', { what, bookId: String(bookId), projectId: String(projectId) }));
  }
}
