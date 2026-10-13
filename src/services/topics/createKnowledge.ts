/**
 * createKnowledge — 用户在资料下自建概念 / 实体（主题书架合并 · 批 7），以及一份资料的摘录页。
 *
 * 页面都挂在某份资料下建：摘录页页头写 `book_id`，概念 / 实体页头写 `book_ids`（块列表）。
 * 名字就是页面身份：trim 后不分大小写全库唯一（macOS 文件系统不分大小写，`Harness.md` 与 `harness.md` 会撞）。
 * 起名校验、相近列表、页头模板是纯函数；落盘顺序同 createTopicFile：seedWiki → createFile → markUserEdit，
 * 刷新文件树、索引与开标签留给调用方。
 */

import { collectBookKnowledge } from '@/services/wiki/bookKnowledge';
import { parsePage, setQuestionBookIds } from '@/services/wiki/frontmatter';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { LEGACY_SOURCE_DIR, type WikiIndex, type WikiPage, type WikiPageType } from '@/services/wiki/wikiIndex';
import { createFile, readFile, seedWiki, writeFile } from '@/services/wiki/wikiService';
import i18n, { currentUiLanguage, type UiLanguage } from '@/i18n';
import { ILLEGAL_TITLE_CHARS } from './createTopic';

export type KnowledgeKind = 'concept' | 'entity';

/**
 * 新页面记在谁头上：'user' = 用户手建的（默认，落一条 markUserEdit），
 * 'none' = 不记（MCP 写的页面绝不能标成用户编辑，AI 标记靠 reconcile 对账认）。
 */
export type PageAttribution = 'user' | 'none';

/** 显示名跟随界面语言：取值时才翻译（getter），切语言后不会停在旧语言 */
export const KNOWLEDGE_LABEL: Record<KnowledgeKind, string> = {
  get concept() { return i18n.t('topics:pageKind.concept'); },
  get entity() { return i18n.t('topics:pageKind.entity'); },
};

const KNOWLEDGE_DIR: Record<KnowledgeKind, string> = { concept: 'concepts', entity: 'entities' };

const ownerLabel = (type: WikiPageType | 'page'): string => i18n.t(`topics:pageKind.${type}`);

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

const RELATIONS_BLOCK = `relations:
  parent: []
  children: []
  related: []
  depends_on: []
  conflicts_with: []`;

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

export type KnowledgeNameState = 'empty' | 'invalid' | 'taken' | 'exists' | 'attached' | 'new';

export interface KnowledgeNameCheck {
  state: KnowledgeNameState;
  /** trim 后的名字 */
  name: string;
  /** 起名框下方的提示行 */
  message: string;
  /** 同类同名的那一页（exists / attached） */
  hit?: WikiPage;
  /** 占着这个名字的别的页面（taken）；label = 主题 / 摘录 / 概念 / 实体 / 主题总结，文件树里有、索引里没有的写「页面」 */
  owner?: { label: string; title: string };
}

/** 页面 rel 集合：这份资料下已挂的概念 / 实体（含经引到这本书的总结链接挂上的，见 collectBookKnowledge） */
function attachedRels(index: WikiIndex, bookId: string): Set<string> {
  const [, , concepts, entities] = collectBookKnowledge(index, bookId);
  return new Set([...concepts.pages, ...entities.pages].map(page => page.rel));
}

/**
 * 起名校验，状态与提示文案见实施方案批 7 的表格。
 * `extraTitles` = 文件树里有、索引里没有的文件名（外部刚建、解析不进索引的）。
 */
export function checkKnowledgeName({ index, kind, name, bookId, extraTitles }: {
  index: WikiIndex;
  kind: KnowledgeKind;
  name: string;
  bookId: string;
  extraTitles?: Iterable<string>;
}): KnowledgeNameCheck {
  const label = KNOWLEDGE_LABEL[kind];
  const trimmed = name.trim();
  const low = trimmed.toLowerCase();
  if (!trimmed) {
    return { state: 'empty', name: trimmed, message: i18n.t('topics:knowledgeName.empty', { label: label.toLowerCase() }) };
  }
  if (ILLEGAL_TITLE_CHARS.test(trimmed) || trimmed.startsWith('.')) {
    return { state: 'invalid', name: trimmed, message: i18n.t('topics:knowledgeName.illegal') };
  }
  if (Array.from(trimmed).length > NAME_MAX) {
    return { state: 'invalid', name: trimmed, message: i18n.t('topics:knowledgeName.tooLong', { max: NAME_MAX }) };
  }
  if (low === RESERVED_NAME) {
    return { state: 'invalid', name: trimmed, message: i18n.t('topics:knowledgeName.reserved') };
  }

  const hit = index.byType[kind].find(page => page.title.toLowerCase() === low);
  if (hit) {
    if (attachedRels(index, bookId).has(hit.rel)) {
      return { state: 'attached', name: trimmed, hit, message: i18n.t('topics:knowledgeName.attached', { title: hit.title }) };
    }
    return {
      state: 'exists', name: trimmed, hit,
      message: i18n.t('topics:knowledgeName.exists', { label, title: hit.title }),
    };
  }

  let owner: KnowledgeNameCheck['owner'];
  for (const type of ['question', 'excerpt', 'concept', 'entity', 'output'] as const) {
    const page = index.byType[type].find(item => item.title.toLowerCase() === low);
    if (page) { owner = { label: ownerLabel(type), title: page.title }; break; }
  }
  if (!owner && extraTitles) {
    const title = [...extraTitles].find(item => fold(item) === low);
    if (title !== undefined) owner = { label: ownerLabel('page'), title: title.trim() };
  }
  if (owner) {
    return {
      state: 'taken', name: trimmed, owner,
      message: i18n.t('topics:knowledgeName.taken', { label: owner.label.toLowerCase(), title: owner.title }),
    };
  }
  return { state: 'new', name: trimmed, message: i18n.t('topics:knowledgeName.new', { label: label.toLowerCase(), name: trimmed }) };
}

/** 相近的同类页：名字互相包含（不分大小写），排除完全同名，最多 4 条；attached = 已挂在这份资料下 */
export function similarKnowledge({ index, kind, name, bookId }: {
  index: WikiIndex;
  kind: KnowledgeKind;
  name: string;
  bookId: string;
}): Array<{ page: WikiPage; attached: boolean }> {
  const low = fold(name);
  if (!low) return [];
  const pages = index.byType[kind].filter(page => {
    const title = page.title.toLowerCase();
    return title !== low && (title.includes(low) || low.includes(title));
  }).slice(0, 4);
  if (pages.length === 0) return [];
  const attached = attachedRels(index, bookId);
  return pages.map(page => ({ page, attached: attached.has(page.rel) }));
}

// ── 页头模板 ─────────────────────────────────────────────────────────────────

/** 摘录页的初始正文：created_at + book_id + 五项空 relations，正文空，条目由 appendExcerpt 往后追加。frontmatter 口径见 wiki 根的 CLAUDE.md */
export function excerptPageContent(bookId: string, today: Date = new Date()): string {
  return `---
created_at: ${formatDay(today)}
book_id: ${bookId}
${RELATIONS_BLOCK}
---

`;
}

/** 概念 / 实体的初始正文：created_at + book_ids（块列表）+ 五项空 relations，正文空 */
export function knowledgePageContent(bookId: string, today: Date = new Date()): string {
  return `---
created_at: ${formatDay(today)}
book_ids:
  - ${bookId}
${RELATIONS_BLOCK}
---

`;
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

export function knowledgeRelOf(kind: KnowledgeKind, name: string): string {
  return `${KNOWLEDGE_DIR[kind]}/${name.trim()}.md`;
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
 * 页头同摘录页（created_at + book_id）。app 里没有入口；文件树一刷新，useSourcePageMigration 就把它迁成 `输出/` 下的总结。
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

/** 落一篇概念 / 实体，返回 rel。名字校验由调用方先做（checkKnowledgeName）；文件已存在由 Rust 侧报错 */
export async function createKnowledgePage(root: string, { kind, name, bookId, attribution }: {
  kind: KnowledgeKind;
  name: string;
  bookId: string;
  /** 不传按 'user'：app 里的新建就是用户手建的 */
  attribution?: PageAttribution;
}): Promise<string> {
  const rel = knowledgeRelOf(kind, name);
  const content = knowledgePageContent(bookId);
  await seedWiki(root);
  await createFile(root, rel, content);
  if (attribution !== 'none') {
    await markUserEdit(root, rel, content).catch(() => { /* 归属记不上不影响新建 */ });
  }
  return rel;
}

/** 改一页的 book_ids：只动这个字段；集合没变就不写。返回是否真的写了盘（撤销时据此决定要不要反向操作） */
async function updateBookIds(root: string, rel: string, change: (ids: string[]) => string[]): Promise<boolean> {
  const text = await readFile(root, rel);
  const current = parsePage(text).meta.bookIds;
  const next = change(current);
  if (next.length === current.length && next.every((id, i) => id === current[i])) return false;
  const content = setQuestionBookIds(text, next);
  if (content === text) return false;
  await writeFile(root, rel, content);
  await markUserEdit(root, rel, content).catch(() => { /* 归属记不上不影响改写 */ });
  return true;
}

/** 挂过来：在该页页头 book_ids 追加这份资料 */
export function linkKnowledgeToBook(root: string, rel: string, bookId: string): Promise<boolean> {
  return updateBookIds(root, rel, ids => (ids.includes(bookId) ? ids : [...ids, bookId]));
}

/** 摘下：从该页页头 book_ids 去掉这份资料（「挂过来」的撤销） */
export function unlinkKnowledgeFromBook(root: string, rel: string, bookId: string): Promise<boolean> {
  return updateBookIds(root, rel, ids => ids.filter(id => id !== bookId));
}
