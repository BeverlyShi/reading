/**
 * 起名与新文件内容（从界面 src/services/topics/{createTopic,createOutput,pageFiles,renameOutput}.ts、
 * src/services/sources/{bookFolders,bookRefs,sourceFiles}.ts 搬来的纯函数，任务 14）：知识库服务的写入命令与界面同一份规则。
 */
import type { WikiIndex } from '../wikiIndex/build.js';
import { OUTPUT_DIR } from '../wikiIndex/build.js';
import { setQuestionBookIds, yamlListValue, type QuestionStatus } from '../wikiIndex/frontmatter.js';
import { excerptRelForSource, legacyTopicRelOf, SOURCE_REF_FILE_SUFFIX, SOURCE_REF_TYPE, TOPIC_FILE, topicDirOf, topicRelOf } from '../wikiIndex/layout.js';
import { serializeNativeTopic, type NativeTopicDocument } from '../service/migrations/nativeTopic.js';
import type { WriteLang } from './messages.js';

// ── 标题 ─────────────────────────────────────────────────────────────────────

/** 文件名里不能出现的字符：路径分隔符与各平台保留符号 */
export const ILLEGAL_TITLE_CHARS = /[/\\:*?"<>|]/;

export function isValidTopicTitle(title: string): boolean {
  return title.trim() !== '' && !ILLEGAL_TITLE_CHARS.test(title) && !title.startsWith('.');
}

/** 名字最长多少字（按字符计，不按 UTF-16 码元） */
export const NAME_MAX = 80;

/** 留给 wiki 根规范文件的名字：`CLAUDE.md` 在任何目录下都不进索引 */
const RESERVED_NAME = 'claude';

const fold = (name: string) => name.trim().toLowerCase();

/** 本地日期 YYYY-MM-DD */
export function formatDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 保留名：留给 wiki 根规范文件，不分大小写 */
export function isReservedPageName(name: string): boolean {
  return fold(name) === RESERVED_NAME;
}

/** 随手写的名字 → 能当文件名的页面名：非法字符换成空格，连续空白合一，去掉开头的点，最长 80 字；可能为空 */
export function cleanPageTitle(raw: string): string {
  const cleaned = raw
    .replace(new RegExp(ILLEGAL_TITLE_CHARS.source, 'g'), ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .trim();
  return Array.from(cleaned).slice(0, NAME_MAX).join('').trim();
}

/** 文件树 → 页面名：去目录与扩展名（`.tiptap.json` 整段去掉）。excludeRels 给了就跳过这些路径 */
export function treeFileTitles(
  entries: Iterable<{ relPath: string; name: string; isDir: boolean }>,
  excludeRels?: { has: (rel: string) => boolean },
): string[] {
  const titles: string[] = [];
  for (const entry of entries) {
    if (entry.isDir || excludeRels?.has(entry.relPath)) continue;
    const name = entry.relPath.split('/').pop() ?? entry.name;
    titles.push(name.endsWith('.tiptap.json') ? name.slice(0, -'.tiptap.json'.length) : name.replace(/\.[^.]*$/, ''));
  }
  return titles;
}

// ── 主题 ─────────────────────────────────────────────────────────────────────

/** 新主题落在哪：已迁到「主题即文件夹」的根落 `<题>/主题.md`，否则照旧 `questions/<题>.md` */
export function topicRelForLayout(layoutV2: boolean, title: string): string {
  return layoutV2 ? topicRelOf(title) : legacyTopicRelOf(title);
}

/** 新主题页头：frontmatter 口径见 wiki 根的 CLAUDE.md */
export function questionTemplate(status: QuestionStatus, today: Date = new Date()): string {
  return `---\nstatus: ${status}\ncreated_at: ${formatDay(today)}\nbook_ids: []\n---\n`;
}

/** 新主题的原生信封：模板页头 + 空正文，开局就带 noResearchNote（主题是容器、没有正文） */
export function newTopicDocument(status: QuestionStatus, today?: Date): NativeTopicDocument {
  return {
    format: 'reading-topic',
    version: 1,
    head: questionTemplate(status, today),
    doc: { type: 'doc', content: [{ type: 'paragraph' }] },
    noResearchNote: true,
  };
}

/** 原生主题文档的完整文本；bookIds 非空时写进页头的 book_ids */
export function topicFileContent(status: QuestionStatus, bookIds: string[] = [], today?: Date): string {
  const content = serializeNativeTopic(newTopicDocument(status, today));
  return bookIds.length > 0 ? setQuestionBookIds(content, bookIds) : content;
}

// ── 总结（页面） ─────────────────────────────────────────────────────────────

/** 新建页面的默认名：按新建当时的界面语言起，之后不随语言变 */
export const UNTITLED_OUTPUT_NAMES: Record<WriteLang, string> = {
  zh: '未命名页面', // i18n-exception: 落盘的默认文件名
  en: 'Untitled page',
};
/** 盘上存量文件的起名前缀，只用来识别 */
const LEGACY_UNTITLED = ['未命名文档', '未命名总结', 'Untitled summary'];
const UNTITLED_PREFIXES = [...Object.values(UNTITLED_OUTPUT_NAMES), ...LEGACY_UNTITLED];

/** 标题是不是新建时自动起的名字（中英默认名与旧前缀，可带重名序号） */
export function isUntitledOutputTitle(title: string): boolean {
  return UNTITLED_PREFIXES.some(name => title === name || new RegExp(`^${name} \\d+$`).test(title));
}

/** 第一个没被占用的页面路径；name 是起名前缀，重名依次加 2、3 */
export function nextOutputRel(taken: Iterable<string>, name: string, dir: string = OUTPUT_DIR): string {
  const used = new Set([...taken].map(rel => rel.toLowerCase()));
  for (let n = 1; ; n++) {
    const file = `${n === 1 ? name : `${name} ${n}`}.md`;
    // 新布局主题文件夹里的「主题.md」是主题本身，页面不能叫这个名字
    if (dir !== OUTPUT_DIR && file === TOPIC_FILE) continue;
    const rel = `${dir}/${file}`;
    if (!used.has(rel.toLowerCase())) return rel;
  }
}

/** 新布局页面的初始内容：归属看文件夹，页头只记 created_at */
export function folderOutputFileContent(today: Date = new Date()): string {
  return `---\ncreated_at: ${formatDay(today)}\n---\n\n`;
}

/** 老布局页面的初始内容：页头 topic 写主题，正文留空 */
export function outputFileContent(topicTitle: string): string {
  return `---\ntopic: ${yamlListValue(topicTitle)}\n---\n\n`;
}

export type OutputRenamePlan =
  | { kind: 'same' }
  | { kind: 'case' }
  | { kind: 'invalid' }
  | { kind: 'taken'; title: string }
  | { kind: 'rename'; title: string; rel: string };

function fileTitleOf(rel: string): string {
  return (rel.split('/').pop() ?? '').replace(/\.md$/i, '');
}

function dirPrefix(rel: string): string {
  return rel.slice(0, rel.lastIndexOf('/') + 1);
}

/** 用户 / 助手给的新名字 → 该怎么改（口径同界面 renameOutput.planOutputRename）。tree = 文件树 */
export function planOutputRename({ index, tree, rel, input, lang }: {
  index: WikiIndex;
  tree: Iterable<{ relPath: string; name: string; isDir: boolean }>;
  rel: string;
  input: string;
  lang: WriteLang;
}): OutputRenamePlan {
  const current = fileTitleOf(rel);
  let title = cleanPageTitle(input);
  if (title === current) return { kind: 'same' };
  const entries = [...tree];
  if (!title) {
    if (isUntitledOutputTitle(current)) return { kind: 'same' };
    const taken = [...index.byRel.keys(), ...entries.map(entry => entry.relPath)].filter(item => item !== rel);
    title = fileTitleOf(nextOutputRel(taken, UNTITLED_OUTPUT_NAMES[lang]));
    if (title === current) return { kind: 'same' };
  }
  const low = title.toLowerCase();
  if (low === current.toLowerCase()) return { kind: 'case' };
  if (isReservedPageName(title)) return { kind: 'invalid' };

  const folder = !rel.startsWith(`${OUTPUT_DIR}/`);
  const topicDir = folder ? topicDirOf(rel) : null;
  for (const page of index.byRel.values()) {
    // 新布局不同主题允许同名：只和同一个主题（待整理里的只和同一个文件夹）里的页比
    if (folder && (topicDirOf(page.rel) !== topicDir || (!topicDir && dirPrefix(page.rel) !== dirPrefix(rel)))) continue;
    if (page.rel !== rel && page.title.toLowerCase() === low) return { kind: 'taken', title: page.title };
  }
  const sameDir = folder ? dirPrefix(rel) : `${OUTPUT_DIR}/`;
  const files = entries.filter(entry => entry.relPath !== rel && !entry.isDir && dirPrefix(entry.relPath) === sameDir);
  const hit = treeFileTitles(files).find(name => name.toLowerCase() === low);
  if (hit !== undefined) return { kind: 'taken', title: hit };
  return { kind: 'rename', title, rel: `${dirPrefix(rel)}${title}.md` };
}

// ── 资料、替身 ───────────────────────────────────────────────────────────────

/** 文件名里不能出现的字符（含控制符） */
const ILLEGAL_FILE_CHARS = /[/\\:*?"<>|\u0000-\u001f]/g;
const FILE_NAME_MAX = 80;

/** 资料没有可用标题时的默认页面名 */
export const UNTITLED_BOOK_PAGE_NAMES: Record<WriteLang, string> = {
  zh: '未命名资料', // i18n-exception: 落盘的默认文件名
  en: 'Untitled source',
};

/** 任意标题 → 安全的文件名（不含扩展名）；清洗完为空用 fallback */
export function safeFileName(raw: string, fallback: string): string {
  const cleaned = raw.replace(ILLEGAL_FILE_CHARS, ' ').replace(/\s+/g, ' ').replace(/^[\s.]+|[\s.]+$/g, '');
  const clipped = Array.from(cleaned).slice(0, FILE_NAME_MAX).join('').replace(/[\s.]+$/g, '');
  return clipped || fallback;
}

/** 文件名拆成名字与扩展名（文件夹 / 没有扩展名的扩展名为空） */
function splitExt(name: string): [string, string] {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
}

/**
 * dir 里一个放得下 name 的位置：撞了试「名字 2」「名字 3」……（不分大小写）。原文旁边的摘录页也要空着。
 * 用掉的位置记进 taken（小写）。
 */
export function freeSourceRel(dir: string, name: string, taken: Set<string>): string {
  const [base, ext] = splitExt(name);
  for (let n = 1; ; n++) {
    const file = n === 1 ? name : `${base} ${n}${ext}`;
    const rel = dir ? `${dir}/${file}` : file;
    const excerpt = excerptRelForSource(rel);
    if (taken.has(rel.toLowerCase()) || taken.has(excerpt.toLowerCase())) continue;
    taken.add(rel.toLowerCase());
    taken.add(excerpt.toLowerCase());
    return rel;
  }
}

/** 替身文件的内容：只记书 id。正文一句话是给直接读文件夹的外部助手看的 */
export function bookRefContent(book: { id: string; title: string }): string {
  return `---\ntype: ${SOURCE_REF_TYPE}\nbook_id: ${book.id}\n---\n\n${JSON.stringify(book.title)} is stored in another topic. Read it by book_id with browse_topics.\n`;
}

/** dir 里替身文件的位置，撞名试「名字 引用 2.md」 */
export function freeRefRel(dir: string, title: string, taken: ReadonlySet<string>, lang: WriteLang): string {
  const base = `${safeFileName(title, UNTITLED_BOOK_PAGE_NAMES[lang])}${SOURCE_REF_FILE_SUFFIX}`;
  for (let n = 1; ; n++) {
    const rel = `${dir}/${n === 1 ? base : `${base} ${n}`}.md`;
    if (!taken.has(rel.toLowerCase())) return rel;
  }
}

/** 摘录页 / 遗留内容总结的初始正文：created_at + book_id */
export function excerptPageContent(bookId: string, today: Date = new Date()): string {
  return `---\ncreated_at: ${formatDay(today)}\nbook_id: ${bookId}\n---\n\n`;
}

/** 资料标题 → 按资料起名的页面的文件名（撞名加「 2」「 3」，不分大小写） */
export function bookPageFileName(bookTitle: string, takenTitles: Iterable<string>, lang: WriteLang): string {
  const base = cleanPageTitle(bookTitle) || UNTITLED_BOOK_PAGE_NAMES[lang];
  const used = new Set([...takenTitles].map(fold));
  used.add(RESERVED_NAME);
  let name = base;
  for (let n = 2; used.has(fold(name)); n++) name = `${base} ${n}`;
  return name;
}

/** `[[book:<id>]]`：书引用的写法（同界面 bookReference.bookCitationRaw） */
export function bookCitationRaw(bookId: string): string {
  return `[[book:${bookId}]]`;
}
