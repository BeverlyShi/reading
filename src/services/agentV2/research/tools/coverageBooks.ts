/**
 * coverageBooks.ts — coverage 书内检索的代码侧 bootstrap。
 *
 * 不新增模型工具：研究开始前由 loopDriver 把现有 search_books 调用标为 coverage，
 * 本模块内部读取 TOC 和精确章节。后续语义 query 只能在模型看过 bootstrap 结果后产生。
 *
 * 全书概览一期（BEV-368 方案评审稿）：整本书分支按三层判定收窄取数方式——
 *   1. 短文档（totalChars ≤ COVERAGE_MAX_CHARS）：全章完整读，coverage=complete；
 *   2. 长文档 + 目录信息量达标（skeletonInformative）：逐正文章节交出可引用骨架
 *      （模型可见 snippet 只有章节标题，首段全文仅作内部验真/定位语料，P0-1 去噪），
 *      contextText 附完整目录；
 *   3. 长文档 + 目录信息量不达标：降级为现状引言/首章样本行为，contextText 额外
 *      提示模型目录信息量低、需补定向检索。
 * 三层与 semanticSearchService 的「短文档直读」（DIRECT_READ_MAX_CHARS，relevance
 * 检索路径专用）是同一条确定性阶梯的两段：直读 > 骨架 > 语义检索。两者判据不同源
 * （direct read 按 SUM(paragraph_chunks.char_count)，这里按 SUM(chapter_chunks.char_count)），
 * 但只要 DIRECT_READ_MAX_CHARS ≤ COVERAGE_MAX_CHARS（下方常量关系测试钉死），
 * 真正的短文档必然落进第 1 层，不会被误判进骨架/降级分支——不要求两个口径逐字节相等。
 */
import type { TocItem } from '@/types/book';
import { getDb } from '../../../db';
import { readSection, type ReadSectionResult } from '../../../readSectionService';
import { normalizeHref } from '@/utils/hrefUtils';
import {
  chapterRef,
  parseRef,
  type NormalizedSearchResult,
  type TaskContract,
} from '../../protocol';
import { bookResultRef } from './resultRef';

const INTRO_PATTERN = /^(?:(?:introduction|intro|preface|foreword)\b|序(?:言)?|前言|引言|导言)/i;
const PRIMARY_INTRO_PATTERN = /^(?:(?:introduction|intro)\b|引言|导言)/i;
const NON_CONTENT_PATTERN =
  /^(?:(?:cover|title page|contents|table of contents|praise|appendix|bibliography|references|acknowledg(?:e)?ments?|copyright|index)\b|封面|扉页|目录|版权|致谢|索引|参考文献)/i;
const NUMBERED_CHAPTER_PATTERN =
  /^\s*(?:(?:chapter\s+)?\d+(?:\s*[:.\-–—]|\s|$)|第\s*[零一二两三四五六七八九十百\d]+\s*章)/i;
export const COVERAGE_MAX_CHARS = 12_000;

// ── 骨架体积控制 ──
/** 正文章节数超过此值时，骨架候选只取前 N 章（其余仍出现在 contextText 完整目录里）。 */
const SKELETON_MAX_CHAPTERS = 30;
/**
 * loadChapterFirstParagraphs 按 summary_order 只取前 N 行（N = SKELETON_MAX_CHAPTERS + 余量），
 * 不无条件拉全书章节——buildSkeletonResults 消费的 contentChs 本就只取前 SKELETON_MAX_CHAPTERS
 * 条正文章节；余量用来兜住排在最前面、会被 NON_CONTENT_PATTERN 过滤掉的封面/目录/版权等
 * 非正文章节（通常只出现在书首寥寥几条），保证 LIMIT 截断后仍能覆盖到全部 N 条正文章节。
 */
const SKELETON_SQL_ROW_MARGIN = 20;

// ── 低信息量目录降级启发式阈值（粗启发式，命名常量便于统一调参） ──
const SKELETON_MIN_CONTENT_CHAPTERS = 3;
const SKELETON_MIN_AVG_TITLE_LEN = 3;
const SKELETON_MAX_NUMBERED_RATIO = 0.5;
const SKELETON_MIN_UNIQUE_RATIO = 0.8;

/**
 * 一本书的结构快照。阶段 5 起对外导出（BookStructure + loadStructure）：Coverage Policy 的
 * required unit 定义必须与 bootstrap 的 scope 展开**同源**（§3.7），另写一份目录解析等于
 * 让「遍历了哪些单元」和「取了哪些单元」按两把尺子对账。
 */
export interface BookStructure {
  bookId: string;
  title: string;
  toc: TocItem[];
  chapters: Array<{
    id: string;
    href: string;
    title: string | null;
    charCount: number;
    order: number;
  }>;
}

/** 章节首段（骨架条目的证据来源）：一条 SQL 关联 chapter_chunks 与 paragraph_chunks 取出。 */
export interface ChapterFirstParagraph {
  chapterId: string;
  chapterTitle: string | null;
  chapterHref: string;
  summaryOrder: number;
  firstParagraph: {
    id: string;
    text: string;
    cfiStart: string | null;
    cfiEnd: string | null;
  } | null;
}

export interface CoverageBooksDeps {
  loadStructure(bookId: string): Promise<BookStructure | null>;
  readChapter(bookId: string, chapterId: string, maxChars: number): Promise<ReadSectionResult>;
  loadChapterFirstParagraphs(bookId: string): Promise<ChapterFirstParagraph[]>;
}

export interface CoverageBooksResult {
  results: NormalizedSearchResult[];
  contextText: string;
}

export function flattenToc(items: TocItem[]): TocItem[] {
  const out: TocItem[] = [];
  for (const item of items) {
    out.push(item);
    out.push(...flattenToc(item.subitems ?? []));
  }
  return out;
}

function chineseNumber(value: string): number | null {
  if (/^\d+$/.test(value)) return Number(value);
  const digits: Record<string, number> = {
    零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5,
    六: 6, 七: 7, 八: 8, 九: 9,
  };
  if (value === '十') return 10;
  const [left, right] = value.split('十');
  if (value.includes('十')) {
    return (left ? digits[left] : 1) * 10 + (right ? digits[right] : 0);
  }
  return digits[value] ?? null;
}

function requestedChapterNumber(question: string): number | null {
  const zh = /第\s*([零一二两三四五六七八九十\d]+)\s*章/.exec(question);
  if (zh) return chineseNumber(zh[1]);
  const en = /\bchapter\s+(\d+)\b/i.exec(question);
  return en ? Number(en[1]) : null;
}

/** 按 TOC 标签匹配章节编号，不按数组下标计数。 */
export function matchTocChapter(question: string, toc: TocItem[]): TocItem | null {
  const flat = flattenToc(toc);
  const number = requestedChapterNumber(question);
  if (number !== null) {
    const labelPattern = new RegExp(`^\\s*(?:chapter\\s+)?${number}(?:\\s*[:.\\-–—]|\\s|$)`, 'i');
    const numbered = flat.find(item => labelPattern.test(item.label.trim()));
    if (numbered) return numbered;
  }
  const lowered = question.toLocaleLowerCase();
  return flat.find(item => {
    const label = item.label.trim();
    return label.length >= 4 && lowered.includes(label.toLocaleLowerCase());
  }) ?? null;
}

const EN_SECTION_NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
};

/** "two" / "2" → 2；两种记法都要覆盖（用户问句用词形，TOC 标签常用词形，两处都要解析）。 */
function englishSectionNumber(word: string): number | null {
  if (/^\d+$/.test(word)) return Number(word);
  return EN_SECTION_NUMBER_WORDS[word.toLowerCase()] ?? null;
}

/**
 * 解析用户问题里的「部分/篇/section/part」序数指称。与 requestedChapterNumber 并列、
 * 不复用同一正则——章节用「第N章」，section 用「第N部分/篇/章节组」，字面互斥，
 * 混用会把「第4-9章」这类章节范围表述误判成 section 指称。
 */
function requestedSectionNumber(question: string): number | null {
  const zh = /第\s*([零一二两三四五六七八九十\d]+)\s*(?:部分|篇|章节组)/.exec(question);
  if (zh) return chineseNumber(zh[1]);
  const en = /\b(?:section|part)\s+([a-z]+|\d+)\b/i.exec(question);
  return en ? englishSectionNumber(en[1]) : null;
}

/**
 * section 结构匹配（方案「section 级结构匹配」）：只在 matchTocChapter 未命中时调用
 * （章节匹配优先级高于 section，见 resolveCoverageScope）。
 *
 * 优先级一：有 subitems 的顶层条目按出现序取第 N 个——不依赖标签措辞，真实书籍的
 * TOC 结构本身就是可靠依据（SECTION ONE/TWO/THREE 各自是含子项的顶层条目）。
 * 优先级二（兜底）：顶层条目标签里含 "SECTION N"/"PART N" 字样（支持英文数字词与阿拉伯
 * 数字）——目录里 section 没有独立顶层条目、或顶层条目本身不含 subitems（如扁平列出）时
 * 仍可靠标签命中。两种口径都保留：口径一对结构規整的书更稳，口径二兜住结构不规整但
 * 标签规范的书；不满足序数解析（requestedSectionNumber 返回 null）或两种口径都未命中
 * 时返回 null，调用方保持契约不变（不猜测）。
 */
export function matchTocSection(question: string, toc: TocItem[]): TocItem | null {
  const number = requestedSectionNumber(question);
  if (number === null) return null;
  const sectioned = toc.filter(item => (item.subitems?.length ?? 0) > 0);
  if (sectioned[number - 1]) return sectioned[number - 1];
  const labelPattern = /\b(?:section|part)\s+([a-z]+|\d+)\b/i;
  return toc.find(item => {
    const match = labelPattern.exec(item.label);
    return Boolean(match && englishSectionNumber(match[1]) === number);
  }) ?? null;
}

/** section 的成员章节：拍平 subitems（防御嵌套），按出现序去重映射到真实 chapter_chunks 行。 */
export function sectionMemberChapters(section: TocItem, structure: BookStructure): BookStructure['chapters'] {
  const memberHrefs = flattenToc(section.subitems ?? []).map(item => item.href);
  const seen = new Set<string>();
  const members: BookStructure['chapters'] = [];
  for (const href of memberHrefs) {
    const chapter = structure.chapters.find(candidate => hrefMatches(candidate.href, href));
    if (chapter && !seen.has(chapter.id)) {
      seen.add(chapter.id);
      members.push(chapter);
    }
  }
  return members;
}

export async function resolveCoverageScope(
  contract: TaskContract,
  deps: Pick<CoverageBooksDeps, 'loadStructure'> = { loadStructure },
): Promise<TaskContract> {
  if ((contract.evidenceGoal ?? 'relevance') !== 'coverage') return contract;
  if (contract.resolvedScope.status !== 'resolved' || contract.resolvedScope.targets.length !== 1) {
    return contract;
  }
  const target = contract.resolvedScope.targets[0];
  const parsed = parseRef(target.ref);
  if (parsed?.kind !== 'book' || !contract.resolvedQuestion) return contract;
  const structure = await deps.loadStructure(parsed.id);
  if (!structure) return contract;

  // 章节匹配优先于 section：问「第 5 章」不应被 section 逻辑抢走。
  const chapter = matchTocChapter(contract.resolvedQuestion, structure.toc);
  if (chapter) {
    return {
      ...contract,
      resolvedScope: {
        status: 'resolved',
        confidence: 'high',
        targets: [{
          type: 'chapter',
          ref: chapterRef(parsed.id, chapter.href),
          label: chapter.label,
        }],
      },
    };
  }

  // 前提纠偏（方案第 4 条）：section 的真实成员章节由 TOC 结构解析得出，覆盖 probe 冻结
  // 文本里可能猜错的章节范围。不改写 resolvedQuestion 本身（冻结契约，改写破坏幂等重放）——
  // 真实范围改在 bootstrap 的 contextText 里显式声明（见 searchCoverageBooks 多章节分支）。
  const section = matchTocSection(contract.resolvedQuestion, structure.toc);
  if (section) {
    const members = sectionMemberChapters(section, structure);
    if (members.length > 0) {
      return {
        ...contract,
        resolvedScope: {
          status: 'resolved',
          confidence: 'high',
          targets: members.map(member => ({
            type: 'chapter' as const,
            ref: chapterRef(parsed.id, member.href),
            label: member.title ?? member.href,
          })),
        },
      };
    }
  }

  return contract;
}

export function hrefMatches(left: string, right: string): boolean {
  return normalizeHref(left) === normalizeHref(right);
}

function tocText(structure: BookStructure): string {
  const lines = flattenToc(structure.toc).map(item => `- ${item.label} (${item.href})`);
  return lines.length > 0 ? `目录：\n${lines.join('\n')}` : '目录：未提供';
}

function selectedChapters(structure: BookStructure): BookStructure['chapters'] {
  if (structure.chapters.reduce((sum, chapter) => sum + chapter.charCount, 0) <= COVERAGE_MAX_CHARS) {
    return structure.chapters;
  }
  const available = flattenToc(structure.toc).filter(item =>
    structure.chapters.some(chapter => hrefMatches(chapter.href, item.href)));
  const intro = available.find(item => PRIMARY_INTRO_PATTERN.test(item.label.trim()))
    ?? available.find(item => INTRO_PATTERN.test(item.label.trim()));
  const fallback = available.find(item => NUMBERED_CHAPTER_PATTERN.test(item.label.trim()))
    ?? available.find(item =>
      !INTRO_PATTERN.test(item.label.trim()) && !NON_CONTENT_PATTERN.test(item.label.trim()));
  const selected = intro ?? fallback;
  if (!selected) {
    return structure.chapters.filter(chapter =>
      !NON_CONTENT_PATTERN.test(chapter.title?.trim() ?? '')).slice(0, 1);
  }
  return structure.chapters.filter(chapter => hrefMatches(chapter.href, selected.href));
}

function bootstrapGuidance(structure: BookStructure, chapters: BookStructure['chapters']): string {
  const selectedIsIntro = chapters.some(chapter => {
    const item = flattenToc(structure.toc).find(entry => hrefMatches(entry.href, chapter.href));
    return item ? INTRO_PATTERN.test(item.label.trim()) : false;
  });
  const provided = selectedIsIntro ? 'Introduction（或前言/序言）正文' : '首个正文章节样本';
  return `已提供目录和${provided}。概述请聚焦核心问题、主要结构与核心框架；`
    + '材料足够时直接 submit_answer，只针对明确缺口继续检索，'
    + '不要默认补充作者履历或逐章、逐周细节。';
}

/** 正文章节：沿用 NON_CONTENT_PATTERN 过滤掉封面/目录/版权/致谢/索引/参考文献等非正文条目。 */
export function contentChapters(structure: BookStructure): BookStructure['chapters'] {
  return structure.chapters.filter(chapter => !NON_CONTENT_PATTERN.test(chapter.title?.trim() ?? ''));
}

/**
 * 低信息量目录降级启发式（粗启发式，评审稿第六节）：
 *  - 正文章节数 < 3：结构太单薄，撑不起骨架；
 *  - 剥掉序数前缀（"第一章"/"Chapter 1:"）后标题平均长度过短，或纯序数标题（剥完为空）
 *    占比过高：标题本身没有内容信息量（如小说的"第一章/第二章"）；
 *  - 标题去重后 unique/total 过低：高度重复的标题同样没有区分度。
 * 命中任一条即判定为不达标，交给调用方走降级分支（现状引言/首章样本行为）。
 */
export function skeletonInformative(chapters: Array<{ title: string | null }>): boolean {
  if (chapters.length < SKELETON_MIN_CONTENT_CHAPTERS) return false;
  const stripped = chapters.map(chapter =>
    (chapter.title ?? '').replace(NUMBERED_CHAPTER_PATTERN, '').trim());
  const avgLen = stripped.reduce((sum, title) => sum + title.length, 0) / stripped.length;
  if (avgLen < SKELETON_MIN_AVG_TITLE_LEN) return false;
  const numberedCount = stripped.filter(title => title.length === 0).length;
  if (numberedCount / chapters.length >= SKELETON_MAX_NUMBERED_RATIO) return false;
  const uniqueCount = new Set(chapters.map(chapter => (chapter.title ?? '').trim())).size;
  if (uniqueCount / chapters.length < SKELETON_MIN_UNIQUE_RATIO) return false;
  return true;
}

/**
 * 骨架回答形态指引：分板块归纳 + 有限综合（评审稿第六/八节的取舍落地）。
 * 延迟优化第二轮：骨架已覆盖全书结构信息，实测模型仍会把补搜预算全部烧光
 * （8-9 轮、~60s 白耗）——补搜约束在此明确量化到"至多 1-2 轮并发检索、预算仅 4 次"，
 * 与 loopGuard.ts 的 COVERAGE_SEARCH_CALLS_BUDGET（5 次，含本次 bootstrap）呼应。
 * 延迟优化第三轮：逐章各写一句的"按章节顺序组织脉络"实测会诱导逐章罗列（18 章各一句配一条
 * 引用），既是产品稿反对的"注水目录"形态，别名映射又高频张冠李戴（引文与陈述章节错位）导致
 * 终端审查大量 citation_mismatch 不收敛；改为按大板块分组归纳、合并引用代表性章节。
 * P0-1（骨架去噪）：骨架条目不再携带首段截断，模型只看到目录与章节标题——文案同步改为
 * 明确提示"骨架只含结构信息，不得仅凭标题作答"，逼模型为实质内容主动发起语义检索。
 */
function skeletonGuidance(): string {
  return '已按目录顺序提供全书骨架：完整目录 + 每个正文章节的标题，不含正文内容。'
    + '作答请按书的大板块（part/section/阶段性主题）分组归纳，不要逐章各写一句；'
    + '每个板块写 2-4 句概括，合并引用该板块内代表性章节条目，一句可并列多个 [[cite:src_N]]；'
    + '引用哪章的条目就只支撑该章相关的陈述，勿张冠李戴；'
    + '骨架仅覆盖全书结构，不得仅凭章节标题作答——板块实质内容须先补充定向语义检索取得正文'
    + '证据，至多 1-2 轮并发检索（预算仅 4 次），然后必须 submit_answer，不得反复串行试探；'
    + '结尾允许少量综合句，但须明确标注为"综合概括"；'
    + '引用章节时使用章节标题原文中的编号/名称，不要自行为章节重新编号。';
}

/** 目录信息量不达标时，在现状引言/首章样本指引之后追加降级说明。 */
function degradedGuidance(structure: BookStructure, chapters: BookStructure['chapters']): string {
  return `${bootstrapGuidance(structure, chapters)}`
    + '目录标题信息量低，已提供样本章；请以定向语义检索补齐主要板块后再作答。';
}

/**
 * 单条正文章节的骨架结果：模型可见 snippet 留空（章节标题已由 title/source 承载——
 * loopMessages.ts renderSearchToolResult 渲染的 source 已是「书名 · 章节标题」，snippet
 * 再放一遍标题就是逐字重复）。首段全文仍写入 book.text，只作为内部验真/定位语料，不进
 * 模型视野。P0-1：此前 snippet 也不再拼接首段截断——叙事型非虚构作品常以轶事开章，首段
 * 并不概括章节主题，暴露给模型只会诱导把随机开头误当章节摘要引用。
 *
 * 章节头一律用标题原文，不合成"第N章"序号：书本章节标题常自带编号（如"5: Sleep..."），
 * 顺位（summary_order，Introduction 占第 1 位）与标题原文编号天然错位——合成序号会与
 * 模型看到的标题原文编号打架，终端审查器对照的是标题原文，两套编号矛盾导致
 * citation_mismatch 无法收敛。顺序信息已由 contextText 完整目录的排列顺序承载，
 * 无需额外编号。
 */
function chapterSkeletonEntry(
  actionId: string,
  structure: BookStructure,
  targetRef: string,
  chapter: BookStructure['chapters'][number],
  firstParagraph: ChapterFirstParagraph['firstParagraph'],
): NormalizedSearchResult {
  const title = chapter.title?.trim() || chapter.href;
  const excerptSource = firstParagraph?.text ?? '';
  // 骨架候选的证据正文只有首段全文——首段多为轶事开头，脉络句引用它支撑"该章讲述X主题"
  // 这类结构性陈述时，验真语料（下方 book.text，quoteVerification.verificationCorpusOf 的
  // book 分支取值来源）与晋升后随 Evidence.sourceFacts 一并送到终端审查器的材料里都看不到
  // 章节标题，容易被判 citation_mismatch。加一行章节头不影响逐字验真：verifyQuote 是子串
  // 判定，原有落在首段正文里的引文依旧是新 text 的子串。
  const chapterHeaderLine = `【章节：${title}】`;
  const evidenceText = excerptSource ? `${chapterHeaderLine}\n${excerptSource}` : chapterHeaderLine;
  return {
    resultRef: bookResultRef(structure.bookId, firstParagraph?.id ?? `${chapter.id}-skeleton`),
    actionId,
    questionId: 'loop',
    source: 'book',
    title: `${structure.title} · ${title}`,
    snippet: '',
    // 首段缺 CFI（或该章尚无段落）时不可引用，仍进模型视野供判断
    citable: Boolean(firstParagraph?.cfiStart),
    book: {
      bookRef: `book:${structure.bookId}`,
      bookTitle: structure.title,
      chapterTitle: title,
      // 阶段 5（§3.7）：骨架条目也归属遍历单元——它证明该章「已被触达」，
      // 但 contentKind='skeleton' 让它不作为语义证据（见 evidenceRevision.ts）。
      coverageUnitRef: chapterRef(structure.bookId, chapter.href),
      chunkId: firstParagraph?.id ?? chapter.id,
      text: evidenceText,
      ...(firstParagraph?.cfiStart ? { cfiStart: firstParagraph.cfiStart } : {}),
      ...(firstParagraph?.cfiEnd ? { cfiEnd: firstParagraph.cfiEnd } : {}),
    },
    // reason 用 skeleton_first_paragraph 而非 structural_sample：与 resultsFromRead 产出的
    // 真实章节正文截断读取（reason='structural_sample'，snippet 是实打实的正文）区分开——
    // systemForcedSubmit 只把前者当结构占位样本过滤，后者仍是可用的兜底证据（见
    // toolExecutor.ts claimCandidateForResult / loopDriver.ts eligibleForcedSubmitCandidates）。
    sourceCoverage: { sourceRef: targetRef, coverage: 'partial', reason: 'skeleton_first_paragraph' },
  };
}

/** 正文章节 > SKELETON_MAX_CHAPTERS 时只取前 N 章成骨架，其余仍留在 contextText 完整目录里。 */
function buildSkeletonResults(
  actionId: string,
  structure: BookStructure,
  targetRef: string,
  chapters: BookStructure['chapters'],
  firstParagraphs: ChapterFirstParagraph[],
): NormalizedSearchResult[] {
  const byChapterId = new Map(firstParagraphs.map(row => [row.chapterId, row.firstParagraph]));
  return chapters
    .slice(0, SKELETON_MAX_CHAPTERS)
    .map(chapter => chapterSkeletonEntry(
      actionId, structure, targetRef, chapter, byChapterId.get(chapter.id) ?? null,
    ));
}

/**
 * 阶段 5：`unitRef` 是这批段落所属章节的遍历单元 ref（chapterRef）。调用方按各分支自己
 * 掌握的章节 href 传入——读取结果（ReadSectionResult）只带章节标题，没有 href。
 */
function resultsFromRead(
  actionId: string,
  structure: BookStructure,
  read: ReadSectionResult,
  sourceRef: string,
  coverage: 'partial' | 'complete',
  reason: 'chapter_fully_read' | 'structural_sample',
  unitRef?: string,
): NormalizedSearchResult[] {
  return read.segments.map(segment => ({
    resultRef: bookResultRef(structure.bookId, segment.paragraphId),
    actionId,
    questionId: 'loop',
    source: 'book',
    title: read.chapterTitle ? `${structure.title} · ${read.chapterTitle}` : structure.title,
    snippet: segment.text.slice(0, 800),
    citable: Boolean(segment.cfiStart),
    book: {
      bookRef: `book:${structure.bookId}`,
      bookTitle: structure.title,
      ...(read.chapterTitle ? { chapterTitle: read.chapterTitle } : {}),
      ...(unitRef ? { coverageUnitRef: unitRef } : {}),
      chunkId: segment.paragraphId,
      text: segment.text,
      ...(segment.cfiStart ? { cfiStart: segment.cfiStart } : {}),
      ...(segment.cfiEnd ? { cfiEnd: segment.cfiEnd } : {}),
    },
    sourceCoverage: { sourceRef, coverage, reason },
  }));
}

/**
 * bootstrap 调用分组（方案「bootstrap 处理多目标」）：resolveCoverageScope 命中 section 时
 * 把 resolvedScope.targets 收窄成该 section 全部成员章节（同一本书的多个 chapter ref）——
 * 这批 ref 必须合并进一次 search_books 调用，不能退化成 N 次独立调用（token/延迟）。
 * 按 book id 分组：同一本书的章节 ref 归一组（走 searchCoverageBooks 的多章节分支，共享
 * COVERAGE_MAX_CHARS 预算）；book 级 ref（多本书 coverage，如「概述这三本书」）各自单独成组，
 * 保留一书一调用的既有行为——loopDriver.ts 的 P0-4b 多目标 bootstrap（每本书各发一次、
 * 互不占用补搜预算）不受影响。loopDriver.ts（构造调用）与 searchBooks.ts（执行调用）
 * 共用本函数，两处分组口径必须一致。
 */
export function groupCoverageRefs(refs: string[]): string[][] {
  const chapterGroups = new Map<string, string[]>();
  const chapterOrder: string[] = [];
  const singles: string[][] = [];
  for (const ref of refs) {
    const parsed = parseRef(ref);
    if (parsed?.kind === 'chapter') {
      if (!chapterGroups.has(parsed.id)) {
        chapterGroups.set(parsed.id, []);
        chapterOrder.push(parsed.id);
      }
      chapterGroups.get(parsed.id)!.push(ref);
    } else {
      singles.push([ref]);
    }
  }
  return [...singles, ...chapterOrder.map(id => chapterGroups.get(id)!)];
}

/** 章节多时按 char_count 比例分配 COVERAGE_MAX_CHARS，保底 SECTION_MIN_CHARS_PER_CHAPTER
 * 避免比例分配把短章压到 0 字——保底生效时总量可能略超 COVERAGE_MAX_CHARS，可接受。 */
const SECTION_MIN_CHARS_PER_CHAPTER = 1_000;

function allocateSectionBudget(chapters: BookStructure['chapters']): Map<string, number> {
  const totalChars = chapters.reduce((sum, chapter) => sum + chapter.charCount, 0);
  const allocation = new Map<string, number>();
  for (const chapter of chapters) {
    const proportional = totalChars > 0
      ? Math.round(COVERAGE_MAX_CHARS * chapter.charCount / totalChars)
      : Math.floor(COVERAGE_MAX_CHARS / chapters.length);
    allocation.set(chapter.id, Math.max(SECTION_MIN_CHARS_PER_CHAPTER, proportional));
  }
  return allocation;
}

/**
 * section 多章节分支：一次调用读取全部成员章节，按 char_count 比例分配总预算、逐章截断
 * 取样（allocateSectionBudget）。contextText 明确列出真实成员章节 + 前提纠偏声明——
 * probe 冻结的 resolvedQuestion 里可能带着错误章节范围文字（如「第4-9章」），这里显式声明
 * 真实范围以覆盖它，但不改写 resolvedQuestion 本身（冻结契约，见 resolveCoverageScope）。
 */
async function searchCoverageSection(
  actionId: string,
  structure: BookStructure,
  refs: string[],
  readChapter: CoverageBooksDeps['readChapter'],
): Promise<CoverageBooksResult> {
  const members: Array<{ ref: string; chapter: BookStructure['chapters'][number] }> = [];
  for (const ref of refs) {
    const parsed = parseRef(ref);
    if (parsed?.kind !== 'chapter' || !parsed.extra) continue;
    const chapter = structure.chapters.find(candidate => hrefMatches(candidate.href, parsed.extra!));
    if (chapter) members.push({ ref, chapter });
  }
  if (members.length === 0) return { results: [], contextText: '' };

  const budget = allocateSectionBudget(members.map(member => member.chapter));
  const reads = await Promise.all(members.map(async ({ ref, chapter }) => {
    const read = await readChapter(structure.bookId, chapter.id, budget.get(chapter.id) ?? COVERAGE_MAX_CHARS);
    return { ref, read };
  }));
  const complete = reads.every(entry => !entry.read.truncated);

  const results = reads.flatMap(({ ref, read }) => resultsFromRead(
    actionId, structure, read, ref,
    complete ? 'complete' : 'partial',
    complete ? 'chapter_fully_read' : 'structural_sample',
    // 成员章节的 ref 本身就是遍历单元 ref（resolveCoverageScope 展开出的 chapter ref）。
    ref,
  ));

  const memberLines = members.map(({ chapter }) => `- ${chapter.title?.trim() || chapter.href}`).join('\n');
  const contextText = `${tocText(structure)}\n\n本部分包含以下章节：\n${memberLines}\n\n`
    + '注意：以上章节列表为目录解析得出的真实范围；若用户问题中提及的章节范围与此不符，'
    + '以此结构为准，并在回答中指出差异。';

  return { results, contextText };
}

export async function searchCoverageBooks(
  input: { actionId: string; targetRef: string; targetRefs?: string[] },
  deps: Partial<CoverageBooksDeps> = {},
): Promise<CoverageBooksResult> {
  const refs = (input.targetRefs?.length ?? 0) > 1 ? input.targetRefs! : [input.targetRef];
  const parsed = parseRef(refs[0]);
  if (!parsed || (parsed.kind !== 'book' && parsed.kind !== 'chapter')) {
    return { results: [], contextText: '' };
  }
  const structure = await (deps.loadStructure ?? loadStructure)(parsed.id);
  if (!structure) return { results: [], contextText: '' };
  const readChapter = deps.readChapter ?? readChapterDefault;

  if (refs.length > 1) {
    return searchCoverageSection(input.actionId, structure, refs, readChapter);
  }

  if (parsed.kind === 'chapter' && parsed.extra) {
    const chapters = structure.chapters.filter(chapter => hrefMatches(chapter.href, parsed.extra!));
    const reads = await Promise.all(
      chapters.map(async chapter => ({
        chapter,
        read: await readChapter(parsed.id, chapter.id, COVERAGE_MAX_CHARS),
      })),
    );
    const complete = reads.length > 0 && reads.every(entry => !entry.read.truncated);
    return {
      results: reads.flatMap(({ chapter, read }) => resultsFromRead(
        input.actionId,
        structure,
        read,
        input.targetRef,
        complete ? 'complete' : 'partial',
        complete ? 'chapter_fully_read' : 'structural_sample',
        chapterRef(structure.bookId, chapter.href),
      )),
      contextText: `${tocText(structure)}\n\n精确章节：${input.targetRef}`,
    };
  }

  // 三层确定性阶梯（见文件头注释）：
  // 1) 短文档：全章完整读，complete；
  // 2) 长文档 + 目录信息量达标：交出逐章骨架（骨架"替代首批检索"，不抑制后续补检索）；
  // 3) 长文档 + 目录信息量不达标：降级为现状引言/首章样本行为。
  const totalChars = structure.chapters.reduce((sum, chapter) => sum + chapter.charCount, 0);
  const complete = totalChars > 0 && totalChars <= COVERAGE_MAX_CHARS;

  if (complete) {
    const reads = await Promise.all(structure.chapters.map(async chapter => ({
      chapter,
      read: await readChapter(parsed.id, chapter.id, COVERAGE_MAX_CHARS),
    })));
    return {
      results: reads.flatMap(({ chapter, read }) => resultsFromRead(
        input.actionId, structure, read, input.targetRef, 'complete', 'chapter_fully_read',
        chapterRef(structure.bookId, chapter.href),
      )),
      contextText: tocText(structure),
    };
  }

  const contentChs = contentChapters(structure);
  if (skeletonInformative(contentChs)) {
    const loadFirstParagraphs = deps.loadChapterFirstParagraphs ?? loadChapterFirstParagraphsDefault;
    const firstParagraphs = await loadFirstParagraphs(parsed.id);
    return {
      results: buildSkeletonResults(
        input.actionId, structure, input.targetRef, contentChs, firstParagraphs,
      ),
      // 指引放在目录之前：enforceCallBudget 超预算时从头部截断固定长度（sliceByCodePoints
      // 只保留前 N 个码点），30 章规模的骨架候选常把预算压到地板值，目录本身就可能超出——
      // 指引文案排在目录之后必被整体裁没。宁可牺牲目录尾部（模型仍能看到大部分目录），
      // 也不能让"不得仅凭骨架作答""综合句须标注"这类护栏文案对模型不可见。
      contextText: `${skeletonGuidance()}\n\n${tocText(structure)}`,
    };
  }

  const chapters = selectedChapters(structure);
  const reads = await Promise.all(chapters.map(async chapter => ({
    chapter,
    read: await readChapter(parsed.id, chapter.id, COVERAGE_MAX_CHARS),
  })));
  return {
    results: reads.flatMap(({ chapter, read }) => resultsFromRead(
      input.actionId, structure, read, input.targetRef, 'partial', 'structural_sample',
      chapterRef(structure.bookId, chapter.href),
    )),
    contextText: `${tocText(structure)}\n\n${degradedGuidance(structure, chapters)}`,
  };
}

export async function loadStructure(bookId: string): Promise<BookStructure | null> {
  const db = await getDb();
  const [books, chapters] = await Promise.all([
    db.select<Array<{ title: string; toc: string | null }>>(
      'SELECT title, toc FROM books WHERE id = $1',
      [bookId],
    ),
    db.select<Array<{
      id: string;
      chapter_href: string;
      chapter_title: string | null;
      char_count: number;
      summary_order: number;
    }>>(
      `SELECT id, chapter_href, chapter_title, char_count, summary_order
         FROM chapter_chunks WHERE book_id = $1 ORDER BY summary_order`,
      [bookId],
    ),
  ]);
  if (!books[0]) return null;
  let toc: TocItem[] = [];
  try {
    const parsed = JSON.parse(books[0].toc ?? '[]');
    if (Array.isArray(parsed)) toc = parsed as TocItem[];
  } catch {
    toc = [];
  }
  return {
    bookId,
    title: books[0].title,
    toc,
    chapters: chapters.map(chapter => ({
      id: chapter.id,
      href: chapter.chapter_href,
      title: chapter.chapter_title,
      charCount: chapter.char_count,
      order: chapter.summary_order,
    })),
  };
}

function readChapterDefault(bookId: string, chapterId: string, maxChars: number): Promise<ReadSectionResult> {
  return readSection({ bookId, chapterId, maxChars });
}

/**
 * 骨架分支的证据来源：一条 SQL 关联 chapter_chunks 与 paragraph_chunks，每章取 MIN(seq) 的
 * 首段。走前端直查（getDb()），不新增 Tauri 命令——与本文件其余 loader 的取数方式一致。
 *
 * LIMIT 见 SKELETON_SQL_ROW_MARGIN 头注释：骨架结果只消费前 SKELETON_MAX_CHAPTERS 条正文
 * 章节，长书（本功能主要针对的场景）无条件拉全书章节做 LEFT JOIN + 首段全文序列化是
 * 白费开销，与延迟优化目标相悖。
 */
async function loadChapterFirstParagraphsDefault(bookId: string): Promise<ChapterFirstParagraph[]> {
  const db = await getDb();
  const rows = await db.select<Array<{
    chapter_id: string;
    chapter_title: string | null;
    chapter_href: string;
    summary_order: number;
    paragraph_id: string | null;
    text: string | null;
    cfi_start: string | null;
    cfi_end: string | null;
  }>>(
    `SELECT c.id AS chapter_id, c.chapter_title, c.chapter_href, c.summary_order,
            p.id AS paragraph_id, p.text, p.cfi_start, p.cfi_end
       FROM chapter_chunks c
       LEFT JOIN paragraph_chunks p
         ON p.chapter_chunk_id = c.id
        AND p.seq = (SELECT MIN(seq) FROM paragraph_chunks WHERE chapter_chunk_id = c.id)
      WHERE c.book_id = $1
      ORDER BY c.summary_order
      LIMIT $2`,
    [bookId, SKELETON_MAX_CHAPTERS + SKELETON_SQL_ROW_MARGIN],
  );
  return rows.map(row => ({
    chapterId: row.chapter_id,
    chapterTitle: row.chapter_title,
    chapterHref: row.chapter_href,
    summaryOrder: row.summary_order,
    firstParagraph: row.paragraph_id ? {
      id: row.paragraph_id,
      text: row.text ?? '',
      cfiStart: row.cfi_start,
      cfiEnd: row.cfi_end,
    } : null,
  }));
}
