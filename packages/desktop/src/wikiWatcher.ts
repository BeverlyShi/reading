/**
 * electron/wikiWatcher.ts — wiki 目录的文件监听（主题即文件夹 · 批 3）。
 *
 * 只管起停与转发：监听、防抖、忽略项、自写抑制都在 core 的 wiki/watch。界面在新布局的根就绪时调
 * `wiki_watch { root }`（换根再调一次就换着监听，传 null 停掉），变化经 `wiki:changed { root, paths }` 推回去，
 * root 原样是界面传来的那个字符串（界面据此丢掉换根之前的迟到批次）。
 * 监听断过又接上（core 那层会重试）时推一批 `resync: true`：paths 是根下现有的一级文件夹，界面再并上它记得的，
 * 交给同一套外部改动处理，断开期间删掉 / 新建 / 改名的主题都能补上收尾。
 */

import fs from 'node:fs/promises';


import path from 'node:path';
import { noteSelfWrite, serviceWriteRels, startWikiWatch, wikiCanonicalRoot, type WikiWatchHandle } from '@reading/core/wiki';
import { registerCommand } from './commands';
import { emit } from './ipc';
import { serviceClient } from './serviceHost';

let current: { root: string; rootC: string; handle: WikiWatchHandle | null } | null = null;

/**
 * 知识库服务写的盘（任务 14：编辑器自动保存、写入命令）在这个进程的监听看来是外部改动。服务每写完一批就推变更批次，
 * 这里把批次里动过的路径登记成自写，监听在防抖结束时再比一次、丢掉它们（core/wiki/watch 的 flush）。
 * 界面要的变化由服务的批次给，不再经监听绕一圈。
 */
let unsubscribeService: (() => void) | null = null;
function followServiceWrites(): void {
  if (unsubscribeService) return;
  unsubscribeService = serviceClient().onChange(msg => {
    if (msg.type !== 'changes' || !current) return;
    for (const { rel, prefix } of serviceWriteRels(msg)) noteSelfWrite(path.join(current.rootC, ...rel.split('/')), { prefix });
  });
}
/** 起停排队：界面连着换两次根时，后一次等前一次的 realpath 回来再动 */
let queue: Promise<void> = Promise.resolve();

function stop(): void {
  current?.handle?.close();
  current = null;
}

/** 根下现有的一级文件夹（隐藏的不算）：对账用 */
async function topLevelDirs(rootC: string): Promise<string[]> {
  const entries = await fs.readdir(rootC, { withFileTypes: true });
  return entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(entry => entry.name.normalize('NFC'));
}

async function watchRoot(root: string | null): Promise<void> {
  if (current?.root === root && root !== null) return;
  stop();
  if (!root) return;
  let rootC: string;
  try {
    rootC = await wikiCanonicalRoot(root);
  } catch (e) {
    console.warn('[wikiWatcher] root unavailable, not watching:', e instanceof Error ? e.message : e);
    return;
  }
  const handle = startWikiWatch(rootC, {
    onChange: paths => emit('wiki:changed', { root, paths }),
    onResync: () => {
      void topLevelDirs(rootC)
        .then(paths => emit('wiki:changed', { root, paths, resync: true }))
        .catch(e => console.warn('[wikiWatcher] resync failed:', e instanceof Error ? e.message : e));
    },
    log: message => console.warn(message),
  });
  current = { root, rootC, handle };
  followServiceWrites();
}

registerCommand('wiki_watch', a => {
  const root = typeof a.root === 'string' && a.root.trim() ? a.root : null;
  queue = queue.then(() => watchRoot(root)).catch(e => console.warn('[wikiWatcher] failed:', e));
  // 回报这个根是不是真的监听上了（根不可读时 watchRoot 只记日志不抛）：界面据此决定切回窗口要不要整库重读
  return queue.then(() => root !== null && current?.root === root);
});

export function stopWikiWatcher(): void {
  stop();
  unsubscribeService?.();
  unsubscribeService = null;
}
