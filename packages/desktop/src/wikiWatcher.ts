/**
 * electron/wikiWatcher.ts — wiki 目录的文件监听（主题即文件夹 · 批 3）。
 *
 * 只管起停与转发：监听、防抖、忽略项、自写抑制都在 core 的 wiki/watch。界面在新布局的根就绪时调
 * `wiki_watch { root }`（换根再调一次就换着监听，传 null 停掉），变化经 `wiki:changed { root, paths }` 推回去，
 * root 原样是界面传来的那个字符串（界面据此丢掉换根之前的迟到批次）。
 */

import { startWikiWatch, wikiCanonicalRoot, type WikiWatchHandle } from '@reading/core/wiki';
import { registerCommand } from './commands';
import { emit } from './ipc';

let current: { root: string; handle: WikiWatchHandle | null } | null = null;
/** 起停排队：界面连着换两次根时，后一次等前一次的 realpath 回来再动 */
let queue: Promise<void> = Promise.resolve();

function stop(): void {
  current?.handle?.close();
  current = null;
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
    log: message => console.warn(message),
  });
  current = { root, handle };
}

registerCommand('wiki_watch', a => {
  const root = typeof a.root === 'string' && a.root.trim() ? a.root : null;
  queue = queue.then(() => watchRoot(root)).catch(e => console.warn('[wikiWatcher] failed:', e));
  return queue;
});

export function stopWikiWatcher(): void {
  stop();
}
