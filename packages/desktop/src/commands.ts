/**
 * electron/commands.ts — 原 Tauri 命令在 Electron 主进程里的实现，命令名和参数原样沿用
 * （界面经平台层 invoke(cmd, args) 调过来）。数据类命令直接用 packages/core 里已搬好的实现，
 * 一律排进数据库队列。
 */

import {
  backfillChunkFts,
  searchChunksFts,
} from '@reading/core/fts';
import {
  deleteBookWithDegrade,
  deleteTopicWithDegrade,
  moveBookToTopic,
  updateChunkContextsBatch,
  writeChapterPhase1,
} from '@reading/core/commands';
import { getApiKey, setApiKey } from '@reading/core/keychain';
import { OCR_AUTO_MAX_PAGES, ocrBookPagesStatements, ocrLimitReason, ocrPdfFile, pdfFileSize } from '@reading/core/deepseek/pdfOcr';
import { bookTextSourceFromDb, type ScannedPdfOcr } from '@reading/core/tools/bookText';
import { isUiEn, setUiLanguage, tr } from '@reading/core/uiLang';
import { searchSimilarChunks, writeChunkEmbeddingsBatch } from '@reading/core/vector';
import {
  deleteComponent,
  listBookTextIds,
  listComponents,
  refreshBookText,
  removeBookText,
  restoreComponent,
  saveComponent,
  wikiCommit,
  wikiCopyIn,
  wikiCreateFile,
  wikiDeleteFile,
  wikiDeleteSourceFile,
  wikiEnsureDir,
  wikiEnsureGitignore,
  wikiListDir,
  wikiListFiles,
  wikiListTree,
  wikiMove,
  wikiReadFile,
  wikiReadImage,
  wikiRemoveDir,
  wikiSeed,
  wikiStatPaths,
  wikiWriteFile,
} from '@reading/core/wiki';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { backupDatabase, enqueue, executeBatch, executor } from './db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Args = Record<string, any>;
export type CommandHandler = (args: Args) => unknown | Promise<unknown>;

const commands = new Map<string, CommandHandler>();

export function registerCommand(name: string, handler: CommandHandler): void {
  commands.set(name, handler);
}

export async function runCommand(name: string, args: Args = {}): Promise<unknown> {
  const handler = commands.get(name);
  if (!handler) {
    throw new Error(tr(`Electron 版还不支持这个操作（${name}）`, `Not supported in the Electron build yet (${name})`));
  }
  return handler(args);
}

/** 走数据库队列的命令 */
function db<T>(fn: () => Promise<T>): Promise<T> {
  return enqueue(fn);
}

// ── 钥匙串、界面语言 ─────────────────────────────────────────────────────

registerCommand('get_api_key', a => getApiKey(a.provider));
registerCommand('set_api_key', a => setApiKey(a.provider, a.key ?? ''));
registerCommand('set_ui_language', a => setUiLanguage(a.lang));

// ── 数据 ─────────────────────────────────────────────────────────────────

registerCommand('db_execute_batch', a => db(() => executeBatch(a.statements ?? [])));
// 整理成主题文件夹之前备份一份主库（返回备份文件的绝对路径）
registerCommand('db_backup', () => db(() => backupDatabase()));
registerCommand('write_chapter_phase1', a =>
  db(() => writeChapterPhase1(executor(), a.chapterChunk, a.paragraphChunks ?? [], a.sentences ?? [])),
);
registerCommand('write_chunk_embeddings_batch', a => db(() => writeChunkEmbeddingsBatch(executor(), a.embeddings ?? [])));
registerCommand('search_similar_chunks', a =>
  db(() =>
    searchSimilarChunks(executor(), {
      bookId: a.bookId,
      queryEmbedding: a.queryEmbedding,
      topK: a.topK,
      chapterChunkIds: a.chapterChunkIds ?? null,
    }),
  ),
);
registerCommand('search_chunks_fts', a =>
  db(() =>
    searchChunksFts(executor(), {
      bookId: a.bookId,
      query: a.query,
      topK: a.topK,
      chapterChunkIds: a.chapterChunkIds ?? null,
    }),
  ),
);
registerCommand('backfill_chunk_fts', a => db(() => backfillChunkFts(executor(), a.bookId)));
registerCommand('update_chunk_contexts_batch', a => db(() => updateChunkContextsBatch(executor(), a.items ?? [])));
registerCommand('delete_book_with_degrade', a => db(() => deleteBookWithDegrade(executor(), a.input.bookId)));
registerCommand('delete_topic_with_degrade', a => db(() => deleteTopicWithDegrade(executor(), a.topicId)));
registerCommand('move_book_to_topic', a =>
  db(() => moveBookToTopic(executor(), a.input.bookId, a.input.topicId ?? null, a.input.source)),
);

// ── wiki 目录 ────────────────────────────────────────────────────────────

registerCommand('wiki_seed', a => wikiSeed(a.root, a.lang, a.layout ?? null));
registerCommand('wiki_list_tree', a => wikiListTree(a.root));
registerCommand('wiki_read_file', a => wikiReadFile(a.root, a.rel));
registerCommand('wiki_write_file', a => wikiWriteFile(a.root, a.rel, a.content, a.commit));
registerCommand('wiki_commit', a => wikiCommit(a.root, a.rel, a.message));
registerCommand('wiki_ensure_dir', a => wikiEnsureDir(a.root, a.dir, a.keep ?? null));
registerCommand('wiki_remove_dir', a => wikiRemoveDir(a.root, a.dir, a.recursive ?? null));
registerCommand('wiki_create_file', a => wikiCreateFile(a.root, a.rel, a.content, { background: !!a.background }));
registerCommand('wiki_delete_file', a => wikiDeleteFile(a.root, a.rel));
registerCommand('wiki_read_image', a => wikiReadImage(a.root, a.rel));
registerCommand('wiki_move', a => wikiMove(a.root, a.from, a.to));
registerCommand('wiki_ensure_gitignore', a => wikiEnsureGitignore(a.root));
registerCommand('wiki_copy_in', a => wikiCopyIn(a.root, a.srcAbsPath, a.destRel));
registerCommand('wiki_delete_source_file', a => wikiDeleteSourceFile(a.root, a.rel));
// 文件监听报上来的路径现在在不在、是文件还是文件夹（原文二进制不在列树里）
registerCommand('wiki_stat_paths', a => wikiStatPaths(a.root, Array.isArray(a.rels) ? a.rels.map(String) : []));
registerCommand('wiki_list_files', a => wikiListFiles(a.root, a.dir));
// 一个目录里的全部文件与文件夹（不只 .md，带大小与修改时间）：助手按路径列主题里有什么
registerCommand('wiki_list_dir', a => wikiListDir(a.root, String(a.dir ?? ''), { recursive: !!a.recursive }));
// 导入前给本地原文算内容指纹（与 books.file_hash 比查重：复制进 wiki 后 file_path 指向副本，按路径查不出来）
registerCommand('file_sha1', async a => {
  const file = String(a.path ?? '');
  if (!path.isAbsolute(file)) throw new Error(tr(`不是绝对路径：${file}`, `Not an absolute path: ${file}`));
  const hash = createHash('sha1');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
});
registerCommand('wiki_components_list', a => listComponents(a.root));
registerCommand('wiki_component_save', a => saveComponent(a.root, a.input));
registerCommand('wiki_component_delete', a => deleteComponent(a.root, a.id));
registerCommand('wiki_component_restore', a => restoreComponent(a.root, a.id));
/** 导入时的后台识字同时最多跑几份（DeepSeek 每个账号同时最多 15 个识字，给助手和别的设备留着） */
const IMPORT_OCR_CONCURRENCY = 2;
let ocrRunning = 0;
const ocrWaiting: Array<() => void> = [];

async function withOcrSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (ocrRunning >= IMPORT_OCR_CONCURRENCY) await new Promise<void>(resolve => ocrWaiting.push(resolve));
  ocrRunning++;
  try {
    return await fn();
  } finally {
    ocrRunning--;
    ocrWaiting.shift()?.();
  }
}

/**
 * 导入扫描版 PDF 后的识字：≤ OCR_AUTO_MAX_PAGES 页才识，Key 读钥匙串（没有就跳过），识出来的回写 book_pages。
 * 一律尽力而为：识不了、失败只记日志，不生成文字版
 */
function importOcr(root: string): ScannedPdfOcr {
  return async (book, pages) => {
    if (pages.length > OCR_AUTO_MAX_PAGES || !book.relPath) return null;
    try {
      const apiKey = getApiKey('deepseek');
      if (!apiKey) return null;
      const lang = isUiEn() ? 'en' : 'zh';
      const file = path.join(root, ...book.relPath.split('/'));
      const limit = ocrLimitReason(book.title, pages.length, await pdfFileSize(file), lang);
      if (limit) {
        console.warn('[bookOcr]', book.id, limit);
        return null;
      }
      const result = await withOcrSlot(() => ocrPdfFile(file, { apiKey, lang }));
      if (result.some(page => page.text.trim())) await db(() => executeBatch(ocrBookPagesStatements(book.id, pages, result)));
      return result;
    } catch (err) {
      console.warn('[bookOcr]', book.id, err);
      return null;
    }
  };
}

// PDF / EPUB / 转写稿的文字版（.reading/texts/<id>.md）：取数一条条排进数据库队列，写盘不占队列。
// EPUB 的章节由界面从文件现解析后带过来（chapters），其余格式查库。
// ocr：导入时才带（界面只在导入 PDF 后传），扫描版在这里识字；存量补齐、逐页补抽之后的刷新不带，扫描版照旧跳过
registerCommand('book_text_refresh', a =>
  refreshBookText(
    a.root,
    bookTextSourceFromDb({ select: <T>(sql: string, params?: unknown[]) => db(() => executor().select<T>(sql, params)) }),
    String(a.bookId ?? ''),
    {
      lang: isUiEn() ? 'en' : 'zh',
      ...(Array.isArray(a.chapters) ? { chapters: a.chapters } : {}),
      ...(a.ocr === true ? { ocr: importOcr(String(a.root)) } : {}),
    },
  ),
);
registerCommand('book_text_remove', a => removeBookText(a.root, String(a.bookId ?? '')));
registerCommand('book_text_list', a => listBookTextIds(a.root));
