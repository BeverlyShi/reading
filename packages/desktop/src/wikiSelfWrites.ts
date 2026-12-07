/**
 * electron/wikiSelfWrites.ts — 外部改动的「自写」过滤（任务 9b）。
 *
 * wiki 目录的文件监听只剩知识库服务里那一个（core/service/node/wikiIndex.ts）：它按页更新索引，并把每批原始路径
 * 经 `wikiFs` 变更推给界面，界面据此跑外部改动的收尾（认挪动、导入放进来的原文、主题改名收尾……）。
 * 自写登记表却在主进程：app 的写盘命令（界面经 IPC 调来的、MCP 中转调来的）都在这里跑、在这里登记（core wiki/watch）。
 * 所以界面收到一批路径后调 `wiki_external_paths { root, paths }`，这里按登记表去掉 app 自己 2 秒内写过的，
 * 剩下的才是外部改的。监听防抖 300ms，路径到界面时登记还没过期。
 */

import path from 'node:path';

import { isSelfWrite, wikiCanonicalRoot } from '@reading/core/wiki';
import { registerCommand } from './commands';

/** realpath 过的根（自写登记表按它记路径），同一个根只解析一次 */
const canonical = new Map<string, Promise<string>>();

function canonicalRoot(root: string): Promise<string> {
  let hit = canonical.get(root);
  if (!hit) {
    hit = wikiCanonicalRoot(root);
    hit.catch(() => canonical.delete(root));
    canonical.set(root, hit);
  }
  return hit;
}

registerCommand('wiki_external_paths', async a => {
  const root = typeof a.root === 'string' && a.root.trim() ? a.root : null;
  const paths = Array.isArray(a.paths) ? a.paths.filter((p): p is string => typeof p === 'string') : [];
  if (!root || paths.length === 0) return [];
  let rootC: string;
  try {
    rootC = await canonicalRoot(root);
  } catch {
    return paths;
  }
  const now = Date.now();
  return paths.filter(rel => !isSelfWrite(path.join(rootC, rel), now));
});
