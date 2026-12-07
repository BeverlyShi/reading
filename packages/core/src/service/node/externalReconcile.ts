/**
 * files.reconcile 的服务一侧（架构 v2 · W2）：外部改动之后的对账。
 *
 * 认改动用 core 的 planExternalChanges（与界面同一份），盘面「改动之前」的样子：调用方给的 known（界面的文件树、
 * 助手跑 bash 之前列的树）加上改动之前的索引（WikiIndexService.indexBefore）；书库、页面指纹从库里读，其余问盘。
 * 收尾由 planExternalReconcile 规划成一个事务（wikiWriteHandlers 里执行），这里只管端口与「同一批改动只做一次」：
 * 助手跑完 bash 当场对账，几百毫秒后界面收到监听的同一批路径还会来对一次；做过的挪动、收养过的主题记 60 秒，
 * 第二次从计划里去掉（结果照样返回，界面据此做自己那份）。
 */
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';

import { wikiListFiles, wikiReadFile, wikiStatPaths } from '../../wiki/index.js';
import { hashText } from '../../wikiWrite/index.js';
import { renamedPages, type ExternalChangePlan, type KnownBook, type PlanPorts } from '../../wikiWrite/externalChanges.js';
import type { SqlExecutor } from '../../db/types.js';

/** 做过的对账记多久（两方先后来对同一批改动） */
export const RECONCILED_TTL_MS = 60_000;

export function reconcilePorts(root: string, db: Pick<SqlExecutor, 'select'>): PlanPorts {
  return {
    stat: async rels => (await wikiStatPaths(root, rels)).map(s => ({ rel: s.rel, kind: s.kind })),
    sha1: async rel => {
      try {
        const hash = createHash('sha1');
        for await (const chunk of createReadStream(path.join(root, rel))) hash.update(chunk as Buffer);
        return hash.digest('hex');
      } catch {
        return null;
      }
    },
    pageHash: async rel => {
      const rows = await db.select<Array<{ last_seen_hash: string | null }>>(
        'SELECT last_seen_hash FROM wiki_page_state WHERE root = ? AND rel = ?',
        [root, rel],
      );
      return rows[0]?.last_seen_hash ?? null;
    },
    textHash: async rel => {
      try {
        return await hashText(await wikiReadFile(root, rel));
      } catch {
        return null;
      }
    },
    listFiles: dir => wikiListFiles(root, dir),
  };
}

/** 书库里认挪动、判导入要看的字段；音视频原件落在 wiki 根下的给出 rel */
export async function knownBooks(root: string, db: Pick<SqlExecutor, 'select'>): Promise<KnownBook[]> {
  const rows = await db.select<Array<{ id: string; title: string; format: string; rel_path: string | null; file_hash: string | null; media_path: string | null }>>(
    'SELECT id, title, format, rel_path, file_hash, media_path FROM books',
  );
  const prefix = `${root.replace(/[\\/]+$/, '')}/`;
  return rows.map(row => ({
    id: row.id,
    title: row.title,
    format: row.format,
    relPath: row.rel_path || null,
    fileHash: row.file_hash || null,
    mediaRel: row.media_path?.startsWith(prefix) ? row.media_path.slice(prefix.length) : null,
  }));
}

/** 做过的对账：挪动（from→to）与收养过的主题文件夹，记一段时间，第二次来的同一批改动从计划里去掉 */
export class ReconciledMemory {
  private moves = new Map<string, number>();
  private topics = new Map<string, number>();

  constructor(private readonly ttlMs = RECONCILED_TTL_MS, private readonly now: () => number = Date.now) {}

  private prune(): void {
    const t = this.now();
    for (const map of [this.moves, this.topics]) for (const [k, at] of map) if (t - at > this.ttlMs) map.delete(k);
  }

  /**
   * 第二次来的同一批改动：头一次对账已经把页面状态换了键，再认可能认不出挪动（只剩一删一增）。
   * 记得的挪动两头都在这批里，就按挪动报回去（调用方照样据此改界面状态），删除 / 新增里去掉这两头
   */
  recall(plan: ExternalChangePlan, knownFiles: Iterable<string>): ExternalChangePlan {
    this.prune();
    const extra: Array<{ from: string; to: string }> = [];
    for (const k of this.moves.keys()) {
      const [from, to] = k.split('\u0000');
      if (plan.moves.some(m => m.from === from)) continue;
      if (plan.removed.includes(from) && (plan.addedPages.includes(to) || plan.modifiedPages.includes(to))) extra.push({ from, to });
    }
    if (extra.length === 0) return plan;
    const moves = [...plan.moves, ...extra];
    const covered = (rel: string, side: 'from' | 'to') => extra.some(m => rel === m[side] || rel.startsWith(`${m[side]}/`));
    return {
      ...plan,
      moves,
      renames: renamedPages(moves, knownFiles),
      removed: plan.removed.filter(rel => !covered(rel, 'from')),
      addedPages: plan.addedPages.filter(rel => !covered(rel, 'to')),
      modifiedPages: plan.modifiedPages.filter(rel => !covered(rel, 'to')),
      missingBooks: plan.missingBooks.filter(book => !covered(book.rel, 'from')),
    };
  }

  /** 去掉做过的部分；返回还要做的计划（结果仍按原计划报给调用方） */
  pending(plan: ExternalChangePlan): ExternalChangePlan {
    this.prune();
    const key = (m: { from: string; to: string }) => `${m.from}\u0000${m.to}`;
    const doneMove = (m: { from: string; to: string }) => this.moves.has(key(m));
    return {
      ...plan,
      moves: plan.moves.filter(m => !doneMove(m)),
      renames: plan.renames.filter(r => !plan.moves.some(m => doneMove(m) && (r.from === m.from || r.from.startsWith(`${m.from}/`)))),
      newTopics: plan.newTopics.filter(t => !this.topics.has(t.dir)),
    };
  }

  remember(plan: ExternalChangePlan): void {
    const t = this.now();
    for (const m of plan.moves) this.moves.set(`${m.from}\u0000${m.to}`, t);
    for (const topic of plan.newTopics) this.topics.set(topic.dir, t);
  }
}
