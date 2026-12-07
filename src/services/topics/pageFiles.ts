/**
 * pageFiles — 页面起名的共用口径，以及按资料起名的页面（一份资料的摘录页、遗留的内容总结）的落盘。
 *
 * 摘录页挂在某份资料下建，页头写 `book_id`。名字就是页面身份：trim 后不分大小写全库唯一
 * （macOS 文件系统不分大小写，`Harness.md` 与 `harness.md` 会撞）。
 * 起名、页头模板是纯函数；落盘顺序同 createTopicFile：seedWiki → createFile → markUserEdit，
 * 刷新文件树、索引与开标签留给调用方。
 * （概念页 / 实体页已经取消：页面只有一种，用户与助手写的都是总结，见 createOutput。）
 */

import { bookCitationRaw } from '@/services/wiki/bookReference';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { LEGACY_SOURCE_DIR } from '@/services/wiki/wikiIndex';
import { createFile, seedWiki } from '@/services/wiki/wikiService';
import i18n, { currentUiLanguage, type UiLanguage } from '@/i18n';
import { ILLEGAL_TITLE_CHARS } from './createTopic';

/**
 * 新页面记在谁头上：'user' = 用户手建的（默认，落一条 markUserEdit），
 * 'none' = 不记（MCP 写的页面绝不能标成用户编辑，AI 标记靠 reconcile 对账认）。
 */
export type PageAttribution = 'user' | 'none';

/** 资料标题清洗完是空的：按资料起名的页面（摘录页）落这个名字，按新建当时的界面语言起 */
export const UNTITLED_BOOK_PAGE_NAMES: Record<UiLanguage, string> = {
  zh: '未命名资料', // i18n-exception: 落盘的默认文件名，中文界面新建时用
  en: 'Untitled source',
};

/** 资料没有可用标题时的默认页面名，默认取当前界面语言 */
export function untitledBookPageName(lang: UiLanguage = currentUiLanguage()): string {
  return UNTITLED_BOOK_PAGE_NAMES[lang];
}

/** 名字最长多少字（按字符计，不按 UTF-16 码元） */
export const NAME_MAX = 80;

/** 留给 wiki 根规范文件的名字：`CLAUDE.md` 在任何目录下都不进索引 */
const RESERVED_NAME = 'claude';
/** 盘上已知名字之外，createFile 撞上重名时最多再往后试几个名字 */
const CREATE_RETRIES = 5;

const fold = (name: string) => name.trim().toLowerCase();

/** 与 questionTemplate 同一格式：本地日期 YYYY-MM-DD */
export function formatDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// ── 命名 ─────────────────────────────────────────────────────────────────────

/** 保留名：留给 wiki 根规范文件，不分大小写 */
export function isReservedPageName(name: string): boolean {
  return fold(name) === RESERVED_NAME;
}

/** 随手写的名字 → 能当文件名的页面名：非法字符换成空格，连续空白（含换行、制表符）合一，去掉开头的点，最长 80 字；可能为空 */
export function cleanPageTitle(raw: string): string {
  const cleaned = raw
    .replace(new RegExp(ILLEGAL_TITLE_CHARS.source, 'g'), ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .trim();
  return Array.from(cleaned).slice(0, NAME_MAX).join('').trim();
}

/**
 * 资料标题 → 按资料起名的页面（摘录页）的文件名：清洗口径见 cleanPageTitle；
 * 与 takenTitles（全库页面标题）撞名时依次加「 2」「 3」，比较不分大小写。
 */
export function bookPageFileName(bookTitle: string, takenTitles: Iterable<string>): string {
  const base = cleanPageTitle(bookTitle) || untitledBookPageName();
  const used = new Set([...takenTitles].map(fold));
  used.add(RESERVED_NAME);
  let name = base;
  for (let n = 2; used.has(fold(name)); n++) name = `${base} ${n}`;
  return name;
}

// ── 页头模板 ─────────────────────────────────────────────────────────────────

/** 摘录页的初始正文：created_at + book_id，正文空，条目由 appendExcerpt 往后追加。frontmatter 口径见 wiki 根的 CLAUDE.md */
export function excerptPageContent(bookId: string, today: Date = new Date()): string {
  return `---
created_at: ${formatDay(today)}
book_id: ${bookId}
---

`;
}

/**
 * 正文开头那一行书引用：每本书一个 `[[book:<id>]]`，同一行、空格隔开，按给定顺序去重；没有书就是空串。
 * 地图与反查都按正文链接认书（relationMap 的 link 边、referencedBookIds），和总结开头那行 `[[book:B]]` 同一副写法。
 */
export function bookReferencesLine(bookIds: Iterable<string>): string {
  return [...new Set([...bookIds].map(id => id.trim()).filter(Boolean))].map(id => bookCitationRaw(id)).join(' ');
}

/**
 * 文件树 → 页面名：去目录与扩展名（`.tiptap.json` 整段去掉）。
 * `excludeRels` 给了就跳过这些路径（「文件树里有、索引里没有」的查重补充用它排掉索引里的页面）
 */
export function treeFileTitles(entries: Iterable<{ relPath: string; name: string; isDir: boolean }>, excludeRels?: { has: (rel: string) => boolean }): string[] {
  const titles: string[] = [];
  for (const entry of entries) {
    if (entry.isDir || excludeRels?.has(entry.relPath)) continue;
    const name = entry.relPath.split('/').pop() ?? entry.name;
    titles.push(name.endsWith('.tiptap.json') ? name.slice(0, -'.tiptap.json'.length) : name.replace(/\.[^.]*$/, ''));
  }
  return titles;
}

// ── 落盘 ─────────────────────────────────────────────────────────────────────

/** 按资料标题起名、撞上就换下一个名字：摘录页与遗留的内容总结共用这一段落盘逻辑 */
async function createBookPage(root: string, dir: string, { bookTitle, takenTitles, content, failMessage, attribution }: {
  bookTitle: string;
  takenTitles: Iterable<string>;
  content: string;
  failMessage: string;
  attribution?: PageAttribution;
}): Promise<string> {
  const used = [...takenTitles];
  await seedWiki(root);
  let lastError: unknown;
  for (let attempt = 0; attempt <= CREATE_RETRIES; attempt++) {
    const rel = `${dir}/${bookPageFileName(bookTitle, used)}.md`;
    try {
      await createFile(root, rel, content);
    } catch (e) {
      // 索引与文件树之外还有同名文件（外部刚建的）：换下一个名字再试
      lastError = e;
      used.push(rel.slice(dir.length + 1, -'.md'.length));
      continue;
    }
    if (attribution !== 'none') {
      await markUserEdit(root, rel, content).catch(() => { /* 归属记不上不影响新建 */ });
    }
    return rel;
  }
  throw lastError instanceof Error ? lastError : new Error(failMessage);
}

/**
 * 遗留：MCP（packages/core 的 edit_page 还按旧口径建「总结页」）经桥要建内容总结时，照旧落到 `sources/`，
 * 页头同摘录页（created_at + book_id）。app 里没有入口；知识库服务的内容迁移盯着 `sources/`，写下就把它迁成总结（packages/core/src/service/migrations/sourcePages.ts）。
 */
export function createLegacySourcePage(root: string, { bookId, bookTitle, takenTitles, attribution }: {
  bookId: string;
  bookTitle: string;
  takenTitles: Iterable<string>;
  attribution?: PageAttribution;
}): Promise<string> {
  return createBookPage(root, LEGACY_SOURCE_DIR, {
    bookTitle, takenTitles, attribution, content: excerptPageContent(bookId), failMessage: i18n.t('topics:errors.createPageFailed'),
  });
}

/** 落一份资料的摘录页，返回 rel。takenTitles = 调用方已知占用的页面标题（索引 + 文件树） */
export function createExcerptPage(root: string, { bookId, bookTitle, takenTitles }: {
  bookId: string;
  bookTitle: string;
  takenTitles: Iterable<string>;
}): Promise<string> {
  return createBookPage(root, 'excerpts', {
    bookTitle, takenTitles, content: excerptPageContent(bookId), failMessage: i18n.t('topics:errors.createExcerptFailed'),
  });
}
