/**
 * topicIntro — wiki 根的「主题介绍.md」（订阅信息速递 · 批 0）。
 *
 * 一份文档写全部研究主题的简介，一个主题一行 Markdown 列表：
 *
 *   - [[美债]]：研究什么问题、关注什么、不关注什么
 *
 * 给外部 agent 对照「订阅里的新内容和用户研究的哪个问题有关」用。与 `待办.md` 同类：根目录 md 不进索引、
 * 不进地图与搜索（见 wikiIndex.pageTypeOf）。
 *
 * 同步只管名字：新建主题在末尾补一行（简介来自新建弹窗 / manage_topics create 的 intro）；改名靠
 * renameTopic 改链接（这份文件不在索引里，反链里没有它，由 renameTopic 单独改一遍）；删主题删掉那一行。
 * 除此之外内容都是用户写的，这里不改写。写盘按模块内队列串行，免得新建与删除并发时互相覆盖。
 */

import { createFile, listTree, readFile, writeFile } from '@/services/wiki/wikiService';

/** 主题介绍在 wiki 根下的 rel */
// i18n-exception: 落盘的文件名
export const TOPIC_INTRO_REL = '主题介绍.md';

/** 文件不存在时补的开头 */
// i18n-exception: 写进用户文件的模板正文（下面两行同）
export const TOPIC_INTRO_HEADER = '# 主题介绍\n\n'
  // i18n-exception: 模板正文
  + '每个研究主题一行：研究什么问题、关注什么、不关注什么。新建主题时会自动补一行，之后由你来改；'
  // i18n-exception: 模板正文
  + '订阅速递靠它判断新内容和哪个主题有关。\n';

const FENCE = /^[ \t]*(`{3,}|~{3,})/;
/** 列表项开头的那个链接：`- [[目标|别名]]…`，取目标 */
const ITEM_LINK = /^[ \t]*[-*+][ \t]+\[\[([^[\]\n|#]+)(?:[|#][^[\]\n]*)?\]\]/;

/** 简介压成一行：换行与连续空白并成一个空格 */
export function normalizeIntro(intro: string): string {
  return intro.replace(/\s+/g, ' ').trim();
}

export function introLine(title: string, intro: string): string {
  return `- [[${title}]]：${normalizeIntro(intro)}`;
}

/** 链接目标 → 主题名：去目录、去 .md */
function targetTitle(target: string): string {
  return (target.trim().split('/').pop() ?? '').replace(/\.md$/i, '');
}

function eolOf(text: string): string {
  return /\r\n/.exec(text) ? '\r\n' : '\n';
}

/** 每一行（不含换行符）与它是否是某个主题的介绍行；围栏里的不算 */
function scan(text: string): Array<{ line: string; title: string | null }> {
  let fence: string | null = null;
  return text.split(/\r?\n/).map(line => {
    const f = FENCE.exec(line);
    if (f) {
      if (fence === null) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      return { line, title: null };
    }
    if (fence !== null) return { line, title: null };
    const m = ITEM_LINK.exec(line);
    return { line, title: m ? targetTitle(m[1]) : null };
  });
}

/** 这份文本里写了介绍的主题名 */
export function introTitles(text: string): string[] {
  return scan(text).flatMap(row => (row.title ? [row.title] : []));
}

/** 这个主题那一行写的简介（链接后面、去掉冒号的部分）；没有这一行或没写简介返回 null */
export function introOf(text: string, title: string): string | null {
  const row = scan(text).find(r => r.title === title);
  if (!row) return null;
  const intro = row.line.replace(ITEM_LINK, '').replace(/^[\s:：\-—]+/, '').trim();
  return intro || null;
}

/** 末尾补一行；文件不存在（null）先补开头。已有这个主题的行就不重复补，原样返回 */
export function appendIntro(text: string | null, title: string, intro: string): string {
  const base = text ?? TOPIC_INTRO_HEADER;
  if (text !== null && introTitles(text).includes(title)) return text;
  const eol = eolOf(base);
  const trimmed = base.replace(/(\r?\n)+$/, '');
  // 上一行是列表项就紧接着写，不是（开头说明段、标题）就隔一个空行
  const last = trimmed.split(/\r?\n/).pop() ?? '';
  const gap = trimmed === '' ? '' : ITEM_LINK.test(last) ? eol : eol + eol;
  return `${trimmed}${gap}${introLine(title, intro)}${eol}`;
}

export interface RemovedIntro {
  /** 原来在第几行（0 起），撤销时插回这里 */
  index: number;
  line: string;
  title: string;
}

/** 删掉这些主题的介绍行；返回新文本与删掉的行（撤销用） */
export function removeIntros(text: string, titles: string[]): { text: string; removed: RemovedIntro[] } {
  const drop = new Set(titles);
  const eol = eolOf(text);
  const removed: RemovedIntro[] = [];
  const kept: string[] = [];
  scan(text).forEach((row, index) => {
    if (row.title !== null && drop.has(row.title)) removed.push({ index, line: row.line, title: row.title });
    else kept.push(row.line);
  });
  return removed.length ? { text: kept.join(eol), removed } : { text, removed };
}

/** 把删掉的行插回原位（已经又有这个主题的行就跳过） */
export function restoreIntros(text: string, removed: RemovedIntro[]): string {
  const eol = eolOf(text);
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

/** 新建主题后补一行 */
export function addTopicIntro(root: string, title: string, intro: string): Promise<void> {
  return enqueue(async () => {
    const before = await readTopicIntro(root);
    const after = appendIntro(before, title, intro);
    if (after !== before) await writeIntro(root, before, after);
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
