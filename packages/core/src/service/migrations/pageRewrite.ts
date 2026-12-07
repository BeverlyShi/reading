/**
 * 迁移改写一页：wiki 文件与 SQLite 里这页的指纹（wiki_page_state）是两份存储，走意图日志一起生效或一起回滚。
 *
 * 为什么先动库再写文件：文件监听在主进程，服务写盘它看到的是「外部改动」，界面随即对账——指纹若还停在改写前，
 * 这次改写就被记成 AI 写的、还会冒出待审查。先把指纹推到改写后的那版，界面对账时看到指纹一致，什么都不出
 * （同界面里 noteAppRewrite 的效果：不算用户编辑，也不出批注）。审查快照用同一改写过一遍。
 *
 * 撞写：写盘前再读一次，内容既不是改写前也不是改写后（这期间有人写过）就不写、回滚指纹，记为这页失败，下次再迁。
 */
import { createHash } from 'node:crypto';

import type { SqlExecutor } from '../../db/types.js';
import { wikiReadFile, wikiWriteFile } from '../../wiki/index.js';
import type { IntentLog } from '../node/intentLog.js';

export const REWRITE_PAGE_OP = 'content-migration.rewrite-page';

export function hashContent(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

interface StateChange {
  hash: string;
  snapshot: string | null;
  nextHash: string;
  nextSnapshot: string | null;
}

/** 意图日志里的参数：恢复时按它重建同一份计划，所以改写前后的全文都在里面 */
export interface RewritePageArgs {
  root: string;
  rel: string;
  before: string;
  after: string;
  /** 这页在 wiki_page_state 里有行且要改才有 */
  state: StateChange | null;
}

async function setState(db: SqlExecutor, root: string, rel: string, hash: string, snapshot: string | null): Promise<void> {
  await db.execute('UPDATE wiki_page_state SET last_seen_hash = ?, review_snapshot = ?, updated_at = ? WHERE root = ? AND rel = ?', [
    hash,
    snapshot,
    Date.now(),
    root,
    rel,
  ]);
}

async function readOrNull(root: string, rel: string): Promise<string | null> {
  try {
    return await wikiReadFile(root, rel);
  } catch {
    return null;
  }
}

/** 撞写：盘上内容已经不是迁移读到的那版 */
export class PageChangedError extends Error {
  constructor(rel: string) {
    super(`${rel} changed on disk while migrating`);
    this.name = 'PageChangedError';
  }
}

/** 启动时（recover 之前）登记 */
export function registerRewritePage(intents: IntentLog, db: SqlExecutor): void {
  intents.register(REWRITE_PAGE_OP, (raw) => {
    const a = raw as RewritePageArgs;
    return {
      steps: [
        {
          name: 'state',
          do: async () => {
            if (a.state) await setState(db, a.root, a.rel, a.state.nextHash, a.state.nextSnapshot);
          },
          undo: async () => {
            if (a.state) await setState(db, a.root, a.rel, a.state.hash, a.state.snapshot);
          },
        },
        {
          name: 'file',
          do: async () => {
            const current = await readOrNull(a.root, a.rel);
            if (current === a.after) return;
            if (current !== a.before) throw new PageChangedError(a.rel);
            await wikiWriteFile(a.root, a.rel, a.after, false);
          },
          undo: async () => {
            // 只撤自己写下的（含写到一半的）：盘上已经是别人的内容就不碰
            const current = await readOrNull(a.root, a.rel);
            if (current === a.before) return;
            // 写到一半（fs.writeFile 先截断再写）留下的是改写后全文的前缀
            const ours = current === null || a.after.startsWith(current);
            if (!ours) return;
            await wikiWriteFile(a.root, a.rel, a.before, false);
          },
        },
      ],
    };
  });
}

/**
 * 改写一页（不提交 git，迁移跑完统一提交一次）。没变化返回 false。
 * rewriteSnapshot：审查快照用同一改写过一遍（快照是用户上次确认过的全文）。
 */
export async function rewritePage(
  deps: { db: SqlExecutor; intents: IntentLog },
  root: string,
  rel: string,
  before: string,
  after: string,
  rewriteSnapshot: (snapshot: string) => string,
): Promise<boolean> {
  if (after === before) return false;
  const rows = await deps.db.select<Array<{ last_seen_hash: string; review_snapshot: string | null }>>(
    'SELECT last_seen_hash, review_snapshot FROM wiki_page_state WHERE root = ? AND rel = ?',
    [root, rel],
  );
  let state: StateChange | null = null;
  const row = rows[0];
  if (row) {
    const nextHash = row.last_seen_hash === hashContent(before) ? hashContent(after) : row.last_seen_hash;
    const nextSnapshot = row.review_snapshot === null ? null : rewriteSnapshot(row.review_snapshot);
    if (nextHash !== row.last_seen_hash || nextSnapshot !== row.review_snapshot) {
      state = { hash: row.last_seen_hash, snapshot: row.review_snapshot, nextHash, nextSnapshot };
    }
  }
  const args: RewritePageArgs = { root, rel, before, after, state };
  await deps.intents.run(REWRITE_PAGE_OP, args);
  return true;
}
