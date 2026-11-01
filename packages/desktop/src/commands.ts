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
  createAppProject,
  createAppRecord,
  deleteAppProject,
  deleteAppRecord,
  listAppProjects,
  listAppRecords,
  moveAppRecordsPage,
  renameAppProject,
  updateAppRecord,
} from '@reading/core/apps/records';
import {
  deleteBookWithDegrade,
  deleteTopicWithDegrade,
  moveBookToTopic,
  updateChunkContextsBatch,
  writeChapterPhase1,
} from '@reading/core/commands';
import { getApiKey, setApiKey } from '@reading/core/keychain';
import { setUiLanguage, tr } from '@reading/core/uiLang';
import { searchSimilarChunks, writeChunkEmbeddingsBatch } from '@reading/core/vector';
import {
  deleteComponent,
  listComponents,
  restoreComponent,
  saveComponent,
  wikiCommit,
  wikiCreateFile,
  wikiDeleteFile,
  wikiEnsureDir,
  wikiListTree,
  wikiReadFile,
  wikiReadImage,
  wikiSeed,
  wikiWriteFile,
} from '@reading/core/wiki';
import { enqueue, executeBatch, executor } from './db';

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

// ── 内置应用的数据（便签等，见 core apps/records） ─────────────────────────

registerCommand('app_records_list', a => db(() => listAppRecords(executor(), a.input)));
registerCommand('app_record_create', a => db(() => createAppRecord(executor(), a.input)));
registerCommand('app_record_update', a => db(() => updateAppRecord(executor(), a.input)));
registerCommand('app_record_delete', a => db(() => deleteAppRecord(executor(), a.id)));
registerCommand('app_records_move_page', a => db(() => moveAppRecordsPage(executor(), a.input)));
registerCommand('app_projects_list', a => db(() => listAppProjects(executor(), a.appId)));
registerCommand('app_project_create', a => db(() => createAppProject(executor(), a.input)));
registerCommand('app_project_rename', a => db(() => renameAppProject(executor(), a.input)));
registerCommand('app_project_delete', a => db(() => deleteAppProject(executor(), a.id)));

// ── wiki 目录 ────────────────────────────────────────────────────────────

registerCommand('wiki_seed', a => wikiSeed(a.root, a.lang));
registerCommand('wiki_list_tree', a => wikiListTree(a.root));
registerCommand('wiki_read_file', a => wikiReadFile(a.root, a.rel));
registerCommand('wiki_write_file', a => wikiWriteFile(a.root, a.rel, a.content, a.commit));
registerCommand('wiki_commit', a => wikiCommit(a.root, a.rel, a.message));
registerCommand('wiki_ensure_dir', a => wikiEnsureDir(a.root, a.dir));
registerCommand('wiki_create_file', a => wikiCreateFile(a.root, a.rel, a.content));
registerCommand('wiki_delete_file', a => wikiDeleteFile(a.root, a.rel));
registerCommand('wiki_read_image', a => wikiReadImage(a.root, a.rel));
registerCommand('wiki_components_list', a => listComponents(a.root));
registerCommand('wiki_component_save', a => saveComponent(a.root, a.input));
registerCommand('wiki_component_delete', a => deleteComponent(a.root, a.id));
registerCommand('wiki_component_restore', a => restoreComponent(a.root, a.id));
