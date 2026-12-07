/**
 * 界面自己改了盘之后的库内记账（契约 1.8 files.noteLocalChanges，架构 v2 任务 B4）。
 *
 * 还有一些流程（编辑器保存、审查、改名 / 挪动的界面一侧）由界面经主进程直接写盘，写完要把库那一侧跟上：
 * 编辑者归属与审查快照（wiki_page_state）、原文位置（books.rel_path / file_path）。语句与写入命令规划时
 * 用的是同一套（./txn.ts），这里只把一次记账要的语句按固定顺序拼好。浏览器安全：界面的测试也拿它造数据。
 */
import {
  appRewriteStatements,
  clearBookLocationStatements,
  hashText,
  moveStateStatements,
  rekeyBookLocationStatements,
  userEditStatements,
  type PageStateRow,
  type RelMove,
  type TxnStatement,
} from './txn.js';

export interface LocalChanges {
  /** 用户 / app 替用户写的页：打「用户」标，指纹与审查快照推到这一版（markUserEdit） */
  userEdits?: Array<{ rel: string; content: string }>;
  /** 只改审查快照（审查里「保留」一条、全部保留）：没有行就补建，标位留空 */
  snapshots?: Array<{ rel: string; snapshot: string }>;
  /**
   * app 替用户改写（改链接、同步状态）：标位不动，指纹正是 before 的推到 after；
   * 给了 snapshot（调用方按读到的快照改写好的）就换成它，库里本来没有快照的不补（noteAppRewrite）
   */
  appRewrites?: Array<{ rel: string; before: string; after: string; snapshot?: string | null }>;
  /** 挪了文件 / 文件夹：页面状态整行改键，原文位置换前缀（moveRelStates + rekeyBookLocations） */
  moves?: RelMove[];
  /** 删了的文件 / 文件夹：落在里面的原文位置置空；页面状态留着（审查历史还要用） */
  removed?: string[];
}

/** 要不要先读 wiki_page_state 的行（改写与挪动要按现有行算） */
export function localChangesNeedRows(changes: LocalChanges): boolean {
  return (changes.appRewrites?.length ?? 0) > 0 || (changes.moves?.length ?? 0) > 0;
}

/** 按 userEdits → snapshots → appRewrites → moves → removed 的顺序拼语句；rows = 这个根下 wiki_page_state 的现有行 */
export async function localChangeStatements(
  root: string,
  rows: ReadonlyArray<PageStateRow>,
  changes: LocalChanges,
  now = Date.now(),
): Promise<TxnStatement[]> {
  const statements: TxnStatement[] = [];
  for (const { rel, content } of changes.userEdits ?? []) statements.push(...(await userEditStatements(root, rel, content, now)));
  for (const { rel, snapshot } of changes.snapshots ?? []) {
    statements.push({
      sql: `INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at, updated_at)
            VALUES (?, ?, ?, 0, 0, ?, ?, ?)
            ON CONFLICT(root, rel) DO UPDATE SET
              review_snapshot = excluded.review_snapshot,
              reviewed_at = excluded.reviewed_at,
              updated_at = excluded.updated_at`,
      params: [root, rel, await hashText(snapshot), snapshot, now, now],
    });
  }
  if (changes.appRewrites?.length) {
    const byRel = new Map(rows.map(row => [row.rel, row]));
    for (const { rel, before, after, snapshot } of changes.appRewrites) {
      const rewrite = snapshot == null ? (text: string) => text : () => snapshot;
      statements.push(...(await appRewriteStatements(root, byRel.get(rel), { before, after }, rewrite, now)));
    }
  }
  if (changes.moves?.length) {
    statements.push(...moveStateStatements(root, rows, changes.moves).statements);
    statements.push(...rekeyBookLocationStatements(changes.moves, root));
  }
  if (changes.removed?.length) statements.push(...clearBookLocationStatements(changes.removed));
  return statements;
}

/** 记账动到了哪些页（挪动按新 rel），给索引重算归属用 */
export function localChangeRels(changes: LocalChanges): string[] {
  return [
    ...(changes.userEdits ?? []).map(e => e.rel),
    ...(changes.snapshots ?? []).map(e => e.rel),
    ...(changes.appRewrites ?? []).map(e => e.rel),
    ...(changes.moves ?? []).map(m => m.to),
  ];
}
