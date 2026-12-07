/**
 * wiki 写入事务（架构评审任务 14）：主题与页面的写入命令（建 / 改名 / 挪 / 删、改状态）先**规划**成一串可序列化的
 * 原子操作，再交给知识库服务经意图日志执行（core/service/node/wikiTxn.ts）——要么全部生效，要么回滚，app 崩在半路下次启动补完或回滚。
 *
 * 规划（本目录的 plan*）是纯逻辑：读当前索引、文件树、书库、wiki_page_state，算出要动哪些文件、哪些行；
 * 不碰盘、不写库。执行器只认这里的操作，不关心是哪条命令来的。
 *
 * 操作分两段：
 *   · 提交点之前（ops）：都能撤销——建文件夹、建 / 改 / 删页面（带原文）、挪动、SQL（带反向语句）；
 *   · 提交点之后（finish）：收尾，必须幂等，失败下次启动重做——删整个文件夹、删原文文件、删书、左栏手排顺序、
 *     地图坐标、git 提交。
 */

/** 文件或文件夹的一次挪动（文件夹按前缀，`X` 只管 `X` 自己与 `X/…`） */
export interface RelMove {
  from: string;
  to: string;
}

/** 一条 SQL（与服务仓储 executeBatch 同形） */
export interface TxnStatement {
  sql: string;
  params: unknown[];
}

export type WikiOp =
  /** 建文件夹（多级，幂等）；keep = 放一枚 .gitkeep。撤销：空着就删 */
  | { op: 'mkdir'; rel: string; keep?: boolean }
  /** 新建一个文件（页面 / 替身 / 主题原生文档）；已存在且内容不同 → 失败。撤销：内容还是它就删 */
  | { op: 'create'; rel: string; content: string; state?: TxnStatement[] }
  /**
   * 改写一页：盘上必须正是 before（null = 不存在）才写，否则 soft 的跳过、不 soft 的整批失败（撞写）。
   * state 是这一页 wiki_page_state 的语句，只在真写了的时候跑；stateUndo 撤销时把这一行恢复成规划时的样子
   */
  | { op: 'write'; rel: string; before: string | null; after: string; soft?: boolean; state?: TxnStatement[]; stateUndo?: TxnStatement[] }
  /** 删一个 .md 文件（页面、替身）；content 是删前的全文（撤销时建回去） */
  | { op: 'delete'; rel: string; content: string }
  /** 挪文件 / 文件夹；目标已存在失败。撤销：挪回去 */
  | { op: 'move'; from: string; to: string }
  /** 一批 SQL（一个事务）；undo 是撤销时跑的反向语句 */
  | { op: 'sql'; statements: TxnStatement[]; undo?: TxnStatement[] }
  // ── 收尾（提交点之后） ──
  /** 连同里面的一切删掉文件夹 */
  | { op: 'rmdir'; rel: string }
  /** 删一个非 .md 文件（原文 PDF 之类） */
  | { op: 'deleteSource'; rel: string }
  /** 书从库里真删（级联删表、全文检索行、给助手读的文字版） */
  | { op: 'deleteBook'; bookId: string }
  /** 旧分组表删一行（级联删它名下的项目层数据，书退回未归类） */
  | { op: 'deleteTopicRow'; topicId: string }
  /** 左栏手排顺序：挪动改键、删掉的摘掉（`<主题>/.tree-order.json`） */
  | { op: 'treeOrder'; moves: RelMove[]; removed: string[] }
  /** 地图坐标与分组（settings 里三行）：页面节点按挪动改键、删掉的丢掉 */
  | { op: 'mapRemap'; moves: RelMove[]; removed: string[] }
  /** git 提交一次 */
  | { op: 'gitCommit'; message: string };

export interface WikiTxn {
  /** settings 里原样的 wiki 根（wiki_page_state.root 用它） */
  root: string;
  /** 提交点之前的操作 */
  ops: WikiOp[];
  /** 提交点之后的收尾 */
  finish: WikiOp[];
  /** 逻辑上的挪动（变更批次里把 remove + upsert 合成 move、界面跟着换键用） */
  moves: RelMove[];
  /** 删掉的 rel（文件或文件夹） */
  removed: string[];
}

export function emptyTxn(root: string): WikiTxn {
  return { root, ops: [], finish: [], moves: [], removed: [] };
}

export function txnIsEmpty(txn: WikiTxn): boolean {
  return txn.ops.length === 0 && txn.finish.every(op => op.op === 'gitCommit' || op.op === 'treeOrder' || op.op === 'mapRemap');
}

/** 事务里动到的全部路径（索引按它们增量对账；变更批次里不是页面的那些发 entry 变更） */
export function touchedRels(txn: WikiTxn): string[] {
  const out = new Set<string>();
  for (const op of [...txn.ops, ...txn.finish]) {
    switch (op.op) {
      case 'mkdir': case 'create': case 'write': case 'delete': case 'rmdir': case 'deleteSource':
        out.add(op.rel);
        break;
      case 'move':
        out.add(op.from);
        out.add(op.to);
        break;
      default:
        break;
    }
  }
  return [...out];
}

// ── 指纹 ─────────────────────────────────────────────────────────────────────

/** 内容指纹：SHA-256 十六进制（与 wiki_page_state.last_seen_hash、PageMeta.hash 同一算法）。Node 与浏览器都有 crypto.subtle */
export async function hashText(content: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

// ── wiki_page_state（编辑者归属与审查快照；口径同界面 pageAttribution） ──────

/** 一页在 wiki_page_state 里的行 */
export interface PageStateRow {
  rel: string;
  last_seen_hash: string;
  edited_by_user: number;
  edited_by_ai: number;
  review_snapshot: string | null;
  reviewed_at: number | null;
}

/** 用户（或 app 替用户）写了这一页：打「用户」标、指纹推到这一版、审查快照也推到这一版（markUserEdit） */
export async function userEditStatements(root: string, rel: string, content: string, now = Date.now()): Promise<TxnStatement[]> {
  return [{
    sql: `INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at, updated_at)
          VALUES (?, ?, ?, 1, 0, ?, ?, ?)
          ON CONFLICT(root, rel) DO UPDATE SET
            last_seen_hash = excluded.last_seen_hash,
            edited_by_user = 1,
            review_snapshot = excluded.review_snapshot,
            reviewed_at = excluded.reviewed_at,
            updated_at = excluded.updated_at`,
    params: [root, rel, await hashText(content), content, now, now],
  }];
}

/**
 * 助手 / MCP / 中转写了这一页：打「AI」标、指纹推到这一版，审查快照不动（留得下差异供审查）。
 * 与界面对账（reconcile）认出外部改动时写的一样，只是服务写盘时当场就记上。
 */
export async function aiEditStatements(root: string, rel: string, content: string, now = Date.now()): Promise<TxnStatement[]> {
  return [{
    sql: `INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, updated_at)
          VALUES (?, ?, ?, 0, 1, ?)
          ON CONFLICT(root, rel) DO UPDATE SET
            last_seen_hash = excluded.last_seen_hash,
            edited_by_ai = 1,
            updated_at = excluded.updated_at`,
    params: [root, rel, await hashText(content), now],
  }];
}

/**
 * app 替用户改写了一页（改链接）：标位不动；指纹正是改写前那一版的就推到改写后；审查快照用同一个改写过一遍（noteAppRewrite）。
 * 没有行就不写（交给对账）。
 */
export async function appRewriteStatements(
  root: string,
  row: PageStateRow | undefined,
  content: { before: string; after: string },
  rewriteSnapshot: (snapshot: string) => string,
  now = Date.now(),
): Promise<TxnStatement[]> {
  if (!row) return [];
  const hash = row.last_seen_hash === await hashText(content.before) ? await hashText(content.after) : row.last_seen_hash;
  const snapshot = row.review_snapshot === null ? null : rewriteSnapshot(row.review_snapshot);
  if (hash === row.last_seen_hash && snapshot === row.review_snapshot) return [];
  return [{
    sql: 'UPDATE wiki_page_state SET last_seen_hash = ?, review_snapshot = ?, updated_at = ? WHERE root = ? AND rel = ?',
    params: [hash, snapshot, now, root, row.rel],
  }];
}

/** rel 换了位置（文件或文件夹前缀）之后的新 rel；不受影响返回 null */
export function movedRelOf(rel: string, moves: ReadonlyArray<RelMove>): string | null {
  for (const { from, to } of moves) {
    if (rel === from) return to;
    if (rel.startsWith(`${from}/`)) return `${to}${rel.slice(from.length)}`;
  }
  return null;
}

/** 一行原样写回（撤销挪动用） */
export function restoreRowStatement(root: string, row: PageStateRow): TxnStatement {
  return {
    sql: `INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(root, rel) DO UPDATE SET
            last_seen_hash = excluded.last_seen_hash,
            edited_by_user = excluded.edited_by_user,
            edited_by_ai = excluded.edited_by_ai,
            review_snapshot = excluded.review_snapshot,
            reviewed_at = excluded.reviewed_at,
            updated_at = excluded.updated_at`,
    params: [root, row.rel, row.last_seen_hash, row.edited_by_user, row.edited_by_ai, row.review_snapshot, row.reviewed_at, Date.now()],
  };
}

/**
 * 一批纯挪动：旧 rel 的行整行搬到新 rel 下（moveRelStates）。新 rel 上已有行：编辑者标位取并集，其余以搬过来的为准。
 * 返回正向语句与撤销语句（撤销 = 删新行、旧行原样写回；新 rel 上原来有的行也原样写回）。
 */
export function moveStateStatements(
  root: string,
  rows: ReadonlyArray<PageStateRow>,
  moves: ReadonlyArray<RelMove>,
): { statements: TxnStatement[]; undo: TxnStatement[] } {
  const real = moves.filter(move => move.from !== move.to);
  const statements: TxnStatement[] = [];
  const undo: TxnStatement[] = [];
  if (real.length === 0) return { statements, undo };
  const byRel = new Map(rows.map(row => [row.rel, row]));
  const now = Date.now();
  for (const row of rows) {
    const to = movedRelOf(row.rel, real);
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
    const existing = byRel.get(to);
    undo.push(
      existing ? restoreRowStatement(root, existing) : { sql: 'DELETE FROM wiki_page_state WHERE root = ? AND rel = ?', params: [root, to] },
      restoreRowStatement(root, row),
    );
  }
  return { statements, undo };
}

// ── books.rel_path / file_path（原文位置；口径同界面 bookLocationService） ──

/** SQLite 的 substr 按字符（码点）数，JS 的 length 按 UTF-16 码元：emoji 文件夹名两边对不上，统一按码点算 */
function charLength(text: string): number {
  return [...text].length;
}

function underSql(column: string): string {
  return `(${column} = ? OR substr(${column}, 1, ?) = ?)`;
}

function underParams(rel: string): unknown[] {
  const prefix = `${rel}/`;
  return [rel, charLength(prefix), prefix];
}

/** wiki 根下一个 rel 的绝对路径（books.file_path 指着 wiki 里副本时的写法） */
export function wikiAbsPath(root: string, rel: string): string {
  return `${root.replace(/[\\/]+$/, '')}/${rel}`;
}

/**
 * 一批挪动之后，落在里面的原文 rel_path 跟着换前缀；file_path 指着 wiki 里副本的（epub / pdf）同样换，
 * 照片集相册文件夹里的照片（photos.file_path / live_video_path）同理。
 */
export function rekeyBookLocationStatements(moves: ReadonlyArray<RelMove>, root: string): TxnStatement[] {
  return moves
    .filter(move => move.from !== move.to)
    .flatMap(({ from, to }) => {
      const absFrom = wikiAbsPath(root, from);
      const statements: TxnStatement[] = [
        {
          sql: `UPDATE books SET rel_path = ? || substr(rel_path, ?) WHERE ${underSql('rel_path')}`,
          params: [to, charLength(from) + 1, ...underParams(from)],
        },
        {
          sql: `UPDATE books SET file_path = ? || substr(file_path, ?) WHERE ${underSql('file_path')}`,
          params: [wikiAbsPath(root, to), charLength(absFrom) + 1, ...underParams(absFrom)],
        },
      ];
      for (const column of ['file_path', 'live_video_path']) {
        statements.push({
          sql: `UPDATE photos SET ${column} = ? || substr(${column}, ?) WHERE ${underSql(column)}`,
          params: [wikiAbsPath(root, to), charLength(absFrom) + 1, ...underParams(absFrom)],
        });
      }
      return statements;
    });
}

/** 这些文件 / 文件夹被删掉了：落在里面的原文 rel_path 置空（书不删，界面显示「文件不见了」） */
export function clearBookLocationStatements(rels: readonly string[]): TxnStatement[] {
  return rels.map(rel => ({ sql: `UPDATE books SET rel_path = NULL WHERE ${underSql('rel_path')}`, params: underParams(rel) }));
}

/** 撤销一页的归属语句：规划时有行就原样写回，没有就删掉 */
export function restoreStateStatements(root: string, rel: string, row: PageStateRow | undefined): TxnStatement[] {
  return row ? [restoreRowStatement(root, { ...row, rel })] : [{ sql: 'DELETE FROM wiki_page_state WHERE root = ? AND rel = ?', params: [root, rel] }];
}
