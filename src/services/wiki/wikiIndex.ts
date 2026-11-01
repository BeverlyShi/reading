/**
 * wikiIndex — 全库内存索引（问题导向知识库 · 批 2a）
 *
 * 把 wiki 根五个目录（questions / excerpts / concepts / entities / 输出）下的 .md 全读一遍，
 * 解析页头与正文链接，算出「每页是什么 + 链到谁 + 被谁链」。零新增存储，纯内存。
 *
 * 贵的只有扫盘：装配（重名裁决、出入链、警告）几百页也就毫秒级。所以拆成两段——
 * 全量重建读全库后装配，编辑保存只重读那一页、其余页复用上一轮的解析产物再装配一次。
 * 装配段共用，两条路径算出的索引一模一样，不会各自漂。
 *
 * 页面类型由目录决定；`CLAUDE.md` 与五目录之外的一切（含旧口径遗留的
 * `analyses/`）一律忽略，不报错。输出文档（`输出/`）一样能被 `[[ ]]` 链接、
 * 一样进关系图，只是不走审查，重名裁决也排在骨架页之后。IO 走注入的 ports，
 * 测试直接喂内存数据（参照 packages/core 的 retrieval ports 风格）。
 *
 * 遗留：`sources/` 是已退役的内容总结。界面用的索引（buildWikiIndex / updateWikiIndexPage）不收它；
 * 只有迁移（migrateSourcePages）经 withLegacySourcePages 把盘上还没迁走的旧页并进来，
 * 好按同一套名字解析算出谁链着它们，迁完改写引用。
 */

import { stripBlockId } from './blockIds';
import { parsePage, type QuestionStatus } from './frontmatter';
import { extractLinks, normalizeLinkRel, normalizeLinkTarget } from './links';
import { listTree, readFile, type WikiEntry } from './wikiService';
import { bookIdFromTarget, collectReferenceBooks } from './bookReference';
import { feedItemIdFromTarget } from '@/services/digest/feedReference';
import { parseNativeTopic } from './nativeTopic';
import { wikiLinkRegExp } from '@reading/core/wikiMarkup';
import { findModuleFences, parseIndentedModuleFence } from '@reading/core/wikiModuleFence';
import { findPhotoFences } from '@reading/core/wikiPhotoFence';
import { findAppFences } from '@reading/core/wikiAppFence';
import i18n from '@/i18n';

export type WikiPageType = 'question' | 'excerpt' | 'concept' | 'entity' | 'output';

/** 遗留：`sources/` 下待迁移的旧内容总结。只出现在迁移用的索引里（见 withLegacySourcePages） */
export type LegacySourceType = 'source';

/** 迁移用索引里的页面类型：界面五类加上待迁移的旧页 */
export type LegacyAwarePageType = WikiPageType | LegacySourceType;

/** 遗留内容总结的目录 */
export const LEGACY_SOURCE_DIR = 'sources';

/** 输出文档所在目录（相对 wiki 根）；常量落在这儿，outputService 从这里取，免得两边互相 import */
// i18n-exception: wiki 里的文件夹名（落盘数据）
export const OUTPUT_DIR = '输出';

/**
 * 目录 → 页面类型；数组顺序同时是跨目录重名时的裁决顺序。
 * 输出排最后：输出文档与骨架页同名时，链接指向骨架页那一边。
 */
const DIR_TYPES: Array<[string, LegacyAwarePageType]> = [
  ['questions', 'question'],
  // 遗留：排位保持内容总结在时的样子，迁移期间的重名裁决与原来一致
  [LEGACY_SOURCE_DIR, 'source'],
  ['excerpts', 'excerpt'],
  ['concepts', 'concept'],
  ['entities', 'entity'],
  [OUTPUT_DIR, 'output'],
];

/** 重名裁决用的类型优先级——建索引与视图层解析链接共用同一份顺序 */
export const PAGE_TYPE_ORDER: LegacyAwarePageType[] = DIR_TYPES.map(([, t]) => t);

const LIVE_TYPES: WikiPageType[] = ['question', 'excerpt', 'concept', 'entity', 'output'];
const LEGACY_AWARE_TYPES: LegacyAwarePageType[] = [...LIVE_TYPES, 'source'];

const IGNORED_NAMES = ['CLAUDE.md'];

export interface WikiPage<T extends LegacyAwarePageType = WikiPageType> {
  rel: string;
  type: T;
  /** 文件名去扩展名——链接与展示都用它 */
  title: string;
  status: QuestionStatus;
  createdAt: string | null;
  /** 文件修改时间（毫秒），来自列树；取不到就只剩 createdAt 可显示 */
  mtimeMs: number | null;
  mergedFrom: string[];
  /** 总结 / 概念 / 实体属于哪个主题（页头 topic，老页读 relations.parent 第一个）；其余类型为 null */
  topic: string | null;
  /** 页头里还留着老的 relations 块，待 migratePageRelations 迁 */
  legacyRelations?: boolean;
  /** 摘录页页头的 book_id（遗留的内容总结也写它） */
  bookId: string | null;
  /** 主题、概念、实体页头直接关联的原书 id */
  bookIds?: string[];
  /** 正文知识引用的书籍上下文，不等于显式关联原书。 */
  referenceBooks?: Record<string, string>;
  /** 主题页：研究笔记已删、主题保留（原生信封的 `noResearchNote`）。工作台与主标签只看它 */
  noResearchNote?: boolean;
  /** 正文首段的一行摘要（已去掉链接语法与行内标记，最多 SUMMARY_MAX 字）；没有正文就是空串 */
  summary: string;
  /** 正文链接里解析成功的目标（rel） */
  outLinks: string[];
  /** 正文里链到但库中找不到的名字（保留原名） */
  danglingLinks: string[];
  /** 正文链接的原始名字（含悬空的），给增量重建留的解析产物，免得为别的页再读一次盘 */
  linkNames: string[];
  /** 该页页头解析出的警告（不带 rel 前缀），同样是给增量重建留的 */
  parseWarnings: string[];
}

export interface WikiIndex<T extends LegacyAwarePageType = WikiPageType> {
  byRel: Map<string, WikiPage<T>>;
  byType: Record<T, WikiPage<T>[]>;
  /** rel → 正文链到它的页面 rel[]（由 outLinks 反推；页头的 topic 是归属，不算链接） */
  backlinks: Map<string, string[]>;
  /** book id → 摘录页 rel；摘录页页头同样写 book_id，一份资料正常只有一页 */
  bookIdToExcerpts: Map<string, string[]>;
  warnings: string[];
  /** 本轮读取失败被跳过的页；增量重建要把它们原样传下去，警告才不会凭空消失 */
  readFailures: string[];
}

/** 迁移用索引：界面五类之外还收着盘上待迁移的旧内容总结 */
export type LegacyAwareWikiIndex = WikiIndex<LegacyAwarePageType>;

/** 索引要的两件 IO——产品侧接 Tauri 命令，测试侧喂内存数据 */
export interface WikiIndexPorts {
  listTree: () => Promise<WikiEntry[]>;
  readFile: (rel: string) => Promise<string>;
}

export function emptyWikiIndex(): WikiIndex {
  return emptyIndexOf(LIVE_TYPES);
}

function emptyIndexOf<T extends LegacyAwarePageType>(types: readonly T[]): WikiIndex<T> {
  return {
    byRel: new Map(),
    byType: Object.fromEntries(types.map(type => [type, []])) as unknown as Record<T, WikiPage<T>[]>,
    backlinks: new Map(),
    bookIdToExcerpts: new Map(),
    warnings: [],
    readFailures: [],
  };
}

/** 产品侧 ports：磁盘操作全走 Rust 命令（非桌面环境下 listTree 返回空，索引即空） */
export function createWikiIndexPorts(root: string): WikiIndexPorts {
  return {
    listTree: () => listTree(root),
    readFile: (rel: string) => readFile(root, rel),
  };
}

/** 不论新旧，目录认得的页面类型（含遗留的 `sources/`） */
function legacyAwareTypeOf(rel: string): LegacyAwarePageType | null {
  if (!rel.toLowerCase().endsWith('.md')) return null;
  const segs = rel.split('/');
  const name = segs[segs.length - 1];
  if (IGNORED_NAMES.includes(name)) return null;
  const dir = segs[0];
  if (dir === OUTPUT_DIR) return segs.length === 2 ? 'output' : null;
  return DIR_TYPES.find(([d]) => d === dir)?.[1] ?? null;
}

/**
 * 五目录之内的 .md 才进索引；固定页与目录外的一切（含遗留的 `sources/`）忽略。
 * 骨架目录连子目录一起认，`输出/` 只认直接挂着的文件（与 isOutputRel 同一口径）。
 */
export function pageTypeOf(rel: string): WikiPageType | null {
  const type = legacyAwareTypeOf(rel);
  return type === 'source' ? null : type;
}

/** 遗留：这个文件是不是 `sources/` 下待迁移的旧内容总结 */
export function isLegacySourceRel(rel: string): boolean {
  return legacyAwareTypeOf(rel) === 'source';
}

function titleOf(rel: string): string {
  return (rel.split('/').pop() ?? '').replace(/\.md$/i, '');
}

/**
 * 一页的解析产物：读盘＋解析这一步的全部输出，装配段只吃它。
 * 读失败的页也占一格（failed），因为它要出警告、且增量重建时得原样传下去。
 */
type PageSeed =
  | { rel: string; failed: true }
  | {
      rel: string;
      failed?: false;
      type: LegacyAwarePageType;
      title: string;
      status: QuestionStatus;
      createdAt: string | null;
      mtimeMs: number | null;
      mergedFrom: string[];
      topic: string | null;
      legacyRelations?: boolean;
      bookId: string | null;
      bookIds: string[];
      referenceBooks?: Record<string, string>;
      noResearchNote?: boolean;
      summary: string;
      linkNames: string[];
      parseWarnings: string[];
    };

/** 摘要长度：列表里一行放得下的量，超出截断（不补省略号，UI 自己截） */
const SUMMARY_MAX = 80;

/** 不像正文的行：空行、标题、列表项、围栏、图片、分隔线——摘要从第一行正文取 */
const SUMMARY_SKIP = /^(?:#{1,6}[ \t]|[-*+][ \t]|\d+[.)][ \t]|:{3}|```|---|!\[)/;

/** 模块代码块整段换成一行「自定义模块：标题」：源码动辄几百 KB，不能拿去做摘要或匹配。照片模块换成「照片网格」，应用块换成「应用」 */
export function labelModules(body: string): string {
  let out = '';
  let from = 0;
  const modules = findModuleFences(body).map(fence => ({ ...fence, kind: 'module' as const }));
  const photos = findPhotoFences(body).map(fence => ({ ...fence, kind: 'photos' as const }));
  const apps = findAppFences(body).map(fence => ({ ...fence, kind: 'app' as const }));
  for (const fence of [...modules, ...photos, ...apps].sort((a, b) => a.start - b.start)) {
    const title = fence.kind === 'module' ? parseIndentedModuleFence(fence.raw)?.attrs.title : undefined;
    const label = fence.kind === 'photos' ? i18n.t('editor:photoModule.title')
      : fence.kind === 'app' ? i18n.t('editor:appModule.title')
      : typeof title === 'string' && title.trim()
        ? i18n.t('editor:module.placeholderWithTitle', { title: title.trim() })
        : i18n.t('editor:module.placeholder');
    out += body.slice(from, fence.start) + /^ */.exec(fence.raw)![0] + label;
    from = fence.end;
  }
  return out + body.slice(from);
}

/**
 * 正文首段的一行摘要：跳过不像正文的行，把链接语法换成看得懂的字。
 * 只给列表里那一行灰字用，不求精确——渲染不了的语法宁可丢掉也不显示原始标记。
 */
function summaryFromBody(body: string): string {
  for (const raw of labelModules(body).split(/\r?\n/)) {
    const line = stripBlockId(raw.trim()).trim();
    if (!line || SUMMARY_SKIP.test(line)) continue;
    // 空段落占位（`&nbsp;` 或字面不换行空格）不是正文
    if (line === '&nbsp;' || line === '\u00a0') continue;
    const text = line
      // `[[页|别名]]` 显示别名，`[[页#^id]]` / `[[页]]` 显示页名
      .replace(wikiLinkRegExp(), (_, inner: string) => {
        const [target, alias] = inner.split('|');
        return (alias ?? target.replace(/#.*$/, '')).trim();
      })
      .replace(/[*`]/g, '')
      .trim();
    if (text) return text.slice(0, SUMMARY_MAX);
  }
  return '';
}

function seedFromText(rel: string, text: string, mtimeMs: number | null): Exclude<PageSeed, { failed: true }> {
  const parsed = parsePage(text);
  const native = parseNativeTopic(text);
  return {
    rel,
    type: legacyAwareTypeOf(rel)!,
    title: titleOf(rel),
    status: parsed.meta.status,
    createdAt: parsed.meta.createdAt,
    mtimeMs,
    mergedFrom: parsed.meta.mergedFrom,
    topic: parsed.meta.topic,
    ...(parsed.meta.legacyRelations ? { legacyRelations: true } : {}),
    bookId: parsed.meta.bookId,
    bookIds: parsed.meta.bookIds,
    referenceBooks: native ? collectReferenceBooks(native.doc) : {},
    ...(native?.noResearchNote === true ? { noResearchNote: true } : {}),
    summary: summaryFromBody(parsed.body),
    linkNames: extractLinks(parsed.body),
    parseWarnings: parsed.warnings,
  };
}

type LinkFields = Pick<WikiPage<LegacyAwarePageType>, 'title' | 'linkNames' | 'topic' | 'bookId'> & { bookIds?: string[] };

function signatureOf(fields: LinkFields): string {
  return JSON.stringify([fields.title, fields.linkNames, fields.topic, fields.bookId, fields.bookIds ?? []]);
}

/**
 * 一页全文的「链接签名」：只含会改变关系图的那几样（正文链接名、页头关系、归属书、标题）。
 * 编辑中的草稿拿它比对，签名没变就不必为了打字重新装配全库索引。
 */
export function linkSignature(rel: string, text: string): string {
  return signatureOf(seedFromText(rel, text, null));
}

/** 索引里现有那一页的链接签名，与 linkSignature 同一口径 */
export function pageLinkSignature(page: WikiPage<LegacyAwarePageType>): string {
  return signatureOf(page);
}

/**
 * 装配段：seed 列表（树序）→ 索引。纯内存、几百页也是毫秒级，
 * 所以全量与单页增量共用这一段，两条路径的语义不会漂。
 * 界面索引的 seed 里没有遗留页（pageTypeOf 不收），装出来的就只有五类，见 assembleWikiIndex。
 */
function assembleIndex(seeds: PageSeed[], types: readonly LegacyAwarePageType[]): LegacyAwareWikiIndex {
  const index = emptyIndexOf(types) as LegacyAwareWikiIndex;

  // 第一遍：落页对象与链接名（链接此时还是名字，全库齐了才能解析成 rel）
  const rawLinks = new Map<string, string[]>();
  for (const seed of seeds) {
    if (seed.failed) {
      index.readFailures.push(seed.rel);
      // i18n-exception: 索引诊断信息（warnings），不显示在界面上
      index.warnings.push(`${seed.rel}: 读取失败，已跳过`);
      continue;
    }
    const { rel, type } = seed;
    for (const w of seed.parseWarnings) index.warnings.push(`${rel}: ${w}`);
    const page: WikiPage<LegacyAwarePageType> = {
      rel,
      type,
      title: seed.title,
      status: seed.status,
      createdAt: seed.createdAt,
      mtimeMs: seed.mtimeMs,
      mergedFrom: seed.mergedFrom,
      topic: seed.topic,
      ...(seed.legacyRelations ? { legacyRelations: true } : {}),
      bookId: seed.bookId,
      bookIds: seed.bookIds,
      referenceBooks: seed.referenceBooks ?? {},
      ...(seed.noResearchNote ? { noResearchNote: true } : {}),
      summary: seed.summary,
      outLinks: [],
      danglingLinks: [],
      linkNames: seed.linkNames,
      parseWarnings: seed.parseWarnings,
    };
    index.byRel.set(rel, page);
    index.byType[type].push(page);
    rawLinks.set(rel, seed.linkNames);
    if (page.type === 'excerpt' && page.bookId) {
      const excerpts = index.bookIdToExcerpts.get(page.bookId);
      if (excerpts) excerpts.push(rel);
      else index.bookIdToExcerpts.set(page.bookId, [rel]);
    }
  }

  for (const list of Object.values(index.byType)) {
    list.sort((a, b) => a.title.localeCompare(b.title, 'zh'));
  }

  // 第二遍：名字 → rel。同目录优先，其次按 questions→（遗留 sources）→excerpts→concepts→entities→输出 取第一个。
  const byName = new Map<string, WikiPage<LegacyAwarePageType>[]>();
  for (const page of index.byRel.values()) {
    const bucket = byName.get(page.title);
    if (bucket) bucket.push(page);
    else byName.set(page.title, [page]);
  }
  for (const bucket of byName.values()) {
    bucket.sort((a, b) => {
      const ta = DIR_TYPES.findIndex(([, t]) => t === a.type);
      const tb = DIR_TYPES.findIndex(([, t]) => t === b.type);
      return ta !== tb ? ta - tb : a.rel.localeCompare(b.rel);
    });
  }
  const warnedNames = new Set<string>();
  const resolve = (name: string, from: WikiPage<LegacyAwarePageType>): string | null => {
    const rel = normalizeLinkRel(name);
    if (rel) {
      const exact = index.byRel.get(rel) ?? (!rel.toLowerCase().endsWith('.md') ? index.byRel.get(`${rel}.md`) : undefined);
      if (exact) return exact.rel;
    }
    const bucket = byName.get(normalizeLinkTarget(name));
    if (!bucket || bucket.length === 0) return null;
    const hit = bucket.find(p => p.type === from.type) ?? bucket[0];
    if (bucket.length > 1 && !warnedNames.has(name)) {
      warnedNames.add(name);
      // i18n-exception: 索引诊断信息（warnings），不显示在界面上；现有测试断言中文
      index.warnings.push(`「${name}」跨目录重名（${bucket.map(p => p.rel).join(' / ')}），按同目录优先解析`);
    }
    return hit.rel;
  };

  // 第三遍：落 outLinks / 悬空链接，并由 outLinks 反推入链
  const backlinks = new Map<string, Set<string>>();
  const addBacklink = (target: string, from: string) => {
    if (target === from) return; // 自引不算入链
    const set = backlinks.get(target);
    if (set) set.add(from);
    else backlinks.set(target, new Set([from]));
  };

  for (const page of index.byRel.values()) {
    for (const name of rawLinks.get(page.rel) ?? []) {
      // 书角标、订阅条目角标指的不是 wiki 页：既不连边，也不算悬空链接
      if (bookIdFromTarget(name) || feedItemIdFromTarget(name)) continue;
      const target = resolve(name, page);
      if (target) {
        if (!page.outLinks.includes(target)) page.outLinks.push(target);
        addBacklink(target, page.rel);
      } else if (!page.danglingLinks.includes(name)) {
        page.danglingLinks.push(name);
      }
    }
  }

  for (const [rel, set] of backlinks) {
    index.backlinks.set(rel, [...set].sort((a, b) => a.localeCompare(b)));
  }

  return index;
}

/** 界面索引：seed 里没有遗留页，五类之外的键不存在 */
function assembleWikiIndex(seeds: PageSeed[]): WikiIndex {
  return assembleIndex(seeds, LIVE_TYPES) as WikiIndex;
}

/** 索引里现有一页 → seed（增量重建与并入遗留页时复用上一轮的解析产物） */
function seedOfPage(page: WikiPage<LegacyAwarePageType>): PageSeed {
  return {
    rel: page.rel,
    type: page.type,
    title: page.title,
    status: page.status,
    createdAt: page.createdAt,
    mtimeMs: page.mtimeMs,
    mergedFrom: page.mergedFrom,
    topic: page.topic,
    legacyRelations: page.legacyRelations,
    bookId: page.bookId,
    bookIds: page.bookIds ?? [],
    referenceBooks: page.referenceBooks,
    noResearchNote: page.noResearchNote,
    summary: page.summary,
    linkNames: page.linkNames,
    parseWarnings: page.parseWarnings,
  };
}

/**
 * 遗留：界面索引并上盘上待迁移的旧内容总结（rel 须在 `sources/` 下，其余忽略），供迁移用——
 * 名字解析、反链按同一套装配算，谁链着旧页、旧页链着谁都和内容总结还在时一样。
 */
export function withLegacySourcePages(index: WikiIndex, legacy: Array<{ rel: string; text: string }>): LegacyAwareWikiIndex {
  const seeds: PageSeed[] = [...index.byRel.values()].map(seedOfPage);
  for (const failed of index.readFailures) seeds.push({ rel: failed, failed: true });
  for (const { rel, text } of legacy) {
    if (isLegacySourceRel(rel) && !index.byRel.has(rel)) seeds.push(seedFromText(rel, text, null));
  }
  return assembleIndex(seeds, LEGACY_AWARE_TYPES);
}

/**
 * 全量重建索引。读失败的单个文件跳过并留 warning，不影响其余页面。
 */
export async function buildWikiIndex(ports: WikiIndexPorts): Promise<WikiIndex> {
  // 列目录失败不能伪装成空库：地图会依据完整索引清理已删除节点的坐标。
  const tree = await ports.listTree();
  const files = tree.filter(e => !e.isDir && pageTypeOf(e.relPath) !== null);

  const texts = await Promise.all(files.map(async f => {
    try {
      return { rel: f.relPath, mtimeMs: f.mtimeMs ?? null, text: await ports.readFile(f.relPath) };
    } catch {
      return { rel: f.relPath, mtimeMs: f.mtimeMs ?? null, text: null };
    }
  }));

  return assembleWikiIndex(texts.map(({ rel, mtimeMs, text }) =>
    text === null ? { rel, failed: true } : seedFromText(rel, text, mtimeMs)));
}

/**
 * 单页增量重建：只有这一页重新解析，其余页复用上一轮的解析产物，再走一遍装配段。
 * 编辑保存后走这条，省掉全量扫盘；外部工具直接改盘仍由 focus 时的全量刷新兜底。
 */
export function updateWikiIndexPage(
  prev: WikiIndex,
  rel: string,
  text: string,
  mtimeMs: number | null,
): WikiIndex {
  if (pageTypeOf(rel) === null) return prev;

  const seeds: PageSeed[] = [];
  let replaced = false;
  for (const page of prev.byRel.values()) {
    if (page.rel === rel) {
      seeds.push(seedFromText(rel, text, mtimeMs));
      replaced = true;
    } else {
      seeds.push(seedOfPage(page));
    }
  }
  // 读失败的页在上一轮没有页对象，树序无从恢复，只能补在末尾：
  // 它们的警告位置因此可能与全量重建不同，仅此而已，索引内容不受影响
  for (const failed of prev.readFailures) {
    if (failed !== rel) seeds.push({ rel: failed, failed: true });
  }
  if (!replaced) seeds.push(seedFromText(rel, text, mtimeMs));

  return assembleWikiIndex(seeds);
}
