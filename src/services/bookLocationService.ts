/**
 * bookLocationService — 原文文件在 wiki 里的位置（主题即文件夹 · 批 1，迁移 v110）
 *
 * book_id 是身份，`books.rel_path` / `books.file_hash` 只记位置：原文文件相对 wiki 根的路径与内容指纹。
 * 单独成一个轻模块（不进 bookService）：wiki 索引要按它推「主题里有哪些原文」，不该为此拖进解析器那一大串依赖。
 * 位置一变就广播（onBookLocationsChanged），wiki 索引据此换一份位置重新装配（不重读盘）。
 *
 * 非桌面环境下读空写空。
 */

import { executeBatchAtomic, getDb, type BatchStatement } from '@/services/db';
import { isDesktop } from '@/services/env';

type Listener = () => void;
const listeners = new Set<Listener>();

/** 订阅「原文位置变了」；返回退订函数 */
export function onBookLocationsChanged(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** 广播「原文位置变了」：导入、删除、挪动原文之后调（本模块自己写位置时已经调过） */
export function notifyBookLocationsChanged(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (e) {
      console.warn('[bookLocations] listener failed:', e);
    }
  }
}

/** 全部已落盘原文的位置：书 id → rel_path（rel_path 为空的不在里面） */
export async function getBookLocations(): Promise<Map<string, string>> {
  if (!isDesktop()) return new Map();
  const db = await getDb();
  const rows = await db.select<Array<{ id: string; rel_path: string }>>(
    "SELECT id, rel_path FROM books WHERE rel_path IS NOT NULL AND rel_path != ''",
  );
  return new Map(rows.map(row => [row.id, row.rel_path]));
}

/** 记一本书的位置（导入 / 迁移落盘后）。relPath 为 null = 文件不见了（书留在库里） */
export async function setBookLocation(bookId: string, relPath: string | null, fileHash: string | null): Promise<void> {
  if (!isDesktop()) return;
  const db = await getDb();
  await db.execute('UPDATE books SET rel_path = ?, file_hash = ? WHERE id = ?', [relPath, fileHash, bookId]);
  notifyBookLocationsChanged();
}

/** wiki 根下一个 rel 的绝对路径（原文副本写进 books.file_path 用；挪动时按同一口径改前缀） */
export function wikiAbsPath(root: string, rel: string): string {
  return `${root.replace(/[\\/]+$/, '')}/${rel}`;
}

/** 记一本书的文件路径（epub / pdf 落进 wiki 后指向副本，现有阅读器按它读文件） */
export async function setBookFilePath(bookId: string, absPath: string): Promise<void> {
  if (!isDesktop()) return;
  const db = await getDb();
  await db.execute('UPDATE books SET file_path = ? WHERE id = ?', [absPath, bookId]);
}

/** 匹配「这个 rel 本身，或它底下的一切」：文件按全等，文件夹按 `前缀/` */
function underSql(column: string): string {
  return `(${column} = ? OR substr(${column}, 1, ?) = ?)`;
}

/** SQLite 的 substr 按字符（码点）数，JS 的 length 按 UTF-16 码元：emoji 文件夹名两边对不上，统一按码点算 */
function charLength(text: string): number {
  return [...text].length;
}

function underParams(rel: string): unknown[] {
  const prefix = `${rel}/`;
  return [rel, charLength(prefix), prefix];
}

/**
 * 一批挪动（文件或文件夹，文件夹按前缀）之后，落在里面的原文 rel_path 跟着换前缀。
 * 给了 root：file_path 指着 wiki 里副本的（epub / pdf 落盘后）同样换前缀，阅读器照旧按 file_path 读得到；
 * 照片集相册文件夹里的照片（photos.file_path / live_video_path）同理；
 * 指着别处的（网址、本地 txt、订阅查重键）不受影响。
 */
export function rekeyBookLocationStatements(moves: ReadonlyArray<{ from: string; to: string }>, root?: string): BatchStatement[] {
  return moves
    .filter(move => move.from !== move.to)
    .flatMap(({ from, to }) => {
      const statements: BatchStatement[] = [{
        sql: `UPDATE books SET rel_path = ? || substr(rel_path, ?) WHERE ${underSql('rel_path')}`,
        params: [to, charLength(from) + 1, ...underParams(from)],
      }];
      if (root) {
        const absFrom = wikiAbsPath(root, from);
        statements.push({
          sql: `UPDATE books SET file_path = ? || substr(file_path, ?) WHERE ${underSql('file_path')}`,
          params: [wikiAbsPath(root, to), charLength(absFrom) + 1, ...underParams(absFrom)],
        });
        // 照片集的相册文件夹被挪：里面的正片与 Live Photo 的 mov 跟着换前缀（缩略图在数据目录，不受影响）
        for (const column of ['file_path', 'live_video_path']) {
          statements.push({
            sql: `UPDATE photos SET ${column} = ? || substr(${column}, ?) WHERE ${underSql(column)}`,
            params: [wikiAbsPath(root, to), charLength(absFrom) + 1, ...underParams(absFrom)],
          });
        }
      }
      return statements;
    });
}

export async function rekeyBookLocations(moves: ReadonlyArray<{ from: string; to: string }>, root?: string): Promise<void> {
  const statements = rekeyBookLocationStatements(moves, root);
  if (!isDesktop() || statements.length === 0) return;
  await executeBatchAtomic(statements);
  notifyBookLocationsChanged();
}

/** 这些文件 / 文件夹被删掉了：落在里面的原文 rel_path 置空（书不删，界面显示「文件不见了」） */
export function clearBookLocationStatements(rels: readonly string[]): BatchStatement[] {
  return rels.map(rel => ({
    sql: `UPDATE books SET rel_path = NULL WHERE ${underSql('rel_path')}`,
    params: underParams(rel),
  }));
}

export async function clearBookLocations(rels: readonly string[]): Promise<void> {
  const statements = clearBookLocationStatements(rels);
  if (!isDesktop() || statements.length === 0) return;
  await executeBatchAtomic(statements);
  notifyBookLocationsChanged();
}
