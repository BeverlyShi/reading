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
/** 链接后面紧跟的状态括号（全角半角都认），取括号里的字 */
const STATUS_MARK = /^[ \t]*[（(]([^（）()\n]{1,20})[）)]/;
/** 状态括号之后、简介之前的冒号与分隔 */
const INTRO_SEP = /^[\s:：\-—]+/;

/**
 * 研究状态在这份文件里的写法：界面叫法（页头落盘值 → 行里的字）。
 * i18n-exception: 写进用户文件的状态值（落盘数据，英文界面也写中文）
 */
export const INTRO_STATUS_LABEL: Record<QuestionStatus, string> = {
  // i18n-exception: 落盘数据
  '未解答': '待研究',
  // i18n-exception: 落盘数据
  '部分回答': '研究中',
  // i18n-exception: 落盘数据
  '已回答': '阶段完成',
};

/** 括号里的字 → 页头值：界面叫法为准，也认页头值本身与英文界面的说法（外部手写时可能这么写） */
const STATUS_ALIASES: ReadonlyMap<string, QuestionStatus> = new Map<string, QuestionStatus>([
  ...(Object.entries(INTRO_STATUS_LABEL) as Array<[QuestionStatus, string]>).flatMap(([value, label]) => [
    [label, value] as [string, QuestionStatus],
    [value, value] as [string, QuestionStatus],
  ]),
  // i18n-exception: 页头 status 的落盘值
  ['to research', '未解答'],
  // i18n-exception: 页头 status 的落盘值
  ['in progress', '部分回答'],
  // i18n-exception: 页头 status 的落盘值
  ['done for now', '已回答'],
]);

/** 括号里的字认成哪个状态；认不出返回 null */
export function parseIntroStatus(label: string): QuestionStatus | null {
  const key = label.trim();
  return STATUS_ALIASES.get(key) ?? STATUS_ALIASES.get(key.toLowerCase()) ?? null;
}

/** 简介压成一行：换行与连续空白并成一个空格 */
export function normalizeIntro(intro: string): string {
  return intro.replace(/\s+/g, ' ').trim();
}

/** 一行介绍；给了状态就写括号（`- [[主题]]（研究中）：简介`），没给是老格式 */
export function introLine(title: string, intro: string, status?: QuestionStatus): string {
  const mark = status ? `（${INTRO_STATUS_LABEL[status]}）` : '';
  return `- [[${title}]]${mark}：${normalizeIntro(intro)}`;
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

/** 一行介绍拆开：链接（含列表符号）、括号里认出的状态、简介；不是介绍行返回 null */
function splitLine(line: string): { head: string; status: QuestionStatus | null; intro: string } | null {
  const m = ITEM_LINK.exec(line);
  if (!m) return null;
  let rest = line.slice(m[0].length);
  const mark = STATUS_MARK.exec(rest);
  const status = mark ? parseIntroStatus(mark[1]) : null;
  // 认不出的括号（比如简介本身就以括号开头）留在简介里
  if (mark && status) rest = rest.slice(mark[0].length);
  return { head: m[0], status, intro: rest.replace(INTRO_SEP, '').trim() };
}

export interface IntroEntry {
  /** 括号里写的状态；老格式没写、或写的认不出为 null（不改状态） */
  status: QuestionStatus | null;
  /** 简介；没写为 null */
  intro: string | null;
}

/** 整份文件解析成「主题名 → 状态与简介」；同一个主题写了多行取第一行 */
export function introEntries(text: string): Map<string, IntroEntry> {
  const out = new Map<string, IntroEntry>();
  for (const row of scan(text)) {
    if (row.title === null || out.has(row.title)) continue;
    const parts = splitLine(row.line);
    if (parts) out.set(row.title, { status: parts.status, intro: parts.intro || null });
  }
  return out;
}

/** 这个主题那一行写的简介（链接与状态括号后面、去掉冒号的部分）；没有这一行或没写简介返回 null */
export function introOf(text: string, title: string): string | null {
  return introEntries(text).get(title)?.intro ?? null;
}

/** 末尾补一行；文件不存在（null）先补开头。已有这个主题的行就不重复补，原样返回 */
export function appendIntro(text: string | null, title: string, intro: string, status?: QuestionStatus): string {
  const base = text ?? TOPIC_INTRO_HEADER;
  if (text !== null && introTitles(text).includes(title)) return text;
  const eol = eolOf(base);
  const trimmed = base.replace(/(\r?\n)+$/, '');
  // 上一行是列表项就紧接着写，不是（开头说明段、标题）就隔一个空行
  const last = trimmed.split(/\r?\n/).pop() ?? '';
  const gap = trimmed === '' ? '' : ITEM_LINK.test(last) ? eol : eol + eol;
  return `${trimmed}${gap}${introLine(title, intro, status)}${eol}`;
}

/**
 * 改这些主题那一行的状态括号（链接写法、简介原样，冒号统一成全角）；没有这一行的在末尾补一行、简介空着。
 * 文件不存在（null）先补开头。没有要改的原样返回。
 */
export function setIntroStatuses(text: string | null, items: ReadonlyArray<{ title: string; status: QuestionStatus }>): string {
  const want = new Map(items.map(item => [item.title, item.status]));
  let next = text;
  if (text !== null) {
    const eol = eolOf(text);
    const seen = new Set<string>();
    const lines = scan(text).map(row => {
      if (row.title === null || seen.has(row.title) || !want.has(row.title)) return row.line;
      seen.add(row.title);
      const parts = splitLine(row.line);
      const status = want.get(row.title)!;
      if (!parts || parts.status === status) return row.line;
      return `${parts.head}（${INTRO_STATUS_LABEL[status]}）：${parts.intro}`;
    });
    next = lines.join(eol);
  }
  const present = new Set(next === null ? [] : introTitles(next));
  for (const { title, status } of items) {
    if (present.has(title)) continue;
    next = appendIntro(next, title, '', status);
    present.add(title);
  }
  return next ?? text ?? '';
}

/**
 * 一次性升级（topicIntroSync.upgradeTopicIntro）：老格式的行补上当前状态，缺行的主题补一行（简介空着）。
 * 已经写了状态的行不动（以行里写的为准）；不认识的主题名不动。没有主题又没有文件返回 null。
 */
export function upgradeIntroText(text: string | null, topics: ReadonlyArray<{ title: string; status: QuestionStatus }>): string | null {
  if (text === null && topics.length === 0) return null;
  const entries = text === null ? new Map<string, IntroEntry>() : introEntries(text);
  const missing = topics.filter(topic => {
    const entry = entries.get(topic.title);
    return !entry || entry.status === null;
  });
  if (missing.length === 0) return text;
  return setIntroStatuses(text, missing);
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

/**
 * 同一个主题写了好几行时，去掉简介空着的那几行（同主题另有写了简介的行才去；都空着留第一行）。
 * 来由：助手建主题文件夹后 app 先补了一行空简介，助手随后又补一行带简介的，两行同名。
 * 两行都写了简介的不动（都是人写的内容）。没有要去的原样返回。
 */
export function dropEmptyDuplicateIntros(text: string): string {
  const rows = scan(text);
  const lines = new Map<string, Array<{ index: number; empty: boolean }>>();
  rows.forEach((row, index) => {
    if (row.title === null) return;
    const parts = splitLine(row.line);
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
  return rows.filter((_, index) => !drop.has(index)).map(row => row.line).join(eolOf(text));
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
