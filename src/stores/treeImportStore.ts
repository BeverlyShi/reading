/**
 * treeImportStore — 从 Finder 把文件拖进主题文件树的导入队列。
 *
 * 放在弹窗和页面之外：导入期间切标签、切主题都不打断，回来行上的进度还在。
 * 文件一个一个导（和导入弹窗一样，走 importBook，撞重复按 settleDuplicates 处理）；
 * 一次拖入全部结束、树也刷新过之后，才用 onFinished 报一次结果。
 */

import { create } from 'zustand';
import i18n from '@/i18n';
import type { TreeImportRow } from '@/components/topics/topicTreeModel';
import * as svc from '@/services/bookService';
import { getExtension, importSubDir } from '@/services/fileService';
import { importErrorText } from '@/services/importErrorMessages';
import { scanImportPaths } from '@/services/photoService';
import { refreshWikiViews } from '@/services/sources/bookFolders';
import { settleDuplicates, type DuplicateOutcome } from '@/services/sources/bookRefs';
import { useBookStore } from '@/stores/bookStore';
import type { Book } from '@/types/book';

export interface DroppedFile {
  path: string;
  name: string;
  size: number;
  isDir: boolean;
}

export interface TreeImportSummary {
  imported: Array<{ bookId: string; title: string; rel: string }>;
  failed: Array<{ id: string; name: string }>;
  outcome: DuplicateOutcome;
  /** 拖进来的文件夹里什么都没有 */
  emptyFolders: string[];
}

type OnFinished = (summary: TreeImportSummary) => void;

export interface TreeImportItem extends TreeImportRow {
  root: string;
  path: string;
  batch: number;
  onFinished: OnFinished;
  bookId?: string;
}

interface Batch {
  onFinished: OnFinished;
  /** 还在清点的文件夹数 */
  scans: number;
  imported: TreeImportSummary['imported'];
  outcome: DuplicateOutcome;
  emptyFolders: string[];
}

interface TreeImportState {
  items: TreeImportItem[];
  /** 撞上本主题已有的那本书：那一行闪一下 */
  flashBookId: string | null;
  enqueue: (root: string, dir: string, dropped: readonly DroppedFile[], onFinished: OnFinished) => void;
  /** 取消还没开始的，或移除失败的 */
  remove: (id: string) => void;
  retry: (id: string) => void;
}

/** 导入完的对号留多久 */
const DONE_HOLD_MS = 1600;
const FLASH_MS = 1300;
/** 一批文件很多时，树不要每导一个就刷一次 */
const REFRESH_EVERY_MS = 800;

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'heif', 'bmp', 'tiff', 'svg']);
const MEDIA_EXTS = new Set(['mp4', 'mov', 'm4a', 'mp3', 'wav']);
const TEXT_EXTS = new Set(['md', 'txt', 'html', 'htm']);

function formatOf(name: string): Book['format'] {
  const ext = getExtension(name);
  if (ext === 'pdf' || ext === 'epub') return ext;
  if (IMAGE_EXTS.has(ext)) return 'image';
  if (MEDIA_EXTS.has(ext)) return 'transcript';
  if (TEXT_EXTS.has(ext)) return 'article';
  return 'file';
}

/** 占位行的名字尽量和导入后的标题一样，免得导入完跳位置：文档标题不带扩展名 */
function displayName(name: string): string {
  const ext = getExtension(name);
  return ext === 'pdf' || ext === 'epub' || TEXT_EXTS.has(ext) ? name.slice(0, -(ext.length + 1)) : name;
}

const baseName = (path: string) => path.replace(/\\/g, '/').split('/').filter(Boolean).pop() ?? path;

let idSeq = 0;
let batchSeq = 0;
let pumping = false;
let lastRefresh = 0;
const batches = new Map<number, Batch>();
const settled = new Set<string>();

const newBatch = (onFinished: OnFinished): number => {
  batches.set(++batchSeq, { onFinished, scans: 0, imported: [], outcome: { same: [], moved: [], refs: [] }, emptyFolders: [] });
  return batchSeq;
};

export const useTreeImportStore = create<TreeImportState>((set, get) => {
  const patch = (id: string, change: Partial<TreeImportItem>) => set(state => ({
    items: state.items.map(item => (item.id === id ? { ...item, ...change } : item)),
  }));
  const drop = (ids: readonly string[]) => set(state => ({ items: state.items.filter(item => !ids.includes(item.id)) }));
  const fileItem = (root: string, dir: string, path: string, size: number, batch: number, onFinished: OnFinished): TreeImportItem => {
    const name = baseName(path);
    return { id: `drop-${++idSeq}`, root, dir, path, size, batch, onFinished, name: displayName(name), format: formatOf(name), status: 'queued' };
  };

  const finishBatches = () => {
    for (const [id, batch] of batches) {
      if (batch.scans > 0) continue;
      const own = get().items.filter(item => item.batch === id);
      if (own.some(item => item.status === 'scanning' || item.status === 'queued' || item.status === 'importing')) continue;
      batches.delete(id);
      batch.onFinished({
        imported: batch.imported,
        failed: own.filter(item => item.status === 'failed').map(item => ({ id: item.id, name: item.name })),
        outcome: batch.outcome,
        emptyFolders: batch.emptyFolders,
      });
    }
  };

  /** 刷新树，让导入完的真文件进树；对号留一会儿再撤 */
  const flush = async () => {
    await refreshWikiViews();
    lastRefresh = Date.now();
    for (const item of get().items) {
      if (item.status !== 'done' || settled.has(item.id)) continue;
      settled.add(item.id);
      setTimeout(() => { settled.delete(item.id); drop([item.id]); }, DONE_HOLD_MS);
    }
    finishBatches();
  };

  const flash = (bookId: string) => {
    set({ flashBookId: bookId });
    setTimeout(() => { if (get().flashBookId === bookId) set({ flashBookId: null }); }, FLASH_MS);
  };

  const importOne = async (item: TreeImportItem) => {
    const batch = batches.get(item.batch);
    patch(item.id, { status: 'importing', startedAt: Date.now() });
    try {
      const book = await svc.importBook(
        { type: 'path', path: item.path },
        (id, totalChars) => { useBookStore.getState().patchBook(id, { totalChars }); },
        () => {},
        undefined,
        undefined,
        { destDir: item.dir, quiet: true },
      );
      useBookStore.getState().addImportedBook(book);
      patch(item.id, { status: 'done', rel: book.relPath ?? undefined, bookId: book.id });
      batch?.imported.push({ bookId: book.id, title: book.title, rel: book.relPath ?? '' });
    } catch (err) {
      const existingId = (err as { existingBookId?: string }).existingBookId;
      const existing = existingId ? useBookStore.getState().books.find(book => book.id === existingId) : undefined;
      if (!existing) {
        console.warn('[treeImport] import failed:', item.path, err);
        patch(item.id, { status: 'failed', error: importErrorText(String(err), i18n.t('topics:tree.importError')) });
        return;
      }
      const outcome = await settleDuplicates(item.root, [{ book: existing, destDir: item.dir }]);
      if (batch) {
        batch.outcome.same.push(...outcome.same);
        batch.outcome.moved.push(...outcome.moved);
        batch.outcome.refs.push(...outcome.refs);
      }
      if (outcome.same.length > 0) flash(existing.id);
      drop([item.id]);
    }
  };

  const pump = async () => {
    if (pumping) return;
    pumping = true;
    try {
      for (;;) {
        const next = get().items.find(item => item.status === 'queued');
        if (!next) break;
        await importOne(next);
        const more = get().items.some(item => item.status === 'queued');
        if (!more || Date.now() - lastRefresh > REFRESH_EVERY_MS) await flush();
      }
    } finally {
      pumping = false;
    }
  };

  /** 拖进来的文件夹：清点完换成里面一个个文件，结构照搬 */
  const expandFolders = async (root: string, dir: string, folders: readonly TreeImportItem[], batchId: number, onFinished: OnFinished) => {
    const batch = batches.get(batchId);
    if (batch) batch.scans += 1;
    const placeholderIds = folders.map(item => item.id);
    try {
      const result = await scanImportPaths(folders.map(item => item.path), 'files');
      if (!result) throw new Error('scan unavailable');
      const files = result.plan.categories.flatMap(category => category.files).map(path => {
        const sub = importSubDir(path, result.roots);
        return fileItem(root, sub ? `${dir}/${sub}` : dir, path, 0, batchId, onFinished);
      });
      if (files.length === 0) batch?.emptyFolders.push(...folders.map(item => item.name));
      set(state => ({ items: [...state.items.filter(item => !placeholderIds.includes(item.id)), ...files] }));
    } catch (err) {
      console.warn('[treeImport] scan failed:', err);
      for (const id of placeholderIds) patch(id, { status: 'failed', error: i18n.t('topics:tree.importError') });
    }
    if (batch) batch.scans -= 1;
    finishBatches();
    void pump();
  };

  return {
    items: [],
    flashBookId: null,
    enqueue: (root, dir, dropped, onFinished) => {
      if (dropped.length === 0) return;
      const batch = newBatch(onFinished);
      const items = dropped.map((file): TreeImportItem => (file.isDir
        ? { ...fileItem(root, dir, file.path, 0, batch, onFinished), name: file.name, status: 'scanning', folder: true, format: 'file' }
        : fileItem(root, dir, file.path, file.size, batch, onFinished)));
      set(state => ({ items: [...state.items, ...items] }));
      const folders = items.filter(item => item.folder);
      if (folders.length > 0) void expandFolders(root, dir, folders, batch, onFinished);
      void pump();
    },
    remove: id => {
      const item = get().items.find(other => other.id === id);
      if (!item || item.status === 'importing' || item.status === 'scanning') return;
      drop([id]);
      finishBatches();
    },
    retry: id => {
      const item = get().items.find(other => other.id === id);
      if (!item || item.status !== 'failed') return;
      const batch = newBatch(item.onFinished);
      if (item.folder) {
        const revived: TreeImportItem = { ...item, batch, status: 'scanning', error: undefined };
        set(state => ({ items: state.items.map(other => (other.id === id ? revived : other)) }));
        void expandFolders(item.root, item.dir, [revived], batch, item.onFinished);
        return;
      }
      patch(id, { batch, status: 'queued', error: undefined, startedAt: undefined });
      void pump();
    },
  };
});
