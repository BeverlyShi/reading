/**
 * pageAttribution — wiki 页面的编辑者归属（问题导向知识库 · 批 2d）
 *
 * wiki 文件在磁盘上，主要写入者是外部 agent（Claude Code），应用只是观察者——磁盘不会告诉
 * 我们「这次改动是谁写的」。所以应用自存一份每页内容指纹（wiki_page_state，v98）：
 *   · 应用内保存/新建 → markUserEdit：打「用户」标，同步指纹（自己的写不能再被认成 AI）。
 *   · 扫描对账 → reconcile：指纹变了而又不是应用刚存的那份，就是外部 agent 写的，打「AI」标。
 * 两个标位只加不减；从磁盘消失的页面留着行不删（批 4 的审查历史还要用）。
 *
 * DB 访问走注入的 ports，逻辑本身是纯的，测试直接喂内存表（参照 wikiIndex 的 ports 风格）。
 */

import { executeBatchAtomic, getDb, type BatchStatement } from '@/services/db';
import { isTauri } from '@/services/env';

/** 一页被谁编辑过。两位都为假的页面在 UI 上什么都不出（静默） */
export interface PageEditors {
  user: boolean;
  ai: boolean;
}

/** rel → 编辑者（限定在当前 wiki 根内） */
export type WikiAttribution = Map<string, PageEditors>;

/** 归属要的两件 DB 操作——产品侧接 sqlite，测试侧喂内存表 */
export interface PageAttributionPorts {
  select: <T>(sql: string, params: unknown[]) => Promise<T>;
  executeBatch: (statements: BatchStatement[]) => Promise<void>;
}

interface StateRow {
  rel: string;
  last_seen_hash: string;
  edited_by_user: number;
  edited_by_ai: number;
}

/** 产品侧 ports：非桌面环境下读空写空，归属整块静默缺席 */
export function createPageAttributionPorts(): PageAttributionPorts {
  return {
    select: async <T>(sql: string, params: unknown[]): Promise<T> => {
      if (!isTauri()) return [] as T;
      const db = await getDb();
      return await db.select<T>(sql, params);
    },
    executeBatch: async (statements: BatchStatement[]) => {
      if (!isTauri() || statements.length === 0) return;
      await executeBatchAtomic(statements);
    },
  };
}

/** 内容指纹：SHA-256 十六进制。Tauri WebView 与 vitest 都有 crypto.subtle */
export async function hashContent(content: string): Promise<string> {
  const bytes = new TextEncoder().encode(content);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function editorsOf(row: { edited_by_user: number; edited_by_ai: number }): PageEditors {
  return { user: row.edited_by_user === 1, ai: row.edited_by_ai === 1 };
}

async function loadRows(root: string, ports: PageAttributionPorts): Promise<StateRow[]> {
  return await ports.select<StateRow[]>(
    'SELECT rel, last_seen_hash, edited_by_user, edited_by_ai FROM wiki_page_state WHERE root = ?',
    [root],
  );
}

/**
 * 应用内保存/新建一页：打「用户」标并把指纹推到刚写下去的内容——紧接着的 reconcile 看到
 * 指纹没变，就不会把用户自己的保存误判成 AI 写的。已有的「AI」标不动。
 */
export async function markUserEdit(
  root: string,
  rel: string,
  content: string,
  ports: PageAttributionPorts = createPageAttributionPorts(),
): Promise<void> {
  const hash = await hashContent(content);
  await ports.executeBatch([{
    sql: `INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, updated_at)
          VALUES (?, ?, ?, 1, 0, ?)
          ON CONFLICT(root, rel) DO UPDATE SET
            last_seen_hash = excluded.last_seen_hash,
            edited_by_user = 1,
            updated_at = excluded.updated_at`,
    params: [root, rel, hash, Date.now()],
  }]);
}

/**
 * 扫描对账：拿这一轮从磁盘读到的全部页面与库里的指纹比一遍。
 *   · 库里没有这一页 → 磁盘上凭空出现的，视为 AI 写的（应用自己建的页在建的那一刻就落了行）。
 *   · 指纹变了 → 不是应用写的那一版，AI 改过。
 *   · 指纹没变 → 什么都不做。
 * 消失的页面记录保留。返回对账后的全量归属（含本轮没出现的历史页面）。
 */
export async function reconcile(
  root: string,
  pages: Array<{ rel: string; content: string }>,
  ports: PageAttributionPorts = createPageAttributionPorts(),
): Promise<WikiAttribution> {
  const rows = await loadRows(root, ports);
  const byRel = new Map(rows.map(r => [r.rel, r]));
  const hashes = await Promise.all(pages.map(p => hashContent(p.content)));

  const now = Date.now();
  const statements: BatchStatement[] = [];
  const attribution: WikiAttribution = new Map(rows.map(r => [r.rel, editorsOf(r)]));

  for (let i = 0; i < pages.length; i++) {
    const { rel } = pages[i];
    const hash = hashes[i];
    const row = byRel.get(rel);
    if (!row) {
      statements.push({
        sql: `INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, updated_at)
              VALUES (?, ?, ?, 0, 1, ?)`,
        params: [root, rel, hash, now],
      });
      attribution.set(rel, { user: false, ai: true });
      continue;
    }
    if (row.last_seen_hash === hash) continue;
    statements.push({
      sql: `UPDATE wiki_page_state SET last_seen_hash = ?, edited_by_ai = 1, updated_at = ?
            WHERE root = ? AND rel = ?`,
      params: [hash, now, root, rel],
    });
    attribution.set(rel, { user: row.edited_by_user === 1, ai: true });
  }

  // 一批写走原子批：逐条 execute 会各取一条连接，写锁把自己挡死（见 db.ts）
  await ports.executeBatch(statements);
  return attribution;
}
