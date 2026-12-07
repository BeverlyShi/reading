/**
 * chatImportService.ts — 对话内导入的编排层（agent 工具 import_to_bookshelf 的执行体）
 *
 * 定位：**不重写导入**，只在导入弹窗那条既有管线（bookStore.importBooks → bookService.importBook）
 * 外面套三件对话特有的事——
 *  1. 串行跑多条（决策 16），逐条聚合成「给模型看的结构化结果」；
 *  2. 导入完成立刻回话——导入不再自动分类，书一律落「未整理」，没有主题可等；超时转后台（决策 14）；
 *  3. 后台跑完用 toast 兜底告知（决策 14），不往对话里补消息。
 *
 * 绝不抛错：每条 source 的失败都翻成结构化 outcome，由 toolRuntime 转成模型能读的文案（决策 9）。
 * 依赖全部经 ChatImportDeps 注入，单测传桩即可，不碰真 DB / 真 toast。
 */

import { toast } from 'sonner';
import i18n from '@/i18n';
import { isDesktop } from './env';
import { getAllTopics } from './bookService';
import { isSupportedImportPath, getFileName } from './fileService';
import { importErrorCode, importErrorText } from './importErrorMessages';
import { useBookStore, type ImportResult } from '@/stores/bookStore';
import type { LightweightAiResult } from './lightweightAiService';
import type { ParseSource } from './parsers/base';
import type { Book } from '@/types/book';

/** 工具整体最多等这么久，超时未完成的条目转后台继续（决策 14：5~8 秒） */
export const IMPORT_TOOL_TIMEOUT_MS = 8_000;

export type ChatImportStatus = 'imported' | 'background' | 'duplicate' | 'transcribing' | 'failed';

/** 模型给的一条待导入来源：URL 或本地绝对路径（桌面端拖拽/选文件拿到的都是真实路径） */
export interface ChatImportSource {
  kind: 'url' | 'file';
  value: string;
  /** 展示名（附件 chip 上那个）；缺省从 value 推 */
  name?: string;
  /** 主题即文件夹布局下这一条落进哪个文件夹（相对 wiki 根）；缺省 = 待整理 */
  destDir?: string;
}

/** 一条来源的导入结局。既喂模型（toolRuntime 转文案），也喂 UI（对话内书卡片） */
export interface ChatImportOutcome {
  source: string;
  status: ChatImportStatus;
  title: string;
  bookId?: string;
  format?: Book['format'];
  /** null = 没有主题（导入一律落「未整理」）；undefined = 本次还轮不到主题（转写中 / 后台中） */
  topicName?: string | null;
  topicIsNew?: boolean;
  summary?: string;
  /** 重复导入时：那本书是什么时候进来的（决策 8 的「3 天前导入」那句） */
  importedAgo?: string;
  errorCode?: string;
  reason?: string;
}

export interface ChatImportDeps {
  importBooks: (
    sources: ParseSource[],
    onDeepParseError?: (bookId: string, error: string) => void,
    onClassified?: (bookId: string, result: LightweightAiResult) => void,
    /** 新布局下落进哪个文件夹（见 bookService.ImportBookOptions） */
    opts?: { destDir?: string | null },
  ) => Promise<ImportResult[]>;
  /** 查重命中时回查那本已在架上的书（报出它的标题与主题） */
  findBookByPath: (path: string) => Book | undefined;
  topicNameOf: (topicId: string | null | undefined) => Promise<string | null>;
  /** 后台导入完成的提示（决策 14），生产接 sonner */
  notify: (text: string) => void;
  isDesktop: () => boolean;
  now: () => number;
}

export const productionChatImportDeps: ChatImportDeps = {
  importBooks: (sources, onDeepParseError, onClassified, opts) =>
    useBookStore.getState().importBooks(sources, onDeepParseError, onClassified, opts),
  findBookByPath: path => useBookStore.getState().books.find(b => b.filePath === path),
  topicNameOf: async topicId => {
    if (!topicId) return null;
    const topics = await getAllTopics().catch(() => []);
    return topics.find(t => t.id === topicId)?.name ?? null;
  },
  notify: text => { toast.success(text); },
  isDesktop: () => isDesktop(),
  now: () => Date.now(),
};

export interface ImportToBookshelfOptions {
  deps?: Partial<ChatImportDeps>;
  timeoutMs?: number;
  /** 任何格式都收（放进主题文件夹，同导入弹窗的 files 模式）：不支持解析的落成「文件」格式 */
  anyFormat?: boolean;
  /** 已废弃：导入不再等 AI 归类，留着只为不破坏既有调用方 */
  classifyCapMs?: number;
}

// ── 辅助 ────────────────────────────────────────────────────────────────────

function displayName(item: ChatImportSource): string {
  if (item.name?.trim()) return item.name.trim();
  if (item.kind === 'url') {
    try { return new URL(item.value).hostname; } catch { return item.value; }
  }
  return getFileName(item.value).replace(/\.[^.]+$/, '');
}

function isHttpUrl(value: string): boolean {
  return value.startsWith('http://') || value.startsWith('https://');
}

/** 「N 天前导入」——只做到天，具体到分钟对这句话没有价值 */
export function importedAgoText(createdAt: number, now: number): string {
  const days = Math.floor((now - createdAt) / 86_400_000);
  if (days <= 0) return i18n.t('import:chat.importedToday');
  if (days === 1) return i18n.t('import:chat.importedYesterday');
  return i18n.t('import:chat.importedDaysAgo', { count: days });
}

/** 后台跑完的提示文案（决策 14），与对话里的说法同一口径 */
export function backgroundDoneText(outcome: ChatImportOutcome): string {
  const title = outcome.title;
  switch (outcome.status) {
    case 'imported':
      return i18n.t('import:chat.done.imported', { title });
    case 'transcribing':
      return i18n.t('import:chat.done.transcribing', { title });
    case 'duplicate':
      return i18n.t('import:chat.done.duplicate', { title });
    case 'failed':
      return i18n.t('import:chat.done.failed', { title, reason: outcome.reason ?? i18n.t('import:chat.unknownReason') });
    default:
      return i18n.t('import:chat.done.default', { title });
  }
}

// ── 主流程 ──────────────────────────────────────────────────────────────────

export async function importToBookshelf(
  items: ChatImportSource[],
  options: ImportToBookshelfOptions = {},
): Promise<ChatImportOutcome[]> {
  const deps: ChatImportDeps = { ...productionChatImportDeps, ...options.deps };
  const timeoutMs = options.timeoutMs ?? IMPORT_TOOL_TIMEOUT_MS;

  if (items.length === 0) return [];
  if (!deps.isDesktop()) {
    return items.map(item => ({
      source: item.value,
      status: 'failed' as const,
      title: displayName(item),
      errorCode: 'DESKTOP_ONLY',
      reason: i18n.t('import:chat.desktopOnly'),
    }));
  }

  async function runOne(item: ChatImportSource): Promise<ChatImportOutcome> {
    const base = { source: item.value, title: displayName(item) };
    const [result] = item.destDir
      ? await deps.importBooks([{ type: 'path', path: item.value } satisfies ParseSource], undefined, undefined, { destDir: item.destDir })
      : await deps.importBooks([{ type: 'path', path: item.value } satisfies ParseSource]);

    if (!result) {
      return { ...base, status: 'failed', errorCode: 'PARSE_FAILED', reason: i18n.t('import:chat.noResult') };
    }
    if (result.error === 'DUPLICATE') {
      const existing = deps.findBookByPath(item.value);
      const topicName = existing ? await deps.topicNameOf(existing.topicId) : null;
      return {
        ...base,
        status: 'duplicate',
        ...(existing ? { title: existing.title, bookId: existing.id, format: existing.format } : {}),
        // 新布局按内容查重，路径对不上；以导入链路报的那本为准
        ...(!existing && result.existingBookId ? { bookId: result.existingBookId } : {}),
        topicName,
        ...(existing ? { importedAgo: importedAgoText(existing.createdAt, deps.now()) } : {}),
      };
    }
    if (!result.book) {
      return {
        ...base,
        status: 'failed',
        errorCode: importErrorCode(result.errorMessage),
        reason: importErrorText(result.errorMessage, i18n.t('import:chat.parseFailed')),
      };
    }

    const book = result.book;
    // 媒体（决策 13）：转写完成前给不出主题，此处就明说，不假装归好了类
    if (book.format === 'transcript') {
      return { ...base, status: 'transcribing', title: book.title, bookId: book.id, format: book.format };
    }

    // 导入不再自动分类：不等归类结果，直接回执「落在未整理」（topicName=null）
    return {
      ...base,
      status: 'imported',
      title: book.title,
      bookId: book.id,
      format: book.format,
      topicName: null,
    };
  }

  const outcomes: ChatImportOutcome[] = [];
  // 超时闸：整批共用一个（决策 14 的「工具最多等 8 秒」是整体口径，不是每条各等 8 秒）
  let expired = false;
  let expireTimer: ReturnType<typeof setTimeout> | undefined;
  const expired$ = new Promise<'expired'>(resolve => {
    expireTimer = setTimeout(() => { expired = true; resolve('expired'); }, timeoutMs);
  });
  // 后台队列：串行接力，保持与前台同样的「一次只跑一本」（AI 归类队列本就是串行的，
  // 并发只会让主题重复创建的老问题回来）
  let tail: Promise<unknown> = Promise.resolve();

  const runInBackground = (item: ChatImportSource) => {
    tail = tail
      .then(() => runOne(item))
      .then(outcome => { deps.notify(backgroundDoneText(outcome)); })
      .catch(err => { console.warn('[chatImport] background import failed:', item.value, err); });
  };

  try {
    for (const item of items) {
      const invalid = validate(item, options.anyFormat);
      if (invalid) {
        outcomes.push({ source: item.value, title: displayName(item), ...invalid });
        continue;
      }
      if (expired) {
        outcomes.push({ source: item.value, status: 'background', title: displayName(item) });
        runInBackground(item);
        continue;
      }
      const running = runOne(item).catch((err: unknown) => ({
        source: item.value,
        status: 'failed' as const,
        title: displayName(item),
        errorCode: importErrorCode(String(err)),
        reason: importErrorText(String(err), i18n.t('import:chat.importError')),
      }));
      // 已经在飞的那一条不撤销：超时只是「不等了」，它继续跑完再 toast
      tail = running.then(() => undefined, () => undefined);
      const settled = await Promise.race([running, expired$]);
      if (settled === 'expired') {
        outcomes.push({ source: item.value, status: 'background', title: displayName(item) });
        void running.then(outcome => { deps.notify(backgroundDoneText(outcome)); });
        continue;
      }
      outcomes.push(settled);
    }
  } finally {
    clearTimeout(expireTimer);
  }

  return outcomes;
}

/** 收不下的来源提前拦掉：省一次必然失败的解析，也给模型一句能复述的理由 */
function validate(item: ChatImportSource, anyFormat = false): Pick<ChatImportOutcome, 'status' | 'errorCode' | 'reason'> | null {
  const value = item.value.trim();
  if (!value) {
    return { status: 'failed', errorCode: 'EMPTY_SOURCE', reason: i18n.t('import:chat.emptySource') };
  }
  if (item.kind === 'url') {
    return isHttpUrl(value)
      ? null
      : { status: 'failed', errorCode: 'BAD_URL', reason: i18n.t('import:chat.badUrl') };
  }
  if (isHttpUrl(value)) return null; // 模型把 kind 标错时按内容走，不为一个标签报错
  return anyFormat || isSupportedImportPath(value)
    ? null
    : { status: 'failed', errorCode: 'UNSUPPORTED_FORMAT', reason: i18n.t('import:chat.unsupportedFormat') };
}

// ── 放进主题文件夹（助手 manage_files 的 import）─────────────────────────────

/** 放进文件夹的一条来源：网址、本机文件或文件夹、订阅条目（value 是条目的完整 id） */
export interface FolderImportSource {
  kind: 'url' | 'file' | 'feed';
  value: string;
}

/** 放进文件夹的结局：imported / transcribing / background / failed 同导入；撞了重复的按界面口径成 skipped / aliased，或挪过来算 imported */
export interface FolderImportOutcome {
  /** 来自哪一条来源 */
  source: string;
  /** 文件夹展开出来的那个文件 */
  file?: string;
  status: 'imported' | 'skipped' | 'aliased' | 'transcribing' | 'background' | 'failed';
  title: string;
  bookId?: string;
  /** 资料所在的位置；aliased 是新放的替身 */
  rel?: string;
  /** 库里本来就有、原在待整理，这次挪了过来 */
  movedFromInbox?: boolean;
  /** skipped / aliased：已有那份存放在哪个主题 */
  existingTopic?: string;
  reason?: string;
}

export interface FolderImportOptions {
  /** 把订阅条目收录成资料（落待整理）；已收录过的还旧账，created=false */
  saveFeedItem?: (itemId: string) => Promise<{ bookId: string; created: boolean }>;
  timeoutMs?: number;
  deps?: Partial<ChatImportDeps>;
}

/**
 * 导入进 destDir（相对 wiki 根）：本机文件夹先清点成逐个文件、保留原来的结构（同导入弹窗的 runFilesPlan），
 * 网址和文件走 importToBookshelf（同一个等待窗口，超时转后台，导完照样落在 destDir），订阅条目先收录成资料。
 * 撞了重复的按界面那一套（bookRefs.classifyDuplicate）：目标主题里已有 → 跳过；还在待整理 → 挪过来；在别的主题 → 放替身。
 * 逐条给结局，不抛错。
 */
export async function importIntoFolder(
  sources: FolderImportSource[],
  destDir: string,
  options: FolderImportOptions = {},
): Promise<FolderImportOutcome[]> {
  const [{ scanImportPaths }, { importSubDir }, refs, { refreshWikiViews }, { getAllBooks }, { useWikiStore }, { useWikiIndexStore }, { getApi }] =
    await Promise.all([
      import('./photoService'),
      import('./fileService'),
      import('./sources/bookRefs'),
      import('./sources/bookFolders'),
      import('./bookService'),
      import('@/stores/wikiStore'),
      import('@/stores/wikiIndexStore'),
      import('./api'),
    ]);
  const dir = destDir.replace(/^\/+|\/+$/g, '');
  const outcomes: FolderImportOutcome[] = [];
  const items: Array<ChatImportSource & { origin: string; file?: string }> = [];
  const feeds: string[] = [];

  for (const source of sources) {
    if (source.kind === 'feed') {
      feeds.push(source.value);
      continue;
    }
    if (source.kind === 'file') {
      const scan = await scanImportPaths([source.value], 'files').catch(() => null);
      if (scan && scan.roots.length > 0) {
        const files = scan.plan.categories.flatMap(category => category.files);
        if (files.length === 0) {
          outcomes.push({ source: source.value, status: 'failed', title: getFileName(source.value), reason: i18n.t('import:chat.emptyFolder') });
        }
        for (const file of files) {
          const sub = importSubDir(file, scan.roots);
          items.push({ kind: 'file', value: file, destDir: sub ? `${dir}/${sub}` : dir, origin: source.value, file });
        }
        continue;
      }
    }
    items.push({ kind: source.kind, value: source.value, destDir: dir, origin: source.value });
  }

  const imported = items.length > 0
    ? await importToBookshelf(items, { anyFormat: true, ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}), ...(options.deps ? { deps: options.deps } : {}) })
    : [];
  let books = await getAllBooks().catch(() => [] as Book[]);
  const root = useWikiStore.getState().root;
  const handled = new Set<string>();
  let touched = false;
  const firstSegment = (rel: string) => rel.split('/')[0];

  /** 一本已在库里的书按界面口径放进 target：新收录的直接挪；重复的看它现在在哪 */
  const settle = async (book: Book, target: string, head: Omit<FolderImportOutcome, 'status'>, isNew: boolean): Promise<FolderImportOutcome> => {
    const base = { ...head, title: book.title, bookId: book.id };
    if (!root) return { ...base, status: 'failed', reason: i18n.t('import:chat.duplicateUnknown') };
    const index = useWikiIndexStore.getState().index;
    const place = handled.has(book.id) ? 'same' : refs.classifyDuplicate(book, target, index);
    handled.add(book.id);
    // 挪原文、放替身走知识库服务的写入命令（任务 14a）：挪动、改引用、删目标主题里多余的替身、git 提交在服务里一个事务
    if (isNew || place === 'inbox') {
      let to = book.relPath;
      if (book.relPath) {
        const [moved] = await getApi().call('files.move', { entries: [{ kind: 'book', rel: book.relPath, bookId: book.id }], targetDir: target });
        if (moved?.status === 'failed') throw new Error(moved.reason ?? i18n.t('import:chat.unknownReason'));
        if (moved?.status === 'moved') {
          touched = true;
          to = moved.to ?? to;
        }
      }
      return { ...base, status: 'imported', ...(to ? { rel: to } : {}), ...(isNew ? {} : { movedFromInbox: true }) };
    }
    if (place === 'same') {
      return { ...base, status: 'skipped', ...(book.relPath ? { rel: book.relPath, existingTopic: firstSegment(book.relPath) } : {}) };
    }
    const [alias] = await getApi().call('files.addAliases', { bookIds: [book.id], destDir: target });
    if (!alias || alias.status === 'failed' || !alias.rel) throw new Error(alias?.reason ?? i18n.t('import:chat.unknownReason'));
    touched = true;
    return { ...base, status: 'aliased', rel: alias.rel, ...(book.relPath ? { existingTopic: firstSegment(book.relPath) } : {}) };
  };

  for (const [i, outcome] of imported.entries()) {
    const item = items[i];
    const head = { source: item.origin, ...(item.file ? { file: item.file } : {}), title: outcome.title, ...(outcome.bookId ? { bookId: outcome.bookId } : {}) };
    const book = outcome.bookId ? books.find(each => each.id === outcome.bookId) : undefined;
    try {
      switch (outcome.status) {
        case 'imported':
        case 'transcribing':
          outcomes.push({ ...head, status: outcome.status, ...(book?.relPath ? { rel: book.relPath } : {}) });
          break;
        case 'background':
          outcomes.push({ ...head, status: 'background' });
          break;
        case 'duplicate':
          outcomes.push(book
            ? await settle(book, item.destDir ?? dir, head, false)
            : { ...head, status: 'failed', reason: i18n.t('import:chat.duplicateUnknown') });
          break;
        default:
          outcomes.push({ ...head, status: 'failed', reason: outcome.reason ?? i18n.t('import:chat.unknownReason') });
      }
    } catch (e) {
      outcomes.push({ ...head, status: 'failed', reason: e instanceof Error ? e.message : String(e) });
    }
  }

  for (const itemId of feeds) {
    const head = { source: itemId, title: itemId };
    try {
      if (!options.saveFeedItem) throw new Error(i18n.t('import:chat.desktopOnly'));
      const saved = await options.saveFeedItem(itemId);
      books = await getAllBooks();
      const book = books.find(each => each.id === saved.bookId);
      outcomes.push(book
        ? await settle(book, dir, { ...head, bookId: saved.bookId }, saved.created)
        : { ...head, bookId: saved.bookId, status: 'failed', reason: i18n.t('import:chat.duplicateUnknown') });
    } catch (e) {
      outcomes.push({ ...head, status: 'failed', reason: e instanceof Error ? e.message : String(e) });
    }
  }

  if (touched) await refreshWikiViews();
  return outcomes;
}
