/**
 * useWikiWatcher — wiki 目录外部改动的 App 级处理点（主题即文件夹 · 批 3，方案第九节）。
 *
 * 文件监听只有知识库服务里那一个（任务 9b 删掉了主进程为界面开的第二个）：服务按页更新索引，并把每批原始路径
 * 经 `wikiFs` 变更推过来（总在这批引起的页面变更之前到）。这里收到后：
 *   · 当场记下「改动之前」的盘面（文件树、索引、书库）——认挪动、改链接都要按改动之前的名字解析；
 *   · 请主进程按自写登记表去掉 app 自己 2 秒内写过的路径（wiki_external_paths），剩下的才是外部改的；
 *   · 一批批排队处理（前一批的改键、改链接、主题收尾、导入做完再看下一批）；处理口径见 services/wiki/wikiExternalChanges，
 *     主题与链接收尾的写盘在 services/topics/externalTopicChanges。
 * 只在新布局（这个根有迁移完成标记）下处理。索引不归这里管（服务自己跟上了），收尾里要「立刻跟上」的调 syncPages / refresh。
 * 主题共享数据（`<主题>/.data/<名>.json`）不进这条队列：重读后直接广播给打开着的模块（services/wiki/topicData）。
 */

import { useEffect } from 'react';
import { toast } from 'sonner';
import i18n from '@/i18n';
import { invoke } from '@/platform';
import { getApi } from '@/services/api';
import { clearBookLocations, setBookLocation, wikiAbsPath } from '@/services/bookLocationService';
import { isDesktop } from '@/services/env';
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
import { isWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { commitWiki, listFiles, readFile, statPaths } from '@/services/wiki/wikiService';
import { useBookStore } from '@/stores/bookStore';
import { refreshWikiPageNow, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';

/** 对账用：app 记得的一级文件夹（文件树 + 索引里的主题），盘上没了的就会被认成删掉 / 挪走 */
export function knownTopLevelDirs(root: string, ctx: ExternalChangeContext = currentContext(root)): string[] {
  return [...new Set([...ctx.knownDirs, ...ctx.topicDirs].filter(rel => rel && !rel.includes('/')))];
}

/** 改动发生之前 app 知道的盘面：文件树、索引、书库 */
export function currentContext(root: string): ExternalChangeContext {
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
    // 服务的监听早已按页跟上；这里只是收尾改写过的页「立刻」对一遍，不等防抖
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

/**
 * 处理一批（调用方已排好队）。根换了、已经不是新布局就丢掉。
 * before = 收到这批时（服务应用它之前）记下的盘面与索引；不给就取现在的（测试、手动调）
 */
export async function handleWikiChanges(
  root: string,
  paths: readonly string[],
  before?: { context: ExternalChangeContext; index: WikiIndex },
): Promise<void> {
  if (paths.length === 0 || !isWikiLayoutV2(root) || useWikiStore.getState().root !== root) return;
  if (!useBookStore.getState().loaded) await useBookStore.getState().loadBooks();
  const index = before?.index ?? useWikiIndexStore.getState().index;
  const context = before?.context ?? currentContext(root);
  const plan = await planExternalChanges(paths, context, planPorts(root));
  if (useWikiStore.getState().root !== root) return;
  await applyExternalChanges(plan, applyPorts(root, index));
}

let queue: Promise<void> = Promise.resolve();

/** app 自己 2 秒内写过的路径去掉（自写登记在主进程）；问不到就当全是外部的 */
async function externalOnly(root: string, paths: string[]): Promise<string[]> {
  if (!isDesktop()) return paths;
  try {
    const kept = await invoke<string[] | null>('wiki_external_paths', { root, paths });
    return Array.isArray(kept) ? kept : paths;
  } catch {
    return paths;
  }
}

/**
 * 服务推来一批原始路径（wikiFs 变更）。要在收到的这一拍同步记下「改动之前」的盘面：
 * 紧跟着到的页面批次会把索引改成改动之后的样子。
 */
export function receiveWikiPaths(root: string, raw: readonly string[], resync: boolean): void {
  if (useWikiStore.getState().root !== root || !isWikiLayoutV2(root)) return;
  const before = { context: currentContext(root), index: useWikiIndexStore.getState().index };
  const filtered = externalOnly(root, [...raw]);
  queue = queue
    .then(async () => {
      const external = await filtered;
      const data = external.filter(rel => parseTopicDataRel(rel));
      for (const rel of data) void reloadTopicDataFile(root, rel);
      const changed = data.length > 0 ? external.filter(rel => !parseTopicDataRel(rel)) : external;
      const paths = resync ? [...new Set([...changed, ...knownTopLevelDirs(root, before.context)])] : changed;
      if (paths.length > 0) await handleWikiChanges(root, paths, before);
    })
    .catch(e => console.warn('[wikiWatcher] failed to handle changes:', e));
}

/**
 * App 级挂一次：订阅服务推来的 wikiFs 变更；wiki 根被别处改了（助手 / 外部客户端调 system.setWikiRoot）时，
 * 界面的根跟着换（重读设置、重列树；索引由 useWikiIndexLoader 跟着拉新根的快照）。
 */
export function useWikiWatcher(): void {
  useEffect(() => {
    if (!isDesktop()) return;
    return getApi().onChange(msg => {
      if (msg.type !== 'changes') return;
      for (const change of msg.changes) {
        if (change.entity === 'wikiFs') receiveWikiPaths(change.key, change.paths, change.resync);
        else if (change.entity === 'setting' && change.key === 'wiki_root') {
          const next = change.op === 'upsert' && typeof change.value === 'string' && change.value ? change.value : null;
          if (next !== useWikiStore.getState().root) void useWikiStore.getState().loadRoot();
        }
      }
    });
  }, []);
}
