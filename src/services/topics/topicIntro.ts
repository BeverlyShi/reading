/**
 * topicIntro — wiki 根的「主题介绍.md」（订阅信息速递 · 批 0）。
 *
 * 一份文档写全部研究主题的简介与研究状态，一个主题一行 Markdown 列表：
 *
 *   - [[美债]]（研究中）：研究什么问题、关注什么、不关注什么
 *
 * 括号里是研究状态，写界面叫法（待研究 / 研究中 / 阶段完成，英文界面也写中文：这是落盘数据）；老格式没有括号，
 * 读的时候当「这一行没写状态」。给外部 agent 对照「订阅里的新内容和用户研究的哪个问题有关」用，内置助手也靠改这一行
 * 改主题的状态与简介。与 `待办.md` 同类：根目录 md 不进索引、不进地图与搜索（见 wikiIndex.pageTypeOf）。
 *
 * 同步：新建主题在末尾补一行（简介来自新建弹窗 / manage_topics create 的 intro，状态是新主题的状态）；app 里改状态
 * 改这一行的括号（syncTopicIntroStatuses）；这份文件被改了，状态反过来同步到主题页页头（topicIntroSync）；改名靠
 * renameTopic 改链接（这份文件不在索引里，反链里没有它，由 renameTopic 单独改一遍）；删主题删掉那一行。
 * 简介是用户写的，这里不改写。写盘按模块内队列串行，免得新建与删除并发时互相覆盖。
 */

import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { createFile, listTree, readFile, writeFile } from '@/services/wiki/wikiService';

/** 主题介绍在 wiki 根下的 rel */
export { TOPIC_INTRO_REL } from '@reading/core/wikiIndex/topicIntro';
import { TOPIC_INTRO_REL } from '@reading/core/wikiIndex/topicIntro';

export {
  INTRO_STATUS_LABEL, introEntries, introLine, introOf, introTitles, normalizeIntro, parseIntroStatus, type IntroEntry,
} from '@reading/core/wikiIndex/topicIntro';
import {
  introEol, introTitles, scanIntroLines, splitIntroLine,
} from '@reading/core/wikiIndex/topicIntro';

export {
  TOPIC_INTRO_HEADER, appendIntro, setIntroStatuses, upgradeIntroText, removeIntros, type RemovedIntro,
} from '@reading/core/wikiIndex/topicIntro';
import { appendIntro, removeIntros, setIntroStatuses, type RemovedIntro } from '@reading/core/wikiIndex/topicIntro';

/**
 * 同一个主题写了好几行时，去掉简介空着的那几行（同主题另有写了简介的行才去；都空着留第一行）。
 * 来由：助手建主题文件夹后 app 先补了一行空简介，助手随后又补一行带简介的，两行同名。
 * 两行都写了简介的不动（都是人写的内容）。没有要去的原样返回。
 */
export function dropEmptyDuplicateIntros(text: string): string {
  const rows = scanIntroLines(text);
  const lines = new Map<string, Array<{ index: number; empty: boolean }>>();
  rows.forEach((row, index) => {
    if (row.title === null) return;
    const parts = splitIntroLine(row.line);
    const list = lines.get(row.title) ?? [];
    list.push({ index, empty: !parts?.intro });
    lines.set(row.title, list);
  });
  const drop = new Set<number>();
  for (const list of lines.values()) {
    if (list.length < 2) continue;
    const keep = list.find(item => !item.empty) ?? list[0];
    for (const item of list) if (item !== keep && item.empty) drop.add(item.index);
  }
  if (drop.size === 0) return text;
  return rows.filter((_, index) => !drop.has(index)).map(row => row.line).join(introEol(text));
}

/** 把删掉的行插回原位（已经又有这个主题的行就跳过） */
export function restoreIntros(text: string, removed: RemovedIntro[]): string {
  const eol = introEol(text);
  const lines = text.split(/\r?\n/);
  const present = new Set(introTitles(text));
  for (const item of [...removed].sort((a, b) => a.index - b.index)) {
    if (present.has(item.title)) continue;
    lines.splice(Math.min(item.index, lines.length), 0, item.line);
    present.add(item.title);
  }
  return lines.join(eol);
}

// ── 读写盘 ──────────────────────────────────────────────────────────────────

let tail: Promise<unknown> = Promise.resolve();

function enqueue<T>(job: () => Promise<T>): Promise<T> {
  const run = tail.then(job);
  tail = run.catch(() => { /* 失败由调用方处理，队列照常往下走 */ });
  return run;
}

/** 读盘：文件不存在返回 null；读失败（文件在但读不出）抛错 */
export async function readTopicIntro(root: string): Promise<string | null> {
  try {
    return await readFile(root, TOPIC_INTRO_REL);
  } catch (e) {
    const tree = await listTree(root).catch(() => null);
    if (!tree || tree.some(entry => entry.relPath === TOPIC_INTRO_REL)) throw e;
    return null;
  }
}

async function writeIntro(root: string, before: string | null, after: string): Promise<void> {
  if (before === null) await createFile(root, TOPIC_INTRO_REL, after);
  else await writeFile(root, TOPIC_INTRO_REL, after);
}

/** 新建主题后补一行（已有这个主题的行不动） */
export function addTopicIntro(root: string, title: string, intro: string, status?: QuestionStatus): Promise<void> {
  return enqueue(async () => {
    const before = await readTopicIntro(root);
    const after = appendIntro(before, title, intro, status);
    if (after !== before) await writeIntro(root, before, after);
  });
}

/** app 里改了这些主题的状态：改那一行的括号，没有这一行就补一行 */
export function syncTopicIntroStatuses(root: string, items: ReadonlyArray<{ title: string; status: QuestionStatus }>): Promise<void> {
  if (!items.length) return Promise.resolve();
  return enqueue(async () => {
    const before = await readTopicIntro(root);
    const after = setIntroStatuses(before, items);
    if (after !== before) await writeIntro(root, before, after);
  });
}

/** 按读到的全文改写，返回写盘后的全文（一次性升级用）；rewrite 返回 null 或原文就不写 */
export function updateTopicIntro(root: string, rewrite: (text: string | null) => string | null): Promise<string | null> {
  return enqueue(async () => {
    const before = await readTopicIntro(root);
    const after = rewrite(before);
    if (after === null || after === before) return before;
    await writeIntro(root, before, after);
    return after;
  });
}

/** 删主题后删掉那几行；返回删掉的行，撤销时交给 restoreTopicIntros */
export function dropTopicIntros(root: string, titles: string[]): Promise<RemovedIntro[]> {
  return enqueue(async () => {
    const before = await readTopicIntro(root);
    if (before === null) return [];
    const { text, removed } = removeIntros(before, titles);
    if (removed.length) await writeFile(root, TOPIC_INTRO_REL, text);
    return removed;
  });
}

export function restoreTopicIntros(root: string, removed: RemovedIntro[]): Promise<void> {
  if (!removed.length) return Promise.resolve();
  return enqueue(async () => {
    const before = await readTopicIntro(root);
    if (before === null) return;
    const after = restoreIntros(before, removed);
    if (after !== before) await writeFile(root, TOPIC_INTRO_REL, after);
  });
}

/** 去掉同名主题的空简介重复行（dropEmptyDuplicateIntros）；返回有没有改 */
export function dedupeTopicIntro(root: string): Promise<boolean> {
  return enqueue(async () => {
    const before = await readTopicIntro(root);
    if (before === null) return false;
    const after = dropEmptyDuplicateIntros(before);
    if (after === before) return false;
    await writeFile(root, TOPIC_INTRO_REL, after);
    return true;
  });
}

/** 全文改写（主题改名改链接用）；文件不存在什么都不做 */
export function rewriteTopicIntro(root: string, rewrite: (text: string) => string): Promise<void> {
  return enqueue(async () => {
    const before = await readTopicIntro(root);
    if (before === null) return;
    const after = rewrite(before);
    if (after !== before) await writeFile(root, TOPIC_INTRO_REL, after);
  });
}

/** 整篇保存（工作台首页的主题介绍编辑框用） */
export function saveTopicIntro(root: string, text: string): Promise<void> {
  return enqueue(async () => writeIntro(root, await readTopicIntro(root), text));
}
