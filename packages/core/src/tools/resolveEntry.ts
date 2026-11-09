/**
 * tools/resolveEntry.ts — 一个字符串 → wiki 里的一个位置（助手工具改版批 2：工具用路径找文件）。
 *
 * 模型给的可能是路径、资料短 ID 或标题，按这个顺序认：
 *
 * 1. 路径：文件夹（主题、主题里的子文件夹、「待整理」）、页面 rel（可省 .md）、资料的 relPath、替身 rel。
 *    盘上有、库里没有的文件也认（entry = 'file'，对外按资料、格式「文件」说）。
 * 2. 短 ID：`b_` 开头，沿用 browse_topics 的短 ID 解析（前缀唯一才算，重了把候选还给模型）。
 * 3. 标题：模糊匹配，重名规则同 pickNamed；候选行末给的回传标识是路径（没落盘的资料才是短 ID）。
 *
 * 纯函数：目录清单、替身都由调用方从 deps 取好传进来。
 */

import { BOOK_KIND, PAGE_TYPE_LABEL, bookById, bookShortId, isUncategorized } from './browseTopics.js';
import { pick } from './lang.js';
import { pickNamed, topicOwnerText, wikiPageFacts, type CandidateFacts } from './pickNamed.js';
import type { McpAlias, McpBook, McpUiLanguage, McpWikiEntry, McpWikiPage } from './types.js';

/** 未归类的资料与页面落在 wiki 根下的这个文件夹（同前端 wikiLayout.INBOX_DIR） */
// i18n-exception: wiki 里的文件夹名（落盘数据）
export const INBOX_DIR = '待整理';

/** 主题本身的逻辑页文件名：代表主题，不当文件列（同前端 wikiLayout.TOPIC_FILE） */
// i18n-exception: wiki 里的文件名（落盘数据）
export const TOPIC_FILE = '主题.md';

/** 替身文件的页头类型与文件名后缀：`<名字> 引用.md`（同前端 wikiLayout.SOURCE_REF_TYPE / SOURCE_REF_FILE_SUFFIX） */
export const SOURCE_REF_TYPE = 'source-ref';
// i18n-exception: wiki 里的文件名（落盘数据）
export const SOURCE_REF_FILE_SUFFIX = ' 引用';

/** 找到的东西是哪一类：文件夹 / 资料 / 页面 / 替身 / 盘上有但库里没有的文件 */
export type EntryKind = 'folder' | 'book' | 'page' | 'alias' | 'file';

export interface ResolvedEntry {
  entry: EntryKind;
  /** 相对 wiki 根的路径（资料是它的 relPath；没落盘的资料为空串） */
  rel: string;
  /** 资料与替身：指向的书 id */
  bookId?: string;
  book?: McpBook;
  /** 页面：索引里的那一行（app 没开时拿不到，只有 rel） */
  page?: McpWikiPage;
}

/** 认路径要用的全套数据：调用方从 deps 取好传进来 */
export interface EntrySources {
  books: readonly McpBook[];
  /** 全库 wiki 页面；null = app 没开 */
  pages: readonly McpWikiPage[] | null;
  aliases: readonly McpAlias[];
  /** 主题名（= 根下的主题文件夹名），标题模糊匹配时当文件夹候选 */
  topics: readonly string[];
  /** 列一个目录（不递归）；缺席时只按库里的数据认路径 */
  listDir?: (dirRel: string) => Promise<McpWikiEntry[]>;
}

export interface ResolveOptions {
  lang: McpUiLanguage;
  /** 重名时让模型把候选的路径填回哪个参数 */
  param: string;
  /** 标题模糊匹配时在哪几类里找（路径与短 ID 不受它限制），缺省资料、页面、文件夹都找 */
  fuzzy?: ReadonlyArray<'folder' | 'book' | 'page'>;
  /** 类型限定（read 的 kind）：已校验过的取值与判定，只作用在模糊匹配上 */
  kind?: { value: string; matches: (item: FuzzyItem) => boolean };
  /** 同名同类型时取页面正文（候选那一行的事实），缺席就不读 */
  readBody?: (page: McpWikiPage) => Promise<string>;
}

/** 模糊匹配的一个候选 */
export type FuzzyItem =
  | { entry: 'folder'; name: string }
  | { entry: 'book'; book: McpBook }
  | { entry: 'page'; page: McpWikiPage };

/** 路径归一：反斜杠换正斜杠、去掉首尾斜杠与 `./`；第一段是「待整理」的别名（To sort 等）就换成真名 */
export function normalizePath(ref: string): string {
  const segs = ref.trim().replace(/\\/g, '/').split('/').filter(seg => seg && seg !== '.');
  if (segs.length > 0 && isUncategorized(segs[0])) segs[0] = INBOX_DIR;
  return segs.join('/');
}

/** 上一级目录：根下的东西是空串 */
export function parentDir(rel: string): string {
  const at = rel.lastIndexOf('/');
  return at === -1 ? '' : rel.slice(0, at);
}

/** 路径的最后一段 */
export function baseName(rel: string): string {
  return rel.slice(rel.lastIndexOf('/') + 1);
}

/** 一个位置在哪个主题：路径第一段（「待整理」原样给）；根下的文件不在任何主题里，返回 null */
export function topicOfRel(rel: string | null | undefined): string | null {
  if (!rel || !rel.includes('/')) return null;
  return rel.slice(0, rel.indexOf('/'));
}

/** 新布局的主题页 `<题>/主题.md` → 主题文件夹名；其余返回 null */
function topicFolderOfPage(page: McpWikiPage): string | null {
  const segs = page.rel.split('/');
  return page.type === 'question' && segs.length === 2 && segs[1] === TOPIC_FILE ? segs[0] : null;
}

/** 按路径认：认不出返回 null */
async function byPath(ref: string, sources: EntrySources): Promise<ResolvedEntry | null> {
  const rel = normalizePath(ref);
  if (!rel) return null;
  if (rel === INBOX_DIR) return { entry: 'folder', rel };
  const withMd = /\.md$/i.test(rel) ? rel : `${rel}.md`;

  const page = (sources.pages ?? []).find(item => item.rel === rel || item.rel === withMd);
  if (page) {
    // 主题文件代表主题本身：指到它就是指到那个主题文件夹
    const folder = topicFolderOfPage(page);
    return folder ? { entry: 'folder', rel: folder } : { entry: 'page', rel: page.rel, page };
  }
  const book = sources.books.find(item => item.relPath === rel);
  if (book) return { entry: 'book', rel, bookId: book.id, book };
  const alias = sources.aliases.find(item => item.rel === rel || item.rel === withMd);
  if (alias) {
    const target = sources.books.find(item => item.id === alias.bookId);
    return { entry: 'alias', rel: alias.rel, bookId: alias.bookId, ...(target ? { book: target } : {}) };
  }

  if (sources.listDir) {
    const listed = await sources.listDir(parentDir(rel)).catch(() => [] as McpWikiEntry[]);
    const hit = listed.find(item => item.rel === rel) ?? listed.find(item => !item.isDir && item.rel === withMd);
    if (hit?.isDir) return { entry: 'folder', rel };
    if (hit) {
      if (baseName(hit.rel) === TOPIC_FILE) return { entry: 'folder', rel: parentDir(hit.rel) };
      return { entry: /\.md$/i.test(hit.rel) ? 'page' : 'file', rel: hit.rel };
    }
    return null;
  }

  // 列不了目录：库里有东西落在它下面、或它是主题名，就当文件夹
  const prefix = `${rel}/`;
  const under = sources.topics.includes(rel)
    || (sources.pages ?? []).some(item => item.rel.startsWith(prefix))
    || sources.books.some(item => item.relPath?.startsWith(prefix))
    || sources.aliases.some(item => item.rel.startsWith(prefix));
  return under ? { entry: 'folder', rel } : null;
}

const fuzzyTitle = (item: FuzzyItem) =>
  (item.entry === 'folder' ? item.name : item.entry === 'book' ? item.book.title : item.page.title);

/** 候选的对外类型说法（同 kind 的取值）：主题 / 资料 / 页面 / 摘录 */
export const entryTypeLabel = (item: FuzzyItem) =>
  (item.entry === 'folder' ? '主题' : item.entry === 'book' ? BOOK_KIND : PAGE_TYPE_LABEL[item.page.type]);

/** 回传标识：路径；没落盘的资料（老布局）才给短 ID */
const fuzzyHandle = (item: FuzzyItem) =>
  (item.entry === 'folder'
    ? item.name
    : item.entry === 'book'
      ? item.book.relPath || bookShortId(item.book.id)
      : item.page.rel);

/**
 * 认一个位置：路径 → 短 ID → 标题模糊匹配。都认不出就抛 McpToolError（不命中给最接近的候选，
 * 重名列候选、每行带路径）。
 */
export async function resolveEntry(ref: string, sources: EntrySources, opts: ResolveOptions): Promise<ResolvedEntry> {
  const { lang } = opts;
  const found = await byPath(ref, sources);
  if (found) return found;

  if (/^b_/i.test(ref.trim())) {
    const book = bookById(ref, sources.books, lang);
    if (book) return { entry: 'book', rel: book.relPath ?? '', bookId: book.id, book };
  }

  const wanted = opts.fuzzy ?? ['folder', 'book', 'page'];
  const items: FuzzyItem[] = [
    ...(wanted.includes('folder') ? sources.topics.map(name => ({ entry: 'folder' as const, name })) : []),
    ...(wanted.includes('book') ? sources.books.map(book => ({ entry: 'book' as const, book })) : []),
    ...(wanted.includes('page')
      ? (sources.pages ?? []).filter(page => page.type !== 'question').map(page => ({ entry: 'page' as const, page }))
      : []),
  ];
  // 像路径的（带斜杠）按最后一段去扩展名再找：文件改过名、挪过地方时还能给出候选
  const text = ref.trim();
  const query = text.includes('/') ? baseName(normalizePath(text)).replace(/\.[^.]+$/, '') || text : text;
  const pathWord = pick(lang, { zh: '路径', en: 'path' });

  const picked = await pickNamed(query, items, {
    noun: wanted.length === 1 && wanted[0] === 'folder'
      ? pick(lang, { zh: '主题或文件夹', en: 'Topic or folder' })
      : pick(lang, { zh: '文件或文件夹', en: 'file or folder' }),
    param: opts.param,
    lang,
    kind: opts.kind,
    title: fuzzyTitle,
    typeLabel: entryTypeLabel,
    handle: fuzzyHandle,
    handleName: item => (item.entry === 'book' && !item.book.relPath ? pick(lang, { zh: '短 ID', en: 'short ID' }) : pathWord),
    facts: async (item): Promise<CandidateFacts> => {
      if (item.entry === 'folder') return { related: [] };
      if (item.entry === 'book') {
        const topic = topicOfRel(item.book.relPath);
        return {
          owner: topicOwnerText(topic && topic !== INBOX_DIR ? [topic] : [], lang),
          related: [],
          updatedAt: item.book.createdAt,
          timeVerb: pick(lang, { zh: '导入', en: 'imported' }),
        };
      }
      return wikiPageFacts(item.page, sources.pages ?? [], sources.books, opts.readBody, lang);
    },
  });
  if (picked.entry === 'folder') return { entry: 'folder', rel: picked.name };
  if (picked.entry === 'book') {
    return { entry: 'book', rel: picked.book.relPath ?? '', bookId: picked.book.id, book: picked.book };
  }
  return { entry: 'page', rel: picked.page.rel, page: picked.page };
}
