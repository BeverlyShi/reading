/**
 * digestFile — 订阅「信息速递」的文件格式与读写（信息速递 · 批 2，契约见 docs/信息速递-开发方案-20261010.md §1）。
 *
 * 一天一份 `digests/YYYY-MM-DD.md`，纯 Markdown + 页头（kind / date / window_start / window_end /
 * generated_at / generator / edited_by_user）。正文不含 H1，标题由界面给（「10月9日 信息速递」）。
 * `digests/` 不在 wiki 索引的目录表里，地图、搜索、[[ 菜单、MCP 主题总览天然看不到它。
 *
 * 写速递的是 MCP 的 edit_page（action=create、kind=速递）；app 只在用户改了正文时写回，并把 edited_by_user 置 true，
 * 之后 agent 重跑就不再覆盖这一天。页头的其余字段原样保留。
 */

import { currentUiLanguage } from '@/i18n';
import { splitFrontmatter } from '@/services/wiki/frontmatter';
import { listTree, readFile, writeFile } from '@/services/wiki/wikiService';

export const DIGEST_DIR = 'digests';

/** app 落盘后 / MCP 经 app 写入后广播：订阅页的速递据此重读（detail.date = 写的是哪天） */
export const DIGEST_WRITTEN_EVENT = 'reading:digest-written';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface DigestMeta {
  date: string;
  /** 毫秒；读不出为 null */
  windowStart: number | null;
  windowEnd: number | null;
  generatedAt: number | null;
  generator: string | null;
  editedByUser: boolean;
}

export interface DigestDoc {
  meta: DigestMeta;
  /** 正文 Markdown（不含页头） */
  body: string;
  /** 页头原样的行（不含围栏）：写回时只改 edited_by_user 一行 */
  head: string[];
  /** 文件全文（页头 + 正文），审查拿它与快照比 */
  text: string;
}

export function digestRel(date: string): string {
  return `${DIGEST_DIR}/${date}.md`;
}

/** 本机时区的 YYYY-MM-DD */
export function localDate(ms: number = Date.now()): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** YYYY-MM-DD → 当天本地零点毫秒 */
export function dateStart(date: string): number {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}

/** 往前 / 往后挪 n 天 */
export function shiftDate(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return localDate(new Date(y, m - 1, d + n).getTime());
}

/** 界面上的月日：zh「10月9日」/ en「Oct 9」 */
export function monthDayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const locale = currentUiLanguage() === 'en' ? 'en' : 'zh-CN';
  return new Intl.DateTimeFormat(locale, { month: locale === 'en' ? 'short' : 'long', day: 'numeric' }).format(new Date(y, m - 1, d));
}

/** 界面上的星期：zh「周四」/ en「Thu」 */
export function weekdayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const locale = currentUiLanguage() === 'en' ? 'en' : 'zh-CN';
  return new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(new Date(y, m - 1, d));
}

/**
 * 速递的开头一段（规则里的「今日总结段」：第一个标题之前的那段话）去掉角标与标记后的纯文字，
 * 给速递目录做预览。没有这段（老格式直接从分类节开始）就取第一段正文。
 */
export function digestLead(body: string): string {
  const blocks = body.split(/\n\s*\n/).map(block => block.trim()).filter(Boolean);
  const lead = blocks.find(block => !/^(#{1,6}\s|[-*+]\s|\d+[.)]\s|>|---)/.test(block)) ?? '';
  return lead
    .replace(/\[\[(?:feed|book):[^\]]*\]\]/gi, '')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function scalar(head: string[], key: string): string | null {
  const re = new RegExp(`^${key}:\\s*(.*?)\\s*$`);
  for (const line of head) {
    const m = re.exec(line);
    if (m) return m[1].replace(/^(['"])(.*)\1$/, '$2') || null;
  }
  return null;
}

function timeOf(value: string | null): number | null {
  if (!value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

export function parseDigest(date: string, text: string): DigestDoc {
  const { block, body } = splitFrontmatter(text);
  const head = block ?? [];
  return {
    meta: {
      date,
      windowStart: timeOf(scalar(head, 'window_start')),
      windowEnd: timeOf(scalar(head, 'window_end')),
      generatedAt: timeOf(scalar(head, 'generated_at')),
      generator: scalar(head, 'generator'),
      editedByUser: scalar(head, 'edited_by_user') === 'true',
    },
    body: body.replace(/^\n+/, ''),
    head,
    text,
  };
}

/** 用户改过的正文写回：页头只把 edited_by_user 置 true（没有这一行就补上），其余原样 */
export function serializeEditedDigest(doc: DigestDoc, body: string): string {
  const head = doc.head.some(line => /^edited_by_user:/.test(line))
    ? doc.head.map(line => (/^edited_by_user:/.test(line) ? 'edited_by_user: true' : line))
    : [...doc.head, 'edited_by_user: true'];
  return `---\n${head.join('\n')}\n---\n${body.endsWith('\n') ? body : `${body}\n`}`;
}

/** wiki 根下有速递的日期，旧 → 新 */
export async function listDigestDates(root: string): Promise<string[]> {
  const tree = await listTree(root);
  return tree
    .filter(entry => !entry.isDir && entry.relPath.startsWith(`${DIGEST_DIR}/`))
    .map(entry => entry.relPath.slice(DIGEST_DIR.length + 1).replace(/\.md$/i, ''))
    .filter(date => DATE_RE.test(date))
    .sort();
}

/** 读一天的速递；没有这个文件返回 null */
export async function readDigest(root: string, date: string): Promise<DigestDoc | null> {
  try {
    return parseDigest(date, await readFile(root, digestRel(date)));
  } catch {
    return null;
  }
}

export async function saveEditedDigest(root: string, doc: DigestDoc, body: string): Promise<DigestDoc> {
  const text = serializeEditedDigest(doc, body);
  await writeFile(root, digestRel(doc.meta.date), text);
  return parseDigest(doc.meta.date, text);
}
