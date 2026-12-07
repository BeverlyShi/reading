/**
 * topicIntro — wiki 根「主题介绍.md」的解析（每个主题一行 `- [[主题]]（状态）：简介`）。
 * 2026-12 从界面 src/services/topics/topicIntro.ts 搬来（知识库服务给主题元数据填 intro 用），界面原位置再导出；写回仍在界面。
 */

import type { QuestionStatus } from './frontmatter.js';

/** 主题介绍在 wiki 根下的 rel */
// i18n-exception: 落盘的文件名
export const TOPIC_INTRO_REL = '主题介绍.md';

const INTRO_CODE_FENCE = /^[ \t]*(`{3,}|~{3,})/;
/** 列表项开头的那个链接：`- [[目标|别名]]…`，取目标 */
export const INTRO_ITEM_LINK = /^[ \t]*[-*+][ \t]+\[\[([^[\]\n|#]+)(?:[|#][^[\]\n]*)?\]\]/;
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

export function introEol(text: string): string {
  return /\r\n/.exec(text) ? '\r\n' : '\n';
}

/** 每一行（不含换行符）与它是否是某个主题的介绍行；围栏里的不算 */
export function scanIntroLines(text: string): Array<{ line: string; title: string | null }> {
  let fence: string | null = null;
  return text.split(/\r?\n/).map(line => {
    const f = INTRO_CODE_FENCE.exec(line);
    if (f) {
      if (fence === null) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      return { line, title: null };
    }
    if (fence !== null) return { line, title: null };
    const m = INTRO_ITEM_LINK.exec(line);
    return { line, title: m ? targetTitle(m[1]) : null };
  });
}

/** 这份文本里写了介绍的主题名 */
export function introTitles(text: string): string[] {
  return scanIntroLines(text).flatMap(row => (row.title ? [row.title] : []));
}

/** 一行介绍拆开：链接（含列表符号）、括号里认出的状态、简介；不是介绍行返回 null */
export function splitIntroLine(line: string): { head: string; status: QuestionStatus | null; intro: string } | null {
  const m = INTRO_ITEM_LINK.exec(line);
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
  for (const row of scanIntroLines(text)) {
    if (row.title === null || out.has(row.title)) continue;
    const parts = splitIntroLine(row.line);
    if (parts) out.set(row.title, { status: parts.status, intro: parts.intro || null });
  }
  return out;
}

/** 这个主题那一行写的简介（链接与状态括号后面、去掉冒号的部分）；没有这一行或没写简介返回 null */
export function introOf(text: string, title: string): string | null {
  return introEntries(text).get(title)?.intro ?? null;
}

