/**
 * 2026-12：本文件的实现搬进了 @reading/core/wikiIndex（build.ts），知识库服务建索引与界面共用一份。
 * 界面这一侧只留：注入编辑器的原生文档转写与界面语言的模块名，外加读盘的 ports（走 Rust 命令）。
 *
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
 * 主题即文件夹（批 1）：新布局下页面类型按位置 + 页头 `type:` 判断（见 pageTypeOf），老目录规则原样保留，
 * 两种布局在同一份索引里并存。主题文件夹集合来自列树，原文归属（主题页的 bookIds）来自书库的 rel_path。
 *
 * 遗留：`sources/` 是已退役的内容总结。界面用的索引（buildWikiIndex / updateWikiIndexPage）不收它；
 * 只有迁移（migrateSourcePages）经 withLegacySourcePages 把盘上还没迁走的旧页并进来，
 * 好按同一套名字解析算出谁链着它们，迁完改写引用。
 */

import { parsePage, type NativeReader, type QuestionStatus } from './frontmatter.js';
import {
  EXCERPT_FILE_SUFFIX, fileBaseOfRel, INBOX_DIR, isFolderTopicRel, pageTitleOfRel, SOURCE_REF_TYPE, topicDirOf, topicDirsOfTree,
} from './layout.js';
import { extractLinks, normalizeLinkRel, normalizeLinkTarget } from './links.js';
import { parseNativeTopicEnvelope, readNativeTopicForIndex, type DocNode } from './nativeDoc.js';
import { bookIdFromTarget, collectReferenceBooks, feedItemIdFromTarget, stripBlockId } from './refs.js';
import { wikiLinkRegExp } from '../wikiMarkup.js';
import { findModuleFences, parseIndentedModuleFence } from '../wikiModuleFence.js';
import { findPhotoFences } from '../wikiPhotoFence.js';

/** 模块代码块在摘要里换成的一行字（界面按界面语言给；core 默认中文） */
export interface ModuleLabels {
  photo: string;
  module: (title: string | null) => string;
}

// i18n-exception: 默认取中文（与界面中文文案一致）；界面与服务按界面语言注入
export const ZH_MODULE_LABELS: ModuleLabels = {
  photo: '照片网格',
  module: title => (title ? `自定义模块：${title}` : '自定义模块'),
};

export const EN_MODULE_LABELS: ModuleLabels = {
  photo: 'Photo grid',
  module: title => (title ? `Custom module: ${title}` : 'Custom module'),
};

/**
 * 解析里随宿主而变的三样：原生主题文档的正文怎么转（界面用编辑器那套逐字节保真，服务用 core 轻量转写）、
 * 原生信封怎么认（界面另校验资料夹）、模块在摘要里叫什么（界面语言）。其余口径两边一份。
 */
export interface IndexParser {
  native: NativeReader;
  envelope: (text: string) => { doc: DocNode; noResearchNote?: boolean } | null;
  labels: ModuleLabels;
}

export const DEFAULT_INDEX_PARSER: IndexParser = {
  native: readNativeTopicForIndex,
  envelope: parseNativeTopicEnvelope,
  labels: ZH_MODULE_LABELS,
};

/** 列树的一项（core/wiki 的 wikiListTree 与界面的 listTree 都是这个形状的超集） */
export interface IndexTreeEntry {
  relPath: string;
  isDir: boolean;
  mtimeMs?: number | null;
}

export type WikiPageType = 'question' | 'excerpt' | 'output';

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
  // 老布局的概念 / 实体目录：概念页、实体页已经取消，里面的页按总结算（迁新布局时当总结搬）
  ['concepts', 'output'],
  ['entities', 'output'],
  [OUTPUT_DIR, 'output'],
];

/** 重名裁决用的类型优先级——建索引与视图层解析链接共用同一份顺序 */
export const PAGE_TYPE_ORDER: LegacyAwarePageType[] = DIR_TYPES.map(([, t]) => t);

const LIVE_TYPES: WikiPageType[] = ['question', 'excerpt', 'output'];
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
  /** 页头里还留着退役的 `type: concept` / `type: entity`（概念页、实体页已取消，按总结算），待 retireKnowledgePages 删掉 */
  retiredType?: boolean;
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
  /** 新布局的主题文件夹（根下一级、直接含 `主题.md` 的目录）；老布局下是空集。装配时由主题页推出 */
  topicDirs?: ReadonlySet<string>;
  /** 新布局里页头 `type: source` 的原文快照：不是 wiki 页面、不进上面任何一张表，只记 rel → 页头 book_id */
  sourceSnapshots?: Map<string, string | null>;
  /** 替身文件（页头 `type: source-ref`）：rel → 它引用的书 id。同样不成页；替身所在的主题算有这份资料 */
  sourceRefs?: Map<string, string>;
  /** 建索引时用的原文位置（书 id → rel_path）；单页增量沿用它，新布局主题页的 bookIds 由它推出 */
  bookLocations?: ReadonlyMap<string, string>;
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
  listTree: () => Promise<IndexTreeEntry[]>;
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

/** 老布局按目录定类型的根目录 */
const LEGACY_ROOT_DIRS = new Set(DIR_TYPES.map(([dir]) => dir));

/** 新布局摘录页的文件名后缀（口径在 wikiLayout） */
export { EXCERPT_FILE_SUFFIX };

/** 新布局里判类型要用的页头字段 */
export interface PageTypeMeta {
  type?: string | null;
  bookId?: string | null;
}

/** 建索引时的布局上下文：哪些根下文件夹是主题（来自列树） */
export interface PageLayoutContext {
  topicDirs: ReadonlySet<string>;
}

/** 一个 rel 按位置落在哪一类槽里；null = 不进索引 */
type Slot =
  | { kind: 'legacy'; type: LegacyAwarePageType }
  | { kind: 'topic' }
  /** 主题文件夹（topicDir）或 `待整理/`（topicDir 为 null）里的 .md，类型要看页头 */
  | { kind: 'folder'; topicDir: string | null };

function slotOf(rel: string, topicDirs?: ReadonlySet<string>): Slot | null {
  if (!rel.toLowerCase().endsWith('.md')) return null;
  const segs = rel.split('/');
  if (segs.length < 2 || IGNORED_NAMES.includes(segs[segs.length - 1])) return null;
  if (LEGACY_ROOT_DIRS.has(segs[0])) {
    const type = legacyAwareTypeOf(rel);
    return type ? { kind: 'legacy', type } : null;
  }
  if (isFolderTopicRel(rel)) return { kind: 'topic' };
  if (segs[0] === INBOX_DIR) return { kind: 'folder', topicDir: null };
  const dir = topicDirs ? topicDirOf(rel, topicDirs) : null;
  if (!dir) return null;
  return { kind: 'folder', topicDir: dir };
}

/**
 * 主题文件夹 / 待整理里的 .md 是什么（方案第五节第 3 条）：原文快照（页头 `type: source`）不是页面，返回 null；
 * 页头 `type: excerpt`、或有 book_id 且文件名以「 摘录」结尾的是摘录；其余是总结（退役的 `type: concept` / `entity` 也按总结算）。
 */
/** 页头 type 是不是退役的概念 / 实体 */
export function isRetiredPageType(type: string | null | undefined): boolean {
  const t = type?.trim().toLowerCase();
  return t === 'concept' || t === 'entity';
}

function folderTypeOf(rel: string, meta: PageTypeMeta): WikiPageType | null {
  const type = meta.type?.trim().toLowerCase();
  if (type === 'source' || type === SOURCE_REF_TYPE) return null;
  if (type === 'excerpt' || (meta.bookId && fileBaseOfRel(rel).endsWith(EXCERPT_FILE_SUFFIX))) return 'excerpt';
  return 'output';
}

/**
 * 一个 rel 是什么页面；null = 不进索引。两套规则并存：
 *   · 老目录（questions / excerpts / concepts / entities / 输出）按目录定，规则不变：骨架目录连子目录一起认，
 *     `输出/` 只认直接挂着的文件（与 isOutputRel 同一口径）；遗留的 `sources/`、固定页与目录外的一切忽略；
 *   · 新布局：`<主题>/主题.md` 是主题（只看 rel 就能定）；主题文件夹（ctx.topicDirs）与 `待整理/` 里的 .md
 *     要看页头（ctx.meta），见 folderTypeOf。
 * ctx 是可选的：不给时老目录与主题页照常判，新布局的其余页面判不出来、返回 null——要它们的类型请查索引
 * （index.byRel.get(rel)?.type）。这样只吃 rel 的老调用方一行不用改。
 */
export function pageTypeOf(rel: string, ctx?: { topicDirs?: ReadonlySet<string>; meta?: PageTypeMeta }): WikiPageType | null {
  const slot = slotOf(rel, ctx?.topicDirs);
  if (!slot) return null;
  if (slot.kind === 'legacy') return slot.type === 'source' ? null : slot.type;
  if (slot.kind === 'topic') return 'question';
  return ctx?.meta ? folderTypeOf(rel, ctx.meta) : null;
}

/** 页面文本是不是新布局的原文快照（页头 `type: source`）：它属于原文，不进 wiki 索引 */
export function isSourceSnapshotText(text: string, p: IndexParser = DEFAULT_INDEX_PARSER): boolean {
  return parsePage(text, p.native).meta.type?.trim().toLowerCase() === 'source';
}

/** 这个 rel 是不是索引里记下的原文快照（批 2 列原文快照用；建索引时才知道，所以要给索引） */
export function isSourceSnapshotRel(index: Pick<WikiIndex, 'sourceSnapshots'>, rel: string): boolean {
  return index.sourceSnapshots?.has(rel) ?? false;
}

/** 遗留：这个文件是不是 `sources/` 下待迁移的旧内容总结 */
export function isLegacySourceRel(rel: string): boolean {
  return legacyAwareTypeOf(rel) === 'source';
}

/** 页面标题：新布局的主题页取文件夹名，其余是文件名去 .md（口径集中在 wikiLayout.pageTitleOfRel） */
const titleOf = pageTitleOfRel;

/**
 * 一页的解析产物：读盘＋解析这一步的全部输出，装配段只吃它。
 * 读失败的页也占一格（failed），因为它要出警告、且增量重建时得原样传下去。
 */
type PageSeed =
  | { rel: string; failed: true }
  /** 新布局的原文快照：占一格只为记进 sourceSnapshots，不成页 */
  | { rel: string; failed?: false; snapshot: true; bookId: string | null; ref?: boolean }
  | {
      rel: string;
      failed?: false;
      snapshot?: false;
      type: LegacyAwarePageType;
      title: string;
      status: QuestionStatus;
      createdAt: string | null;
      mtimeMs: number | null;
      mergedFrom: string[];
      topic: string | null;
      legacyRelations?: boolean;
      retiredType?: boolean;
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

/** 模块代码块整段换成一行「自定义模块：标题」：源码动辄几百 KB，不能拿去做摘要或匹配。照片模块换成「照片网格」 */
export function labelModules(body: string, labels: ModuleLabels = ZH_MODULE_LABELS): string {
  let out = '';
  let from = 0;
  const modules = findModuleFences(body).map(fence => ({ ...fence, photos: false }));
  const photos = findPhotoFences(body).map(fence => ({ ...fence, photos: true }));
  for (const fence of [...modules, ...photos].sort((a, b) => a.start - b.start)) {
    const title = fence.photos ? undefined : parseIndentedModuleFence(fence.raw)?.attrs.title;
    const label = fence.photos
      ? labels.photo
      : labels.module(typeof title === 'string' && title.trim() ? title.trim() : null);
    out += body.slice(from, fence.start) + /^ */.exec(fence.raw)![0] + label;
    from = fence.end;
  }
  return out + body.slice(from);
}

/**
 * 正文首段的一行摘要：跳过不像正文的行，把链接语法换成看得懂的字。
 * 只给列表里那一行灰字用，不求精确——渲染不了的语法宁可丢掉也不显示原始标记。
 */
function summaryFromBody(body: string, labels: ModuleLabels): string {
  for (const raw of labelModules(body, labels).split(/\r?\n/)) {
    const line = stripBlockId(raw.trim()).trim();
    if (!line || SUMMARY_SKIP.test(line)) continue;
    // 空段落占位（`&nbsp;` 或字面不换行空格）不是正文
    if (line === '&nbsp;' || line === '\u00a0') continue;
    const text = line
      // `[[页|别名]]` 显示别名，`[[页#^id]]` / `[[页]]` 显示页名；
      // 不带别名的原文 / 订阅链接是角标（`[[book:<id>]]`），没有能读的字，直接去掉，免得摘要里露出一串 ID
      .replace(wikiLinkRegExp(), (_, inner: string) => {
        const [target, alias] = inner.split('|');
        if (alias == null && /^(book|feed):/.test(target.trim())) return '';
        return (alias ?? target.replace(/#.*$/, '')).trim();
      })
      .replace(/[*`]/g, '')
      // 角标去掉后留下的空格不要挂在标点前面
      .replace(/\s+([，。；：、！？）,.;:!?)])/g, '$1')
      .trim();
    if (text) return text.slice(0, SUMMARY_MAX);
  }
  return '';
}

type TextSeed = Exclude<PageSeed, { failed: true }>;

/**
 * 读到的全文 → seed。调用方保证 rel 在 ctx 下有槽（slotOf 非空）。
 * 新布局：类型看页头；归属（topic）由路径推出、不读页头；主题页的 bookIds 留空，装配时由原文位置推出。
 */
function seedFromText(rel: string, text: string, mtimeMs: number | null, ctx: PageLayoutContext, p: IndexParser): TextSeed {
  const parsed = parsePage(text, p.native);
  const slot = slotOf(rel, ctx.topicDirs);
  let type: LegacyAwarePageType;
  let topic = parsed.meta.topic;
  let bookIds = parsed.meta.bookIds;
  let retiredType = false;
  if (!slot || slot.kind === 'legacy') {
    type = slot?.type ?? legacyAwareTypeOf(rel)!;
  } else if (slot.kind === 'topic') {
    type = 'question';
    topic = null;
    bookIds = [];
  } else {
    const folderType = folderTypeOf(rel, parsed.meta);
    if (!folderType) {
      const ref = parsed.meta.type?.trim().toLowerCase() === SOURCE_REF_TYPE;
      return { rel, snapshot: true, bookId: parsed.meta.bookId, ...(ref ? { ref } : {}) };
    }
    type = folderType;
    topic = slot.topicDir;
    retiredType = isRetiredPageType(parsed.meta.type);
  }
  const native = p.envelope(text);
  return {
    rel,
    type,
    title: titleOf(rel),
    status: parsed.meta.status,
    createdAt: parsed.meta.createdAt,
    mtimeMs,
    mergedFrom: parsed.meta.mergedFrom,
    topic,
    ...(parsed.meta.legacyRelations ? { legacyRelations: true } : {}),
    ...(retiredType ? { retiredType: true } : {}),
    bookId: parsed.meta.bookId,
    bookIds,
    referenceBooks: native ? collectReferenceBooks(native.doc) : {},
    ...(native?.noResearchNote === true ? { noResearchNote: true } : {}),
    summary: summaryFromBody(parsed.body, p.labels),
    linkNames: extractLinks(parsed.body),
    parseWarnings: parsed.warnings,
  };
}

type LinkFields = Pick<WikiPage<LegacyAwarePageType>, 'rel' | 'title' | 'linkNames' | 'topic' | 'bookId'> & { bookIds?: string[]; type?: LegacyAwarePageType | null };

function signatureOf(fields: LinkFields): string {
  // 新布局主题页的 bookIds 来自原文位置、不来自正文：不进签名，否则草稿与索引永远对不上
  const bookIds = isFolderTopicRel(fields.rel) ? [] : fields.bookIds ?? [];
  return JSON.stringify([fields.type ?? null, fields.title, fields.linkNames, fields.topic, fields.bookId, bookIds]);
}

/**
 * 一页全文的「链接签名」：只含会改变关系图的那几样（类型、正文链接名、页头关系、归属书、标题）。
 * 编辑中的草稿拿它比对，签名没变就不必为了打字重新装配全库索引。
 * 新布局的页要知道主题文件夹才判得出类型：不给 ctx 时把这一页自己的第一段当主题文件夹（它在索引里就一定是）。
 */
export function linkSignature(rel: string, text: string, ctx?: PageLayoutContext, p: IndexParser = DEFAULT_INDEX_PARSER): string {
  const own = topicDirOf(rel);
  const seed = seedFromText(rel, text, null, ctx ?? { topicDirs: new Set(own ? [own] : []) }, p);
  if (seed.snapshot) return JSON.stringify(['snapshot', seed.bookId]);
  return signatureOf(seed);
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
function assembleIndex(
  seeds: PageSeed[],
  types: readonly LegacyAwarePageType[],
  bookLocations?: ReadonlyMap<string, string>,
): LegacyAwareWikiIndex {
  const index = emptyIndexOf(types) as LegacyAwareWikiIndex;
  const topicDirs = topicDirsOfTree(seeds.map(seed => ({ relPath: seed.rel, isDir: false })));
  index.topicDirs = topicDirs;
  index.sourceSnapshots = new Map();
  index.sourceRefs = new Map();
  if (bookLocations) index.bookLocations = bookLocations;

  /** 新布局主题页的原文：rel_path 落在这个主题文件夹里的书（任意深度），按书 id 排好保证两条路径结果一致 */
  const booksInTopic = new Map<string, string[]>();
  for (const [bookId, relPath] of bookLocations ?? []) {
    const dir = topicDirOf(relPath, topicDirs);
    if (!dir) continue;
    const list = booksInTopic.get(dir);
    if (list) list.push(bookId);
    else booksInTopic.set(dir, [bookId]);
  }
  // 替身所在的主题也算有这份资料。书已经不在了的替身不算（书被删时替身一起删，这里只防万一）
  for (const seed of seeds) {
    if (seed.failed || !seed.snapshot || !seed.ref || !seed.bookId) continue;
    if (bookLocations && !bookLocations.has(seed.bookId)) continue;
    const dir = topicDirOf(seed.rel, topicDirs);
    if (!dir) continue;
    const list = booksInTopic.get(dir);
    if (!list) booksInTopic.set(dir, [seed.bookId]);
    else if (!list.includes(seed.bookId)) list.push(seed.bookId);
  }
  for (const list of booksInTopic.values()) list.sort();

  // 第一遍：落页对象与链接名（链接此时还是名字，全库齐了才能解析成 rel）
  const rawLinks = new Map<string, string[]>();
  for (const seed of seeds) {
    if (seed.failed) {
      index.readFailures.push(seed.rel);
      // i18n-exception: 索引诊断信息（warnings），不显示在界面上
      index.warnings.push(`${seed.rel}: 读取失败，已跳过`);
      continue;
    }
    if (seed.snapshot) {
      if (!seed.ref) index.sourceSnapshots.set(seed.rel, seed.bookId);
      else if (seed.bookId) index.sourceRefs.set(seed.rel, seed.bookId);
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
      ...(seed.retiredType ? { retiredType: true } : {}),
      bookId: seed.bookId,
      bookIds: isFolderTopicRel(rel) ? [...(booksInTopic.get(topicDirOf(rel)!) ?? [])] : seed.bookIds,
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
    const hit = pickLinkCandidate(bucket, from.type, from.rel)!;
    if (bucket.length > 1 && !warnedNames.has(name) && !isCrossTopicOnly(bucket)) {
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
function assembleWikiIndex(seeds: PageSeed[], bookLocations?: ReadonlyMap<string, string>): WikiIndex {
  return assembleIndex(seeds, LIVE_TYPES, bookLocations) as WikiIndex;
}

/**
 * 同名候选里挑一个（建索引与视图层解析链接共用）：候选多于一个时，先收窄到与发起链接的页同一主题文件夹的
 * （新布局，「本主题优先」）；再按原规则——同类型优先，否则取第一个（候选已按类型顺序排好）。
 * 老布局的页没有主题文件夹，第一步什么都不做，结果与以前一样。
 */
export function pickLinkCandidate<P extends { rel: string; type: LegacyAwarePageType }>(
  bucket: readonly P[],
  fromType?: LegacyAwarePageType,
  fromRel?: string,
): P | null {
  if (bucket.length === 0) return null;
  let pool = bucket;
  const dir = bucket.length > 1 && fromRel ? topicDirOf(fromRel) : null;
  if (dir) {
    const local = bucket.filter(p => topicDirOf(p.rel) === dir);
    if (local.length > 0) pool = local;
  }
  return pool.find(p => p.type === fromType) ?? pool[0];
}

/** 新布局的跨主题重名（候选全在主题文件夹 / 待整理里，且两两不在同一个文件夹）：正常现象，不报警告 */
function isCrossTopicOnly(bucket: ReadonlyArray<{ rel: string }>): boolean {
  const scopes = bucket.map(p => topicDirOf(p.rel) ?? (p.rel.startsWith(`${INBOX_DIR}/`) ? INBOX_DIR : null));
  return scopes.every(scope => scope !== null) && new Set(scopes).size === scopes.length;
}

/** 索引里的原文快照 → seed，增量重建时原样传下去 */
function snapshotSeeds(index: Pick<WikiIndex, 'sourceSnapshots' | 'sourceRefs'>): PageSeed[] {
  return [
    ...[...(index.sourceSnapshots ?? [])].map(([rel, bookId]) => ({ rel, snapshot: true as const, bookId })),
    ...[...(index.sourceRefs ?? [])].map(([rel, bookId]) => ({ rel, snapshot: true as const, bookId, ref: true })),
  ];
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
    retiredType: page.retiredType,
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
export function withLegacySourcePages(
  index: WikiIndex,
  legacy: Array<{ rel: string; text: string }>,
  p: IndexParser = DEFAULT_INDEX_PARSER,
): LegacyAwareWikiIndex {
  const seeds: PageSeed[] = [...index.byRel.values()].map(seedOfPage);
  for (const failed of index.readFailures) seeds.push({ rel: failed, failed: true });
  seeds.push(...snapshotSeeds(index));
  const ctx = layoutOfIndex(index);
  for (const { rel, text } of legacy) {
    if (isLegacySourceRel(rel) && !index.byRel.has(rel)) seeds.push(seedFromText(rel, text, null, ctx, p));
  }
  return assembleIndex(seeds, LEGACY_AWARE_TYPES, index.bookLocations);
}

/** 上一轮索引的布局上下文（单页增量用）：主题文件夹集合装配时已经记在索引上 */
function layoutOfIndex(index: Pick<WikiIndex, 'topicDirs'>): PageLayoutContext {
  return { topicDirs: index.topicDirs ?? new Set() };
}

/** 索引的布局上下文，给 linkSignature 之类只吃 rel 的地方用 */
export function indexLayoutContext(index: Pick<WikiIndex, 'topicDirs'>): PageLayoutContext {
  return layoutOfIndex(index);
}

/** 两份原文位置是否一样（同一批书、同一个位置） */
function sameLocations(a: ReadonlyMap<string, string> | undefined, b: ReadonlyMap<string, string> | undefined): boolean {
  if ((a?.size ?? 0) !== (b?.size ?? 0)) return false;
  for (const [id, rel] of a ?? []) if (b?.get(id) !== rel) return false;
  return true;
}

/**
 * 书库的原文位置变了（导入 / 删除 / 挪动）：不重读盘，拿上一轮的解析产物换一份位置再装配一次。
 * 位置没变原样返回同一个对象。
 */
export function rebindBookLocations(prev: WikiIndex, bookLocations: ReadonlyMap<string, string>): WikiIndex {
  if (sameLocations(prev.bookLocations, bookLocations)) return prev;
  const seeds: PageSeed[] = [...prev.byRel.values()].map(seedOfPage);
  for (const failed of prev.readFailures) seeds.push({ rel: failed, failed: true });
  seeds.push(...snapshotSeeds(prev));
  return assembleWikiIndex(seeds, bookLocations);
}

/**
 * 全量重建索引。读失败的单个文件跳过并留 warning，不影响其余页面。
 */
export async function buildWikiIndex(
  ports: WikiIndexPorts,
  opts: {
    bookLocations?: ReadonlyMap<string, string>;
    parser?: IndexParser;
    /**
     * 解析每满这么多页让出一次（调 yieldNow），别一口气占着线程（知识库服务的冷启动用，任务 B1）。
     * 不给就不让出。
     */
    yieldEvery?: number;
    yieldNow?: () => Promise<void>;
  } = {},
): Promise<WikiIndex> {
  const p = opts.parser ?? DEFAULT_INDEX_PARSER;
  // 列目录失败不能伪装成空库：地图会依据完整索引清理已删除节点的坐标。
  const tree = await ports.listTree();
  const ctx: PageLayoutContext = { topicDirs: topicDirsOfTree(tree) };
  // 有槽的才读：老目录里的页、主题页，以及主题文件夹 / 待整理里的 .md（类型读了页头才知道，快照读完再剔）
  const files = tree.filter(e => {
    if (e.isDir) return false;
    const slot = slotOf(e.relPath, ctx.topicDirs);
    return slot !== null && !(slot.kind === 'legacy' && slot.type === 'source');
  });

  const texts = await Promise.all(files.map(async f => {
    try {
      return { rel: f.relPath, mtimeMs: f.mtimeMs ?? null, text: await ports.readFile(f.relPath) };
    } catch {
      return { rel: f.relPath, mtimeMs: f.mtimeMs ?? null, text: null };
    }
  }));

  const seeds: PageSeed[] = [];
  const every = opts.yieldNow && opts.yieldEvery && opts.yieldEvery > 0 ? opts.yieldEvery : 0;
  for (let i = 0; i < texts.length; i++) {
    if (every && i > 0 && i % every === 0) await opts.yieldNow!();
    const { rel, mtimeMs, text } = texts[i];
    seeds.push(text === null ? { rel, failed: true } : seedFromText(rel, text, mtimeMs, ctx, p));
  }
  return assembleWikiIndex(seeds, opts.bookLocations);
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
  p: IndexParser = DEFAULT_INDEX_PARSER,
): WikiIndex {
  const ctx = layoutOfIndex(prev);
  const slot = slotOf(rel, ctx.topicDirs);
  if (slot === null || (slot.kind === 'legacy' && slot.type === 'source')) return prev;
  const next = seedFromText(rel, text, mtimeMs, ctx, p);
  // 新布局里一份原文快照被改了还是快照：不影响任何页面
  if (next.snapshot && !prev.byRel.has(rel) && (next.ref ? prev.sourceRefs?.get(rel) : prev.sourceSnapshots?.get(rel)) === next.bookId) return prev;

  const seeds: PageSeed[] = [];
  let replaced = false;
  for (const page of prev.byRel.values()) {
    if (page.rel === rel) {
      seeds.push(next);
      replaced = true;
    } else {
      seeds.push(seedOfPage(page));
    }
  }
  for (const snapshot of snapshotSeeds(prev)) {
    if (snapshot.rel !== rel) seeds.push(snapshot);
  }
  // 读失败的页在上一轮没有页对象，树序无从恢复，只能补在末尾：
  // 它们的警告位置因此可能与全量重建不同，仅此而已，索引内容不受影响
  for (const failed of prev.readFailures) {
    if (failed !== rel) seeds.push({ rel: failed, failed: true });
  }
  if (!replaced) seeds.push(next);

  return assembleWikiIndex(seeds, prev.bookLocations);
}

/**
 * 一页换了路径（改名）：原位置上换成新 rel 的这一页，其余页复用上一轮的解析产物。
 * 新路径落不进任何槽时原样返回，交给全量重建。
 */
export function moveWikiIndexPage(
  prev: WikiIndex,
  from: string,
  to: string,
  text: string,
  mtimeMs: number | null,
  p: IndexParser = DEFAULT_INDEX_PARSER,
): WikiIndex {
  const ctx = layoutOfIndex(prev);
  const slot = slotOf(to, ctx.topicDirs);
  if (slot === null || (slot.kind === 'legacy' && slot.type === 'source')) return prev;
  const next = seedFromText(to, text, mtimeMs, ctx, p);

  const seeds: PageSeed[] = [];
  let replaced = false;
  for (const page of prev.byRel.values()) {
    if (page.rel === from) {
      seeds.push(next);
      replaced = true;
    } else if (page.rel !== to) {
      seeds.push(seedOfPage(page));
    }
  }
  for (const snapshot of snapshotSeeds(prev)) {
    if (snapshot.rel !== from && snapshot.rel !== to) seeds.push(snapshot);
  }
  for (const failed of prev.readFailures) {
    if (failed !== from && failed !== to) seeds.push({ rel: failed, failed: true });
  }
  if (!replaced) seeds.push(next);

  return assembleWikiIndex(seeds, prev.bookLocations);
}

/** 一批页面的新状态：text 为 null = 这个文件没了；failed = 在但读不出来 */
export interface WikiIndexUpdate {
  rel: string;
  text: string | null;
  mtimeMs: number | null;
  failed?: boolean;
}

/**
 * 一批页面增量（知识库服务的文件监听用）：给到的 rel 换成新的解析产物（或删掉、或记读取失败），
 * 其余页复用上一轮的解析产物，整批只装配一次。与逐页调 updateWikiIndexPage 结果一样，只是不重复装配。
 *
 * topicDirs 不给时沿用上一轮的主题文件夹集合；主题文件本身增删（主题文件夹集合变了）时调用方要按新的列树给，
 * 并把归属因此变了的页一起放进 updates（服务那边走「按列树对账」）。
 */
export function applyWikiIndexUpdates(
  prev: WikiIndex,
  updates: readonly WikiIndexUpdate[],
  opts: { bookLocations?: ReadonlyMap<string, string>; topicDirs?: ReadonlySet<string>; parser?: IndexParser } = {},
): WikiIndex {
  const p = opts.parser ?? DEFAULT_INDEX_PARSER;
  const ctx: PageLayoutContext = { topicDirs: opts.topicDirs ?? layoutOfIndex(prev).topicDirs };
  const next = new Map<string, PageSeed | null>();
  for (const u of updates) {
    const slot = slotOf(u.rel, ctx.topicDirs);
    if (u.text === null && !u.failed) next.set(u.rel, null);
    else if (slot === null || (slot.kind === 'legacy' && slot.type === 'source')) next.set(u.rel, null);
    else if (u.failed || u.text === null) next.set(u.rel, { rel: u.rel, failed: true });
    else next.set(u.rel, seedFromText(u.rel, u.text, u.mtimeMs, ctx, p));
  }
  const seeds: PageSeed[] = [];
  const take = (rel: string, keep: () => PageSeed) => {
    if (!next.has(rel)) {
      seeds.push(keep());
      return;
    }
    const seed = next.get(rel);
    next.delete(rel);
    if (seed) seeds.push(seed);
  };
  for (const page of prev.byRel.values()) take(page.rel, () => seedOfPage(page));
  for (const snapshot of snapshotSeeds(prev)) take(snapshot.rel, () => snapshot);
  for (const failed of prev.readFailures) take(failed, () => ({ rel: failed, failed: true }));
  for (const seed of next.values()) if (seed) seeds.push(seed);
  return assembleWikiIndex(seeds, opts.bookLocations ?? prev.bookLocations);
}

/** 索引里记着的全部文件 rel（页面、原文快照、替身、读失败的）：服务对账列树时用 */
export function indexedRels(index: WikiIndex): string[] {
  return [...index.byRel.keys(), ...(index.sourceSnapshots?.keys() ?? []), ...(index.sourceRefs?.keys() ?? []), ...index.readFailures];
}

/** 这个 rel 在给定主题文件夹集合下会不会进索引（有没有槽；遗留 sources/ 不进） */
export function isIndexableRel(rel: string, topicDirs: ReadonlySet<string>): boolean {
  const slot = slotOf(rel, topicDirs);
  return slot !== null && !(slot.kind === 'legacy' && slot.type === 'source');
}
