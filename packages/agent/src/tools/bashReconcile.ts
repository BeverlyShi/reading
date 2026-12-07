/**
 * bashReconcile.ts — 内置助手每条 bash 之后的对账（架构 v2 · W2）。
 *
 * bash 的 mv / rm / mkdir / sed -i 直接动盘，不经服务的写入命令。以前靠 app 界面的文件监听在后台收尾（改键、改链接、
 * 主题改名 / 删 / 收养），界面没开就没人做，模型也不知道收尾做了什么。现在命令前后各列一遍 wiki 目录，
 * 有变化就经助手自己的服务端口调 files.reconcile：认挪动、改反链、主题收尾、原文位置在服务里一个事务做完，
 * 结果摘要附在命令结果后面告诉模型。同一批改动随后被界面的监听再报一次，服务只做一次（见 externalReconcile.ReconciledMemory）。
 *
 * 列目录只看名字、类型、大小与修改时间，跳过隐藏目录（.git、.data …）；超过 MAX_ENTRIES 个条目就不列（交给监听）。
 * 没有服务端口（命令行、评测台）或服务没响应：退回只说主题文件夹的变化（topicNote.bashTopicNote）。
 */

import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import type { ResultOf, ServiceOps } from '@reading/core/api';
import { isFolderTopicRel } from '@reading/core/wikiIndex/layout';

import type { Lang } from '../prompt.js';
import { similarTopics } from './topicNote.js';
import type { ServiceClient } from './wikiWriter.js';

export type ReconcileResult = ResultOf<ServiceOps, 'files.reconcile'>;

/** 列目录的上限：再大就不列（几万个文件的 wiki 每条命令都列一遍太慢），交给 app 的文件监听 */
export const MAX_ENTRIES = 20000;

interface Entry {
  dir: boolean;
  size: number;
  mtimeMs: number;
}

/** wiki 目录的一份快照：rel → 类型 / 大小 / 修改时间。读不了、太大返回 null */
export type TreeSnapshot = Map<string, Entry>;

export function snapshotTree(root: string, max = MAX_ENTRIES): TreeSnapshot | null {
  const out: TreeSnapshot = new Map();
  const walk = (dir: string, prefix: string): boolean => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return true;
    }
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const rel = prefix ? `${prefix}/${name}` : name;
      const abs = join(dir, name);
      let st;
      try {
        st = lstatSync(abs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      const isDir = st.isDirectory();
      out.set(rel, { dir: isDir, size: isDir ? 0 : st.size, mtimeMs: isDir ? 0 : st.mtimeMs });
      if (out.size > max) return false;
      if (isDir && !walk(abs, rel)) return false;
    }
    return true;
  };
  try {
    return walk(root, '') ? out : null;
  } catch {
    return null;
  }
}

/** 两份快照之间动过的路径：新增、删掉、内容（大小或修改时间）变了的文件；类型变了的也算 */
export function changedPaths(before: TreeSnapshot, after: TreeSnapshot): string[] {
  const out: string[] = [];
  for (const [rel, prev] of before) {
    const next = after.get(rel);
    if (!next || next.dir !== prev.dir || (!next.dir && (next.size !== prev.size || next.mtimeMs !== prev.mtimeMs))) out.push(rel);
  }
  for (const rel of after.keys()) if (!before.has(rel)) out.push(rel);
  return out;
}

/** 调服务对账；没有端口、服务报错返回 null（调用方退回老的提示） */
export async function reconcileBash(
  client: ServiceClient | null,
  before: TreeSnapshot,
  paths: string[],
): Promise<ReconcileResult | null> {
  if (!client || paths.length === 0) return null;
  const files: string[] = [];
  const dirs: string[] = [];
  for (const [rel, entry] of before) (entry.dir ? dirs : files).push(rel);
  try {
    return await client.call('files.reconcile', { paths, known: { files, dirs } });
  } catch {
    return null;
  }
}

const SHOW = 5;

function list(items: readonly string[], en: boolean, quote: (s: string) => string): string {
  const shown = items.slice(0, SHOW).map(quote).join(en ? ', ' : '、');
  const more = items.length - SHOW;
  if (more <= 0) return shown;
  return en ? `${shown} and ${more} more` : `${shown} 等 ${items.length} 处`;
}

/** 对账结果说给模型听：做好了什么，不用再手动改什么；什么都没做返回空串 */
export function reconcileNote(result: ReconcileResult, topicsBefore: readonly string[], lang: Lang = 'zh'): string {
  const en = lang === 'en';
  const q = (s: string) => (en ? `"${s}"` : `「${s}」`);
  const lines: string[] = [];
  const topicRenames = result.renames.filter(r => isFolderTopicRel(r.from) && isFolderTopicRel(r.to));
  const otherMoves = result.moves.filter(m => !topicRenames.some(r => r.from.split('/')[0] === m.from));

  if (topicRenames.length > 0) {
    const names = topicRenames.map(r => `${q(r.from.split('/')[0])} → ${q(r.to.split('/')[0])}`);
    lines.push(en
      ? `Topic renamed: ${names.join(', ')}. The app already updated 主题介绍.md, the to-dos and the [[links]] that pointed to it; don't edit them.`
      : `主题改了名：${names.join('、')}。主题介绍.md、待办和指向它的 [[链接]] app 已经改好，不用再改。`);
  }
  if (otherMoves.length > 0) {
    const shown = list(otherMoves.map(m => `${m.from} → ${m.to}`), en, s => s);
    lines.push(en
      ? `The app recognised the move${otherMoves.length > 1 ? 's' : ''} ${shown}: page records, source locations and the paths written in other pages followed${result.renames.length > topicRenames.length ? ', and [[links]] to renamed pages were updated' : ''}.`
      : `app 认出了挪动 ${shown}：页面记录、原文位置和别的页里写死的路径都跟着改了${result.renames.length > topicRenames.length ? '，指向改了名的页的 [[链接]] 也改好了' : ''}。`);
  }
  const rewrittenElsewhere = result.rewritten.filter(rel => !result.modifiedPages.includes(rel));
  if (rewrittenElsewhere.length > 0) {
    lines.push(en
      ? `Pages the app rewrote to keep links right: ${list(rewrittenElsewhere, en, s => s)}. Read them again before editing them.`
      : `为了链接不断，app 改写了：${list(rewrittenElsewhere, en, s => s)}。要改这几页先重新读一遍。`);
  }
  if (result.removedTopics.length > 0) {
    lines.push(en
      ? `Topic ${list(result.removedTopics, en, q)} deleted; the app removed its line from 主题介绍.md.`
      : `删掉了主题${list(result.removedTopics, en, q)}：主题介绍.md 里那一行 app 已经去掉。`);
  }
  if (result.newTopics.length > 0) {
    lines.push(en
      ? `New Topic ${list(result.newTopics, en, q)}: the app added its topic page and its line in 主题介绍.md; fill in the intro after the colon.`
      : `新建了主题${list(result.newTopics, en, q)}：主题页和主题介绍.md 里那一行 app 已经补上，冒号后面的简介去补一句。`);
    for (const name of result.newTopics) {
      const near = similarTopics(name, topicsBefore);
      if (near.length === 0) continue;
      lines.push(en
        ? `Existing Topics with names similar to "${name}": ${list(near, en, q)}. If it is the same Topic, move the files there and delete the new folder.`
        : `已有和「${name}」名字相近的主题：${list(near, en, q)}。如果是同一个主题，把文件挪过去、删掉新建的文件夹。`);
    }
  }
  if (result.imports.length > 0) {
    lines.push(en
      ? `New source files the app will import into the library: ${list(result.imports, en, s => s)}.`
      : `新放进来的原文 app 会导入书库：${list(result.imports, en, s => s)}。`);
  }
  if (result.missingBooks.length > 0) {
    const titles = list(result.missingBooks.map(book => book.title), en, s => (en ? `"${s}"` : `《${s}》`));
    lines.push(en
      ? `Source files are gone: ${titles}. They stay in the library without a file; originals aren't kept in git, so they can't be brought back from there. Tell the user if this wasn't intended.`
      : `原文文件不见了：${titles}。书还在书库里但没了文件；原文不进 git，从 git 找不回来。不是有意删的要告诉用户。`);
  }
  return lines.join('\n');
}
