/**
 * chatImportService.ts — 对话内导入的编排层（agent 工具 import_to_bookshelf 的执行体）
 *
 * 定位：**不重写导入**，只在书架那条既有管线（bookStore.importBooks → bookService.importBook）
 * 外面套三件对话特有的事——
 *  1. 串行跑多条（决策 16），逐条聚合成「给模型看的结构化结果」；
 *  2. 等一小会儿 AI 归类结果再回话（决策 5：回复里要报主题名），超时就转后台（决策 14）；
 *  3. 后台跑完用 toast 兜底告知（决策 14），不往对话里补消息。
 *
 * 绝不抛错：每条 source 的失败都翻成结构化 outcome，由 toolRuntime 转成模型能读的文案（决策 9）。
 * 依赖全部经 ChatImportDeps 注入，单测传桩即可，不碰真 DB / 真 toast。
 */

import { toast } from 'sonner';
import { isTauri } from './env';
import { getAllTopics } from './bookService';
import { isSupportedImportPath, getFileName } from './fileService';
import { importErrorCode, importErrorText } from './importErrorMessages';
import { useBookStore, type ImportResult } from '@/stores/bookStore';
import type { LightweightAiResult } from './lightweightAiService';
import type { ParseSource } from './parsers/base';
import type { Book } from '@/types/book';

/** 工具整体最多等这么久，超时未完成的条目转后台继续（决策 14：5~8 秒） */
export const IMPORT_TOOL_TIMEOUT_MS = 8_000;

/**
 * 单本书等 AI 归类的硬上限。归类可能永远不回调（没配 key、扫描版低信息量书、EPUB 无种子文本），
 * 没有这个盖子后台那条 promise 就永远悬着，toast 也永远不来。
 */
const CLASSIFY_WAIT_CAP_MS = 90_000;

export type ChatImportStatus = 'imported' | 'background' | 'duplicate' | 'transcribing' | 'failed';

/** 模型给的一条待导入来源：URL 或本地绝对路径（桌面端拖拽/选文件拿到的都是真实路径） */
export interface ChatImportSource {
  kind: 'url' | 'file';
  value: string;
  /** 展示名（附件 chip 上那个）；缺省从 value 推 */
  name?: string;
}

/** 一条来源的导入结局。既喂模型（toolRuntime 转文案），也喂 UI（对话内书卡片） */
export interface ChatImportOutcome {
  source: string;
  status: ChatImportStatus;
  title: string;
  bookId?: string;
  format?: Book['format'];
  /** null = AI 没能归类（落未归类）；undefined = 本次还轮不到归类（转写中 / 后台中） */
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
  importBooks: (sources, onDeepParseError, onClassified) =>
    useBookStore.getState().importBooks(sources, onDeepParseError, onClassified),
  findBookByPath: path => useBookStore.getState().books.find(b => b.filePath === path),
  topicNameOf: async topicId => {
    if (!topicId) return null;
    const topics = await getAllTopics().catch(() => []);
    return topics.find(t => t.id === topicId)?.name ?? null;
  },
  notify: text => { toast.success(text); },
  isDesktop: () => isTauri(),
  now: () => Date.now(),
};

export interface ImportToBookshelfOptions {
  deps?: Partial<ChatImportDeps>;
  timeoutMs?: number;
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
  if (days <= 0) return '今天导入';
  if (days === 1) return '昨天导入';
  return `${days} 天前导入`;
}

/** 后台跑完的提示文案（决策 14），与对话里的说法同一口径 */
export function backgroundDoneText(outcome: ChatImportOutcome): string {
  const title = `《${outcome.title}》`;
  switch (outcome.status) {
    case 'imported':
      return outcome.topicName
        ? `${title}导入完成，已归入主题「${outcome.topicName}」`
        : `${title}导入完成`;
    case 'transcribing':
      return `${title}已导入，正在转写中，完成后自动归类`;
    case 'duplicate':
      return `${title}已经在书架里了`;
    case 'failed':
      return `${title}导入失败：${outcome.reason ?? '未知原因'}`;
    default:
      return `${title}导入完成`;
  }
}

// ── 主流程 ──────────────────────────────────────────────────────────────────

export async function importToBookshelf(
  items: ChatImportSource[],
  options: ImportToBookshelfOptions = {},
): Promise<ChatImportOutcome[]> {
  const deps: ChatImportDeps = { ...productionChatImportDeps, ...options.deps };
  const timeoutMs = options.timeoutMs ?? IMPORT_TOOL_TIMEOUT_MS;
  const classifyCapMs = options.classifyCapMs ?? CLASSIFY_WAIT_CAP_MS;

  if (items.length === 0) return [];
  if (!deps.isDesktop()) {
    return items.map(item => ({
      source: item.value,
      status: 'failed' as const,
      title: displayName(item),
      errorCode: 'DESKTOP_ONLY',
      reason: '导入书架只能在桌面 App 里进行',
    }));
  }

  // 归类结果的等待簿：importBooks 的回调把结果投递到这里，runOne 在旁边等自己那本
  const classified = new Map<string, LightweightAiResult>();
  const waiters = new Map<string, (result: LightweightAiResult) => void>();
  const onClassified = (bookId: string, result: LightweightAiResult) => {
    classified.set(bookId, result);
    waiters.get(bookId)?.(result);
  };

  const waitClassification = (bookId: string): Promise<LightweightAiResult | null> => {
    const done = classified.get(bookId);
    if (done) return Promise.resolve(done);
    return new Promise(resolve => {
      const timer = setTimeout(() => { waiters.delete(bookId); resolve(null); }, classifyCapMs);
      waiters.set(bookId, result => {
        clearTimeout(timer);
        waiters.delete(bookId);
        resolve(result);
      });
    });
  };

  async function runOne(item: ChatImportSource): Promise<ChatImportOutcome> {
    const base = { source: item.value, title: displayName(item) };
    const [result] = await deps.importBooks(
      [{ type: 'path', path: item.value } satisfies ParseSource],
      undefined,
      onClassified,
    );

    if (!result) {
      return { ...base, status: 'failed', errorCode: 'PARSE_FAILED', reason: '导入没有返回结果' };
    }
    if (result.error === 'DUPLICATE') {
      const existing = deps.findBookByPath(item.value);
      const topicName = existing ? await deps.topicNameOf(existing.topicId) : null;
      return {
        ...base,
        status: 'duplicate',
        ...(existing ? { title: existing.title, bookId: existing.id, format: existing.format } : {}),
        topicName,
        ...(existing ? { importedAgo: importedAgoText(existing.createdAt, deps.now()) } : {}),
      };
    }
    if (!result.book) {
      return {
        ...base,
        status: 'failed',
        errorCode: importErrorCode(result.errorMessage),
        reason: importErrorText(result.errorMessage, '解析失败，没能取到正文'),
      };
    }

    const book = result.book;
    // 媒体（决策 13）：转写完成前给不出主题，此处就明说，不假装归好了类
    if (book.format === 'transcript') {
      return { ...base, status: 'transcribing', title: book.title, bookId: book.id, format: book.format };
    }

    const ai = await waitClassification(book.id);
    const topicName = ai?.topicName ?? null;
    return {
      ...base,
      status: 'imported',
      title: book.title,
      bookId: book.id,
      format: book.format,
      topicName,
      ...(ai?.topicIsNew ? { topicIsNew: true } : {}),
      ...(ai?.aiSummary ? { summary: ai.aiSummary } : {}),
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
      .catch(err => { console.warn('[chatImport] 后台导入异常:', item.value, err); });
  };

  try {
    for (const item of items) {
      const invalid = validate(item);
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
        reason: importErrorText(String(err), '导入过程出错'),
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
function validate(item: ChatImportSource): Pick<ChatImportOutcome, 'status' | 'errorCode' | 'reason'> | null {
  const value = item.value.trim();
  if (!value) {
    return { status: 'failed', errorCode: 'EMPTY_SOURCE', reason: '没有给出链接或文件路径' };
  }
  if (item.kind === 'url') {
    return isHttpUrl(value)
      ? null
      : { status: 'failed', errorCode: 'BAD_URL', reason: '不是完整的网页地址（要以 http:// 或 https:// 开头）' };
  }
  if (isHttpUrl(value)) return null; // 模型把 kind 标错时按内容走，不为一个标签报错
  return isSupportedImportPath(value)
    ? null
    : { status: 'failed', errorCode: 'UNSUPPORTED_FORMAT', reason: '暂不支持这种格式，目前支持 epub/pdf/txt 与 mp4/mov/m4a/mp3/wav' };
}
