/**
 * 界面跟随助手经服务做的写入（任务 14b）。
 *
 * 主题与页面那四件工具在知识库服务里执行，写完服务按发起方（agent / mcp / relay）发变更批次；主进程认得这些是服务写的盘，
 * 不再当外部改动报给界面（见 core/wiki/watch.serviceWriteRels）。界面据批次自己跟上：
 * - 挪动 / 改名：界面自己记的 rel（固定的主题、存下的标签、最近、开着的标签与导航）换键；页面状态、地图坐标、原文位置、
 *   文件树顺序服务已经在同一个事务里改好（relocate 的 serviceApplied）。
 * - 删除：同上，只摘界面自己记的。
 * - 结构变了（新建、挪、删）刷文件树与全库索引；只是改了页面正文就逐页刷索引。
 * - 改过的页告诉正开着它的编辑器（撞写防护：没有未保存改动就重载，有就出提示条）；待办文件改了重读待办。
 *
 * 9b 把界面索引换成服务索引的镜像之后，索引那一半由镜像接手，这里只剩界面自己的状态。
 */
import type { ApiClient, Change, ChangeMessage } from '@reading/core/api';

/** 经工具写入的发起方（ui 是界面自己写的，watcher / service 另有各自的收尾） */
const TOOL_ORIGINS: ReadonlySet<string> = new Set(['agent', 'mcp', 'relay']);
const WIKI_ENTITIES: ReadonlySet<string> = new Set(['page', 'entry', 'topic']);

let queue: Promise<void> = Promise.resolve();

export function followToolWrites(api: Pick<ApiClient, 'onChange'>): () => void {
  return api.onChange((msg: ChangeMessage) => {
    if (msg.type !== 'changes' || !TOOL_ORIGINS.has(msg.origin)) return;
    const changes = msg.changes.filter(change => WIKI_ENTITIES.has(change.entity));
    if (changes.length === 0) return;
    queue = queue.then(() => applyToolChanges(changes)).catch(e => console.warn('[toolWriteFollower] failed:', e));
  });
}

/** 一个批次里的 wiki 变更交给界面（导出给测试） */
export async function applyToolChanges(changes: readonly Change[]): Promise<void> {
  const { useWikiStore } = await import('@/stores/wikiStore');
  const root = useWikiStore.getState().root;
  if (!root) return;
  const { useWikiIndexStore, refreshWikiPageNow } = await import('@/stores/wikiIndexStore');
  const { rekeyRelState, relocateRemoved } = await import('./relocate');

  const moves: Array<{ from: string; to: string }> = [];
  const removed: string[] = [];
  const pages: string[] = [];
  let structural = false;
  for (const change of changes) {
    if (change.op === 'move') {
      moves.push({ from: change.from, to: change.key });
      if (change.entity === 'page') pages.push(change.key);
    } else if (change.op === 'remove') {
      removed.push(change.key);
    } else if (change.entity === 'page') {
      pages.push(change.key);
      if (!useWikiIndexStore.getState().index.byRel.has(change.key)) structural = true;
    } else {
      // 新建的文件夹、替身、主题
      structural = true;
    }
  }
  if (moves.length > 0 || removed.length > 0) structural = true;

  if (moves.length > 0) await rekeyRelState(root, moves, { serviceApplied: true });
  if (removed.length > 0) await relocateRemoved(root, removed, { serviceApplied: true, refresh: false });
  if (structural) {
    await useWikiStore.getState().refreshTree();
    await useWikiIndexStore.getState().refresh();
  } else {
    for (const rel of pages) await refreshWikiPageNow(root, rel);
  }
  for (const rel of new Set(pages)) useWikiStore.getState().noteExternalWrite(rel);

  const { TODO_FILE_REL } = await import('@/services/todos/todoFile');
  if (changes.some(change => change.key === TODO_FILE_REL)) {
    void (await import('@/stores/todoStore')).useTodoStore.getState().reload();
  }
}
