/**
 * chatImportService.test.ts — 对话内导入的编排（决策 8/9/13/14/16）
 *
 * 依赖全部注入桩：不碰真 DB、不弹真 toast、不跑真解析。这一层只该保证四件事——
 * 逐条串行、等到 AI 归类再回话、8 秒超时转后台并在后台完成时提示、任何失败都翻成结构化结局。
 */
import { describe, it, expect, vi } from 'vitest';

// bookStore → bookService → parsers 会连带加载 pdfjs（jsdom 里缺 DOMMatrix）；
// 本用例的依赖全走桩，真解析器一行都不需要
vi.mock('pdfjs-dist', () => ({
  getDocument: () => ({ promise: Promise.resolve({}), destroy: () => Promise.resolve() }),
  GlobalWorkerOptions: { workerSrc: '' },
}));

import {
  backgroundDoneText,
  importToBookshelf,
  importedAgoText,
  type ChatImportDeps,
} from '../chatImportService';
import type { Book } from '@/types/book';
import type { ImportResult } from '@/stores/bookStore';
import type { LightweightAiResult } from '../lightweightAiService';

function book(over: Partial<Book> = {}): Book {
  return {
    id: 'b1',
    filePath: '/tmp/深度工作.pdf',
    title: '深度工作',
    author: '',
    language: 'zh',
    format: 'pdf',
    createdAt: 1_700_000_000_000,
    topicId: null,
    ...over,
  };
}

function ai(over: Partial<LightweightAiResult> = {}): LightweightAiResult {
  return {
    aiSummary: '讲专注力的书',
    tags: [],
    topicId: 't1',
    topicSource: 'ai',
    topicName: '注意力与专注',
    topicIsNew: false,
    ...over,
  };
}

/** 默认桩：导入立刻成功，归类结果同步回调 */
function deps(over: Partial<ChatImportDeps> = {}): Partial<ChatImportDeps> {
  return {
    importBooks: vi.fn(async (_sources, _onErr, onClassified) => {
      const created = book();
      onClassified?.(created.id, ai());
      return [{ filePath: created.filePath, book: created }] satisfies ImportResult[];
    }),
    findBookByPath: () => undefined,
    topicNameOf: async () => null,
    notify: vi.fn(),
    isDesktop: () => true,
    now: () => 1_700_000_000_000 + 3 * 86_400_000,
    ...over,
  };
}

describe('importToBookshelf', () => {
  it('导入成功带回书名、主题与摘要（决策 5）', async () => {
    const [outcome] = await importToBookshelf(
      [{ kind: 'file', value: '/tmp/深度工作.pdf' }],
      { deps: deps() },
    );
    expect(outcome).toMatchObject({
      status: 'imported',
      title: '深度工作',
      bookId: 'b1',
      format: 'pdf',
      topicName: '注意力与专注',
      summary: '讲专注力的书',
    });
  });

  it('多条按给出顺序串行导入（决策 16）', async () => {
    const seen: string[] = [];
    const outcomes = await importToBookshelf(
      [
        { kind: 'file', value: '/tmp/a.pdf' },
        { kind: 'file', value: '/tmp/b.epub' },
      ],
      {
        deps: deps({
          importBooks: vi.fn(async (sources, _e, onClassified) => {
            seen.push(sources[0].path);
            const created = book({ id: sources[0].path, filePath: sources[0].path, title: sources[0].path });
            onClassified?.(created.id, ai());
            return [{ filePath: created.filePath, book: created }];
          }),
        }),
      },
    );
    expect(seen).toEqual(['/tmp/a.pdf', '/tmp/b.epub']);
    expect(outcomes.map(o => o.status)).toEqual(['imported', 'imported']);
  });

  it('查重命中转成人话，带出已在架那本的主题与导入时间（决策 8）', async () => {
    const existing = book({ id: 'old', topicId: 't9' });
    const [outcome] = await importToBookshelf(
      [{ kind: 'file', value: '/tmp/深度工作.pdf' }],
      {
        deps: deps({
          importBooks: vi.fn(async () => [{ filePath: '/tmp/深度工作.pdf', error: 'DUPLICATE' as const }]),
          findBookByPath: () => existing,
          topicNameOf: async () => '注意力与专注',
        }),
      },
    );
    expect(outcome).toMatchObject({
      status: 'duplicate',
      title: '深度工作',
      bookId: 'old',
      topicName: '注意力与专注',
      importedAgo: '3 天前导入',
    });
  });

  it('媒体导入后是 transcribing，明确没有主题（决策 13）', async () => {
    const [outcome] = await importToBookshelf(
      [{ kind: 'file', value: '/tmp/播客.mp3' }],
      {
        deps: deps({
          importBooks: vi.fn(async () => [{
            filePath: '/tmp/播客.mp3',
            book: book({ id: 'm1', format: 'transcript', title: '第 42 期' }),
          }]),
        }),
      },
    );
    expect(outcome).toMatchObject({ status: 'transcribing', title: '第 42 期', bookId: 'm1' });
    expect(outcome.topicName).toBeUndefined();
  });

  it('解析失败翻成中文原因 + 错误码（决策 9）', async () => {
    const [outcome] = await importToBookshelf(
      [{ kind: 'url', value: 'https://www.zhihu.com/question/1/answer/2' }],
      {
        deps: deps({
          importBooks: vi.fn(async () => [{
            filePath: 'x',
            error: 'PARSE_FAILED' as const,
            errorMessage: 'Error: ZHIHU_LOGIN_REQUIRED',
          }]),
        }),
      },
    );
    expect(outcome).toMatchObject({
      status: 'failed',
      errorCode: 'ZHIHU_LOGIN_REQUIRED',
      reason: '该知乎回答需要登录才能查看，暂时无法导入',
    });
  });

  it('导入抛错也翻成结构化结局，绝不外抛', async () => {
    const [outcome] = await importToBookshelf(
      [{ kind: 'url', value: 'https://a.com/x' }],
      { deps: deps({ importBooks: vi.fn(async () => { throw new Error('HTTP 403 forbidden'); }) }) },
    );
    expect(outcome.status).toBe('failed');
    expect(outcome.reason).toBe('该网页需要登录才能访问，无法导入');
  });

  it('超时未导完 → 本条转后台，后续条目一并转后台，完成时 toast（决策 14）', async () => {
    const notify = vi.fn();
    let release: (() => void) | undefined;
    const outcomes = await importToBookshelf(
      [
        { kind: 'file', value: '/tmp/大文件.pdf' },
        { kind: 'file', value: '/tmp/后面那本.epub' },
      ],
      {
        timeoutMs: 20,
        deps: deps({
          notify,
          importBooks: vi.fn(async (sources, _e, onClassified) => {
            const created = book({ id: sources[0].path, filePath: sources[0].path, title: '系统架构设计' });
            if (!release) {
              await new Promise<void>(resolve => { release = resolve; });
            }
            onClassified?.(created.id, ai({ topicName: '工程与系统' }));
            return [{ filePath: created.filePath, book: created }];
          }),
        }),
      },
    );

    expect(outcomes.map(o => o.status)).toEqual(['background', 'background']);
    expect(notify).not.toHaveBeenCalled();

    release?.();
    // 让后台队列跑完（第一条 → 第二条）
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(notify).toHaveBeenCalledWith('《系统架构设计》导入完成，已归入主题「工程与系统」');
  });

  it('AI 归类迟迟不回时不干等，落成「未归类」而不是卡住', async () => {
    const [outcome] = await importToBookshelf(
      [{ kind: 'file', value: '/tmp/x.pdf' }],
      {
        classifyCapMs: 10,
        deps: deps({
          importBooks: vi.fn(async () => [{ filePath: '/tmp/x.pdf', book: book() }]),
        }),
      },
    );
    expect(outcome).toMatchObject({ status: 'imported', topicName: null });
  });

  it('非法来源提前拦下，给模型一句能复述的理由', async () => {
    const outcomes = await importToBookshelf(
      [
        { kind: 'url', value: 'example.com/x' },
        { kind: 'file', value: '/tmp/movie.mkv' },
        { kind: 'file', value: '  ' },
      ],
      { deps: deps() },
    );
    expect(outcomes.map(o => o.errorCode)).toEqual(['BAD_URL', 'UNSUPPORTED_FORMAT', 'EMPTY_SOURCE']);
  });

  it('非桌面端一律礼貌拒绝（决策 10）', async () => {
    const importBooks = vi.fn();
    const outcomes = await importToBookshelf(
      [{ kind: 'url', value: 'https://a.com' }],
      { deps: deps({ isDesktop: () => false, importBooks }) },
    );
    expect(outcomes[0]).toMatchObject({ status: 'failed', errorCode: 'DESKTOP_ONLY' });
    expect(importBooks).not.toHaveBeenCalled();
  });
});

describe('文案', () => {
  it('importedAgoText 只做到天', () => {
    const base = 1_700_000_000_000;
    expect(importedAgoText(base, base)).toBe('今天导入');
    expect(importedAgoText(base, base + 86_400_000)).toBe('昨天导入');
    expect(importedAgoText(base, base + 3 * 86_400_000)).toBe('3 天前导入');
  });

  it('backgroundDoneText 四态各有说法', () => {
    expect(backgroundDoneText({ source: 's', status: 'imported', title: 'A', topicName: 'T' }))
      .toBe('《A》导入完成，已归入主题「T」');
    expect(backgroundDoneText({ source: 's', status: 'imported', title: 'A', topicName: null }))
      .toBe('《A》导入完成');
    expect(backgroundDoneText({ source: 's', status: 'transcribing', title: 'A' }))
      .toBe('《A》已导入，正在转写中，完成后自动归类');
    expect(backgroundDoneText({ source: 's', status: 'failed', title: 'A', reason: '抓不到正文' }))
      .toBe('《A》导入失败：抓不到正文');
  });
});
