/**
 * pageAttribution — wiki 页面的编辑者归属（问题导向知识库 · 批 2d）
 *
 * wiki 文件在磁盘上，主要写入者是外部 agent（Claude Code），应用只是观察者——磁盘不会告诉
 * 我们「这次改动是谁写的」。所以应用自存一份每页内容指纹（wiki_page_state，v98）：
 *   · 应用内保存/新建 → markUserEdit：打「用户」标，同步指纹（自己的写不能再被认成 AI），
 *     审查快照也推到这一版——快照就是「用户上次确认过的全文」，用户自己写的不进审查。
 *   · 扫描对账 → reconcile：指纹变了而又不是应用刚存的那份，就是外部 agent 写的，打「AI」标。
 *     对账不碰快照，外部改动才留得下与快照的差异供审查（见 reviewEngine）。
 * 两个标位只加不减；从磁盘消失的页面留着行不删（批 4 的审查历史还要用）。
 *
 * DB 访问走注入的 ports，逻辑本身是纯的，测试直接喂内存表（参照 wikiIndex 的 ports 风格）。
 */

import { executeBatchAtomic, getDb, type BatchStatement } from '@/services/db';
import { isDesktop } from '@/services/env';
import { applyRelMoves } from './wikiLayout';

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
  /** 只是 null 与否有用：对账给存量用户页补快照（见 reconcile） */
  review_snapshot: string | null;
}

/** 产品侧 ports：非桌面环境下读空写空，归属整块静默缺席 */
export function createPageAttributionPorts(): PageAttributionPorts {
  return {
    select: async <T>(sql: string, params: unknown[]): Promise<T> => {
      if (!isDesktop()) return [] as T;
      const db = await getDb();
      return await db.select<T>(sql, params);
    },
    executeBatch: async (statements: BatchStatement[]) => {
      if (!isDesktop() || statements.length === 0) return;
      await executeBatchAtomic(statements);
    },
  };
}

/** 内容指纹：SHA-256 十六进制。Electron 与 vitest 都有 crypto.subtle */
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
    'SELECT rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot FROM wiki_page_state WHERE root = ?',
    [root],
  );
}

/**
 * 应用内保存/新建一页：打「用户」标并把指纹推到刚写下去的内容——紧接着的 reconcile 看到
 * 指纹没变，就不会把用户自己的保存误判成 AI 写的。审查快照同步推到这一版。已有的「AI」标不动。
 */
export async function markUserEdit(
  root: string,
  rel: string,
  content: string,
  ports: PageAttributionPorts = createPageAttributionPorts(),
): Promise<void> {
  const hash = await hashContent(content);
  const now = Date.now();
  await ports.executeBatch([{
    sql: `INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at, updated_at)
          VALUES (?, ?, ?, 1, 0, ?, ?, ?)
          ON CONFLICT(root, rel) DO UPDATE SET
            last_seen_hash = excluded.last_seen_hash,
            edited_by_user = 1,
            review_snapshot = excluded.review_snapshot,
            reviewed_at = excluded.reviewed_at,
            updated_at = excluded.updated_at`,
    params: [root, rel, hash, content, now, now],
  }]);
}

/**
 * 扫描对账：拿这一轮从磁盘读到的全部页面与库里的指纹比一遍。
 *   · 库里没有这一页 → 磁盘上凭空出现的，视为 AI 写的（应用自己建的页在建的那一刻就落了行）。
 *   · 指纹变了 → 不是应用写的那一版，AI 改过。
 *   · 指纹没变 → 什么都不做；唯一例外：用户写过而还没有审查快照的存量页（快照随用户保存写入
 *     是 2026-10-15 之后的事），此刻盘上就是用户上次保存的那一版，补记成快照，之后的外部改动才有得比。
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
    if (row.last_seen_hash === hash) {
      if (row.edited_by_user === 1 && row.review_snapshot === null) {
        statements.push({
          sql: `UPDATE wiki_page_state SET review_snapshot = ?, reviewed_at = ?, updated_at = ?
                WHERE root = ? AND rel = ?`,
          params: [pages[i].content, now, now, root, rel],
        });
      }
      continue;
    }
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

interface MovableRow {
  last_seen_hash: string;
  edited_by_user: number;
  edited_by_ai: number;
  review_snapshot: string | null;
  reviewed_at: number | null;
}

async function loadRow(root: string, rel: string, ports: PageAttributionPorts): Promise<MovableRow | null> {
  const rows = await ports.select<MovableRow[]>(
    `SELECT last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at
     FROM wiki_page_state WHERE root = ? AND rel = ?`,
    [root, rel],
  );
  return rows[0] ?? null;
}

/**
 * 页面换了路径（内容总结迁成总结）：旧 rel 的那一行整行搬到新 rel 下——编辑者标位与审查快照原样带走，旧行删掉。
 * 应用顺手改过内容（from → to）：旧行指纹正是 from 的，就推到 to 的，免得对账把这次搬家认成 AI 写的；
 * 旧行指纹已经不是 from 的（上次对账之后外部又改过），指纹原样带走，下一轮对账照旧认出那次外部改动。
 * 审查快照同理：快照正是 from（用户审过/写过的就是迁移前那一版）就换成 to，迁移顺手加的出处行不会被当成一条待审查的「新增」；
 * 快照不是 from（本来就有待审查改动）原样带走，那些改动照旧待审查。
 * 旧 rel 没有行（从没对过账）就什么都不写，新页由对账按「凭空出现」处理。新 rel 上已有的行（对账抢先插的）被盖掉。
 */
export async function moveRelState(
  root: string,
  from: string,
  to: string,
  content: { from: string; to: string },
  ports: PageAttributionPorts = createPageAttributionPorts(),
): Promise<void> {
  if (from === to) return;
  const row = await loadRow(root, from, ports);
  if (!row) return;
  const hash = row.last_seen_hash === await hashContent(content.from) ? await hashContent(content.to) : row.last_seen_hash;
  const snapshot = row.review_snapshot === content.from ? content.to : row.review_snapshot;
  await ports.executeBatch([
    {
      sql: `INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(root, rel) DO UPDATE SET
              last_seen_hash = excluded.last_seen_hash,
              edited_by_user = excluded.edited_by_user,
              edited_by_ai = excluded.edited_by_ai,
              review_snapshot = excluded.review_snapshot,
              reviewed_at = excluded.reviewed_at,
              updated_at = excluded.updated_at`,
      params: [root, to, hash, row.edited_by_user, row.edited_by_ai, snapshot, row.reviewed_at, Date.now()],
    },
    { sql: 'DELETE FROM wiki_page_state WHERE root = ? AND rel = ?', params: [root, from] },
  ]);
}

/**
 * 一批纯挪动（relocate：文件或文件夹，文件夹按前缀整体改）：旧 rel 的行整行搬到新 rel 下。内容没变，
 * 指纹与审查快照原样带走，旧行删掉。新 rel 上已经有行（挪动前应用刚为新位置记过一笔，如改名时的 markUserEdit）：
 * 编辑者两个标位取并集（只加不减），其余以搬过来的旧行为准。没有命中任何行就什么都不写。
 */
export async function moveRelStates(
  root: string,
  moves: ReadonlyArray<{ from: string; to: string }>,
  ports: PageAttributionPorts = createPageAttributionPorts(),
): Promise<void> {
  const real = moves.filter(move => move.from !== move.to);
  if (real.length === 0) return;
  const rows = await ports.select<Array<MovableRow & { rel: string }>>(
    `SELECT rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at
     FROM wiki_page_state WHERE root = ?`,
    [root],
  );
  const now = Date.now();
  const statements: BatchStatement[] = [];
  for (const row of rows) {
    const to = applyRelMoves(row.rel, real);
    if (to === null || to === row.rel) continue;
    statements.push(
      {
        sql: `INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(root, rel) DO UPDATE SET
                last_seen_hash = excluded.last_seen_hash,
                edited_by_user = MAX(wiki_page_state.edited_by_user, excluded.edited_by_user),
                edited_by_ai = MAX(wiki_page_state.edited_by_ai, excluded.edited_by_ai),
                review_snapshot = excluded.review_snapshot,
                reviewed_at = excluded.reviewed_at,
                updated_at = excluded.updated_at`,
        params: [root, to, row.last_seen_hash, row.edited_by_user, row.edited_by_ai, row.review_snapshot, row.reviewed_at, now],
      },
      { sql: 'DELETE FROM wiki_page_state WHERE root = ? AND rel = ?', params: [root, row.rel] },
    );
  }
  await ports.executeBatch(statements);
}

/**
 * 应用替用户改写了一页（迁移时改链接）：既不是用户编辑也不是 AI 写的，标位都不动。
 * 指纹正是改写前那一版的就推到改写后；审查快照用同一个改写函数过一遍，审查条目不因这次改写多出一条。
 * 没有行就不写（交给对账）。
 */
export async function noteAppRewrite(
  root: string,
  rel: string,
  content: { before: string; after: string },
  rewriteSnapshot: (snapshot: string) => string,
  ports: PageAttributionPorts = createPageAttributionPorts(),
): Promise<void> {
  const row = await loadRow(root, rel, ports);
  if (!row) return;
  const hash = row.last_seen_hash === await hashContent(content.before) ? await hashContent(content.after) : row.last_seen_hash;
  const snapshot = row.review_snapshot === null ? null : rewriteSnapshot(row.review_snapshot);
  if (hash === row.last_seen_hash && snapshot === row.review_snapshot) return;
  await ports.executeBatch([{
    sql: `UPDATE wiki_page_state SET last_seen_hash = ?, review_snapshot = ?, updated_at = ?
          WHERE root = ? AND rel = ?`,
    params: [hash, snapshot, Date.now(), root, rel],
  }]);
}
