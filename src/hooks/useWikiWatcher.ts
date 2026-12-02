/**
 * useWikiWatcher — wiki 目录文件监听的 App 级挂载点（主题即文件夹 · 批 3，方案第九节）。
 *
 * 只在新布局（这个根有迁移完成标记）下开：根就绪且标记在 → 请主进程监听这个根（wiki_watch），收 `wiki:changed`；
 * 换根、标记没了、卸载 → 停。迁移写完标记那一刻也会跟着开起来（wikiLayoutFlag 的订阅）。
 * 一批批排队处理（前一批的改键、改链接、主题收尾、导入做完再看下一批）；处理口径见 services/wiki/wikiExternalChanges，
 * 主题与链接收尾的写盘在 services/topics/externalTopicChanges。
 * 窗口聚焦时的全量重读（useWikiIndex / useWikiDocument）照旧留着兜底；监听接上后索引那边降成 5 分钟一次。
 * 主题共享数据（`<主题>/.data/<名>.json`）不进这条队列：重读后直接广播给打开着的模块（services/wiki/topicData）。
 */

import { useEffect, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { invoke, listen } from '@/platform';
import { clearBookLocations, setBookLocation, wikiAbsPath } from '@/services/bookLocationService';
import { isTauri } from '@/services/env';
import {
  adoptExternalTopic,
  finishExternalTopicRemoval,
  finishExternalTopicRename,
  rewriteExternalMoveRefs,
} from '@/services/topics/externalTopicChanges';
import { syncStatusesFromIntro } from '@/services/topics/topicIntroSync';
import { parseTopicDataRel } from '@reading/core/wikiModuleSpec';
import { reloadTopicDataFile } from '@/services/wiki/topicData';
import { createPageAttributionPorts, hashContent } from '@/services/wiki/pageAttribution';
import { rekeyRelState } from '@/services/wiki/relocate';
import {
  applyExternalChanges,
  planExternalChanges,
  type ApplyPorts,
  type ExternalChangeContext,
  type PlanPorts,
} from '@/services/wiki/wikiExternalChanges';
import { topicDirsOfTree } from '@/services/wiki/wikiLayout';
import { isWikiLayoutV2, onWikiLayoutV2Changed } from '@/services/wiki/wikiLayoutFlag';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { commitWiki, listFiles, readFile, statPaths, watchWikiRoot } from '@/services/wiki/wikiService';
import { useBookStore } from '@/stores/bookStore';
import { refreshWikiPageNow, setWikiWatchedRoot, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

interface WikiChangedPayload {
  root: string;
  paths: string[];
  /** 监听断过又接上：paths 是根下现有的一级文件夹，要并上 app 记得的再处理（见 desktop/wikiWatcher.ts） */
  resync?: boolean;
}

/** 对账用：app 记得的一级文件夹（文件树 + 索引里的主题），盘上没了的就会被认成删掉 / 挪走 */
export function knownTopLevelDirs(root: string): string[] {
  const ctx = currentContext(root);
  return [...new Set([...ctx.knownDirs, ...ctx.topicDirs].filter(rel => rel && !rel.includes('/')))];
}

/** 改动发生之前 app 知道的盘面：文件树、索引、书库 */
function currentContext(root: string): ExternalChangeContext {
  const tree = useWikiStore.getState().tree;
  const index = useWikiIndexStore.getState().index;
  const prefix = wikiAbsPath(root, '');
  return {
    knownFiles: new Set([
      ...tree.filter(entry => !entry.isDir).map(entry => entry.relPath),
      ...index.byRel.keys(),
      ...(index.sourceSnapshots?.keys() ?? []),
    ]),
    knownDirs: new Set(tree.filter(entry => entry.isDir).map(entry => entry.relPath)),
    topicDirs: index.topicDirs && index.topicDirs.size > 0 ? index.topicDirs : topicDirsOfTree(tree),
    books: useBookStore.getState().books.map(book => ({
      id: book.id,
      title: book.title,
      format: book.format,
      relPath: book.relPath ?? null,
      fileHash: book.fileHash ?? null,
      mediaRel: book.mediaPath?.startsWith(prefix) ? book.mediaPath.slice(prefix.length) : null,
    })),
  };
}

function planPorts(root: string): PlanPorts {
  const attribution = createPageAttributionPorts();
  return {
    stat: async rels => (await statPaths(root, rels)).map(stat => ({ rel: stat.rel, kind: stat.kind })),
    sha1: async rel => {
      try {
        return await invoke<string>('file_sha1', { path: wikiAbsPath(root, rel) });
      } catch {
        return null;
      }
    },
    pageHash: async rel => {
      const rows = await attribution.select<Array<{ last_seen_hash: string }>>(
        'SELECT last_seen_hash FROM wiki_page_state WHERE root = ? AND rel = ?',
        [root, rel],
      );
      return rows[0]?.last_seen_hash ?? null;
    },
    textHash: async rel => hashContent(await readFile(root, rel)),
    listFiles: dir => listFiles(root, dir),
  };
}

/** 正在自动导入的原文（同一个文件连着报两批时别导两遍） */
const importing = new Set<string>();

function dirOf(rel: string): string {
  const at = rel.lastIndexOf('/');
  return at === -1 ? '' : rel.slice(0, at);
}

/** index = 这批改动之前的索引（改链接按它解析名字；刷新索引之前它一直是这一份） */
function applyPorts(root: string, index: WikiIndex): ApplyPorts {
  return {
    rekey: moves => rekeyRelState(root, moves),
    clearBookLocations: rels => clearBookLocations(rels),
    setBookLocation: (bookId, rel, sha1) => setBookLocation(bookId, rel, sha1),
    refreshTree: () => useWikiStore.getState().refreshTree(),
    refreshIndex: () => useWikiIndexStore.getState().refresh(),
    refreshPage: rel => refreshWikiPageNow(root, rel),
    noteExternalWrite: rel => useWikiStore.getState().noteExternalWrite(rel),
    importInPlace: async rel => {
      if (importing.has(rel)) return;
      importing.add(rel);
      try {
        const [result] = await useBookStore.getState().importBooks(
          [{ type: 'path', path: wikiAbsPath(root, rel) }],
          undefined,
          undefined,
          { destDir: dirOf(rel), inPlaceRel: rel },
        );
        // 已经在库里（同一份内容别处有一本）：不报错，文件留着
        if (result?.error && result.error !== 'DUPLICATE') console.warn('[wikiWatcher] auto import failed:', rel, result.errorMessage);
      } finally {
        importing.delete(rel);
      }
    },
    notifyMissing: titles => {
      toast.warning(titles.length === 1
        ? i18n.t('app:wikiWatch.fileMissing', { title: titles[0] })
        : i18n.t('app:wikiWatch.fileMissingMany', { title: titles[0], total: titles.length, others: titles.length - 1 }));
    },
    rewriteRefs: (moves, renames) => rewriteExternalMoveRefs(root, index, moves, renames),
    finishTopicRename: rename => finishExternalTopicRename(root, index, rename),
    finishTopicRemoval: dir => finishExternalTopicRemoval(root, dir),
    adoptTopic: (dir, hasPage) => adoptExternalTopic(root, dir, hasPage),
    syncIntroStatuses: () => syncStatusesFromIntro(root, index),
    commit: message => commitWiki(root, undefined, message),
  };
}

/** 处理一批（调用方已排好队）。根换了、已经不是新布局就丢掉 */
export async function handleWikiChanges(root: string, paths: readonly string[]): Promise<void> {
  if (paths.length === 0 || !isWikiLayoutV2(root) || useWikiStore.getState().root !== root) return;
  if (!useBookStore.getState().loaded) await useBookStore.getState().loadBooks();
  const index = useWikiIndexStore.getState().index;
  const plan = await planExternalChanges(paths, currentContext(root), planPorts(root));
  if (useWikiStore.getState().root !== root) return;
  await applyExternalChanges(plan, applyPorts(root, index));
}

let queue: Promise<void> = Promise.resolve();

function enqueue(root: string, paths: string[]): void {
  queue = queue
    .then(() => handleWikiChanges(root, paths))
    .catch(e => console.warn('[wikiWatcher] failed to handle changes:', e));
}

export function useWikiWatcher(): void {
  const root = useWikiStore(s => s.root);
  const folderLayout = useSyncExternalStore(onWikiLayoutV2Changed, () => isWikiLayoutV2(root));

  useEffect(() => {
    if (!root || !folderLayout || !isTauri()) return;
    let alive = true;
    let unlisten: (() => void) | null = null;
    void listen<WikiChangedPayload>('wiki:changed', event => {
      if (!alive || event.payload?.root !== root || !Array.isArray(event.payload.paths)) return;
      const data = event.payload.paths.filter(rel => parseTopicDataRel(rel));
      for (const rel of data) void reloadTopicDataFile(root, rel);
      const changed = data.length > 0 ? event.payload.paths.filter(rel => !parseTopicDataRel(rel)) : event.payload.paths;
      const paths = event.payload.resync ? [...new Set([...changed, ...knownTopLevelDirs(root)])] : changed;
      if (paths.length > 0) enqueue(root, paths);
    }).then(off => {
      if (alive) unlisten = off;
      else off();
    });
    // 监听真接上了才告诉索引：切回窗口的整库重读据此降成低频兜底（见 wikiIndexStore 的 onWindowFocus）
    void watchWikiRoot(root)
      .then(watching => { if (alive && watching) setWikiWatchedRoot(root); })
      .catch(e => console.warn('[wikiWatcher] watch failed:', e));
    return () => {
      alive = false;
      setWikiWatchedRoot(null);
      unlisten?.();
      void watchWikiRoot(null).catch(() => {});
    };
  }, [root, folderLayout]);
}
