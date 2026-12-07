// @vitest-environment node
/**
 * indexingService.test.ts — 章节定位缺失需求 第四步：跳过裸嵌入 + 状态终态收敛
 *
 * 覆盖本次改动里最易埋坑的三处：
 *  - 有 DeepSeek key → runPhase1 跳过裸嵌入（挂载器收到空 key），且**不能**把零向量的书
 *    判成 done（必须留 pending，交由 settleIndexing 收敛）。
 *  - 无 DeepSeek key → 注释整体跳过，裸嵌入必须保留，状态正常收敛到终态。
 *  - settleIndexing 顺序：注释先行，backfill 必须等注释结束才跑——否则会抢在注释落库前
 *    以裸文本嵌入，退回"每段算两遍"。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mocks = vi.hoisted(() => ({
  invokeMock: vi.fn().mockResolvedValue(undefined),
  selectMock: vi.fn().mockResolvedValue([]),
  executeMock: vi.fn().mockResolvedValue(undefined),
  extractChaptersMock: vi.fn(),
  annotateChapterUnitsMock: vi.fn().mockResolvedValue(undefined),
  getSiliconflowKeyMock: vi.fn(),
  createEmbeddingMounterMock: vi.fn(),
  backfillBookEmbeddingsMock: vi.fn().mockResolvedValue({ ok: 0, fail: 0 }),
  annotateBookChunksMock: vi.fn().mockResolvedValue({ ok: 0, fail: 0 }),
  hasDeepseekKeyMock: vi.fn(),
  getMmBookStatusMock: vi.fn(),
  markPhase1DoneMock: vi.fn().mockResolvedValue(undefined),
  markLanguageBackfilledMock: vi.fn().mockResolvedValue(undefined),
  updateEmbeddingStatusMock: vi.fn().mockResolvedValue(undefined),
  setBookStatusErrorMock: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@/platform', async importOriginal => ({
  ...(await importOriginal<typeof import('@/platform')>()),
  invoke: (...a: unknown[]) => mocks.invokeMock(...a),
}));
vi.mock('sonner', () => ({ toast: { info: vi.fn(), error: vi.fn() } }));
vi.mock('../env', () => ({ isDesktop: () => true }));
vi.mock('../db', () => ({
  getDb: vi.fn().mockResolvedValue({
    select: (...a: unknown[]) => mocks.selectMock(...a),
    execute: (...a: unknown[]) => mocks.executeMock(...a),
  }),
}));
vi.mock('../sentenceExtractor', () => ({
  annotateAllChapters: vi.fn().mockResolvedValue([]),
  annotateChapterUnits: (...a: unknown[]) => mocks.annotateChapterUnitsMock(...a),
}));
vi.mock('../deepParse/chapterExtractor', () => ({
  extractChapters: (...a: unknown[]) => mocks.extractChaptersMock(...a),
}));
vi.mock('../epub/headlessEpub', () => ({ loadHeadlessEpubBook: vi.fn().mockResolvedValue(null) }));
vi.mock('../embeddingService', () => ({
  EMBEDDING_MODEL: 'BAAI/bge-m3@ctxTEST',
  getSiliconflowKey: (...a: unknown[]) => mocks.getSiliconflowKeyMock(...a),
  createEmbeddingMounter: (...a: unknown[]) => mocks.createEmbeddingMounterMock(...a),
  backfillBookEmbeddings: (...a: unknown[]) => mocks.backfillBookEmbeddingsMock(...a),
}));
vi.mock('../contextAnnotationService', () => ({
  annotateBookChunks: (...a: unknown[]) => mocks.annotateBookChunksMock(...a),
}));
vi.mock('../llm/llmClient', () => ({ hasDeepseekKey: (...a: unknown[]) => mocks.hasDeepseekKeyMock(...a) }));
vi.mock('../bookAnalysisService', () => ({
  getMmBookStatus: (...a: unknown[]) => mocks.getMmBookStatusMock(...a),
  markPhase1Done: (...a: unknown[]) => mocks.markPhase1DoneMock(...a),
  markLanguageBackfilled: (...a: unknown[]) => mocks.markLanguageBackfilledMock(...a),
  updateEmbeddingStatus: (...a: unknown[]) => mocks.updateEmbeddingStatusMock(...a),
  setBookStatusError: (...a: unknown[]) => mocks.setBookStatusErrorMock(...a),
}));
vi.mock('../../utils/languageDetect', () => ({ detectContentLanguage: () => null }));

import { runPhase1, ensureBookIndexed } from '../indexingService';
import type { Book } from '../../types/book';

const BOOK: Book = { id: 'b1', title: '测试书', format: 'article' } as Book;
const SF_KEY = 'sf-key';

/** 记录 mountChapter 实际被调用的次数（挂载器拿到空 key 时应为 0 次有效挂载） */
let mountedChapters: number;

beforeEach(() => {
  vi.clearAllMocks();
  mountedChapters = 0;

  mocks.getSiliconflowKeyMock.mockResolvedValue(SF_KEY);
  mocks.extractChaptersMock.mockResolvedValue([{ title: '第一章', text: '正文' }]);
  mocks.selectMock.mockResolvedValue([]);
  mocks.backfillBookEmbeddingsMock.mockResolvedValue({ ok: 0, fail: 0 });
  mocks.annotateBookChunksMock.mockResolvedValue({ ok: 1, fail: 0 });

  // 真实挂载器的关键行为：apiKey 为空串时 mountChapter 静默跳过
  mocks.createEmbeddingMounterMock.mockImplementation((apiKey: string) => ({
    mountChapter: (chunks: unknown[]) => {
      if (!apiKey || (chunks as unknown[]).length === 0) return;
      mountedChapters++;
    },
    finish: async () => ({ ok: 0, fail: 0 }),
  }));

  // annotateChapterUnits 模拟"每章落库后回调挂载"
  mocks.annotateChapterUnitsMock.mockImplementation(
    async (_units: unknown, _bookId: string, _onProgress: unknown, onPersisted: (c: unknown[]) => void) => {
      onPersisted([{ id: 'pc1' }]);
    },
  );
});

/** 取 updateEmbeddingStatus 的最后一次调用参数 */
function lastStatusCall(): unknown[] {
  const calls = mocks.updateEmbeddingStatusMock.mock.calls;
  return calls[calls.length - 1];
}

describe('runPhase1 — 裸嵌入跳过与状态终态', () => {
  it('有 DeepSeek key：跳过裸嵌入，且不把零向量的书判成 done', async () => {
    mocks.hasDeepseekKeyMock.mockResolvedValue(true);

    await runPhase1(BOOK);

    // 挂载器收到空 key → 一次有效挂载都没有
    expect(mocks.createEmbeddingMounterMock).toHaveBeenCalledWith('');
    expect(mountedChapters).toBe(0);

    // 关键回归点：终态必须留在 pending，交由 settleIndexing 收敛。
    // 若此处被写成 done，runBackfill / needsCtxRebuild / 存量重建判据会全部失真。
    expect(lastStatusCall()).toEqual(['b1', 'pending', null]);
  });

  it('无 DeepSeek key：保留裸嵌入，状态正常收敛到终态', async () => {
    mocks.hasDeepseekKeyMock.mockResolvedValue(false);

    await runPhase1(BOOK);

    expect(mocks.createEmbeddingMounterMock).toHaveBeenCalledWith(SF_KEY);
    expect(mountedChapters).toBe(1);
    expect(lastStatusCall()).toEqual(['b1', 'done', 'BAAI/bge-m3@ctxTEST']);
  });

  it('无 DeepSeek key 且无 siliconflow key：状态为 skipped，不会卡在 pending', async () => {
    mocks.hasDeepseekKeyMock.mockResolvedValue(false);
    mocks.getSiliconflowKeyMock.mockResolvedValue('');

    await runPhase1(BOOK);

    expect(lastStatusCall()).toEqual(['b1', 'skipped', null]);
  });
});

describe('settleIndexing — 注释先行，backfill 收尾', () => {
  beforeEach(() => {
    // phase1 已完成、但状态仍是 pending（runPhase1 跳过裸嵌入后的典型状态）
    mocks.getMmBookStatusMock.mockResolvedValue({
      phase1Done: true,
      embeddingStatus: 'pending',
      embeddingModel: null,
    });
    mocks.hasDeepseekKeyMock.mockResolvedValue(true);
  });

  it('backfill 必须等注释结束才跑（否则会以裸文本抢先嵌入）', async () => {
    let releaseAnnotate: () => void = () => {};
    const annotateGate = new Promise<void>((resolve) => { releaseAnnotate = resolve; });
    mocks.annotateBookChunksMock.mockImplementation(async () => {
      await annotateGate;
      return { ok: 1, fail: 0 };
    });

    await ensureBookIndexed(BOOK);

    // 收尾链是 void 调用，此刻注释被闸门卡住 → backfill 绝不能已经跑
    await Promise.resolve();
    expect(mocks.annotateBookChunksMock).toHaveBeenCalledWith('b1');
    expect(mocks.backfillBookEmbeddingsMock).not.toHaveBeenCalled();

    releaseAnnotate();
    await vi.waitFor(() => expect(mocks.backfillBookEmbeddingsMock).toHaveBeenCalled());
  });

  it('该书正在重分块时不收尾（避免与写库并发撞 database is locked）', async () => {
    // 2026-07-31 实测复现：画布页已在跑 runPhase1，阅读器再触发 ensureBookIndexed，
    // runPhase1 的重入保护静默 return，调用方读到上一轮遗留的 phase1Done=true 便触发
    // 收尾链，与仍在写库的重建并发 → backfill_chunk_fts 与 annotateOneChapter 的
    // db.select 双双撞锁 → 339 段只成 2 段，随后被裸文本嵌完并标 done。
    let releasePhase1: () => void = () => {};
    const gate = new Promise<void>((resolve) => { releasePhase1 = resolve; });
    mocks.annotateChapterUnitsMock.mockImplementation(async () => { await gate; });
    mocks.getMmBookStatusMock.mockResolvedValue({
      phase1Done: true, embeddingStatus: 'pending', embeddingModel: null,
    });
    mocks.hasDeepseekKeyMock.mockResolvedValue(true);

    // 第一条链路：占住 phase1（不 await，让它卡在 gate 上）
    const first = runPhase1(BOOK);
    await vi.waitFor(() => expect(mocks.annotateChapterUnitsMock).toHaveBeenCalled());

    // 第二条链路：此时触发 ensureBookIndexed，绝不能开始收尾
    await ensureBookIndexed(BOOK);
    await new Promise((r) => setTimeout(r, 10));
    expect(mocks.annotateBookChunksMock).not.toHaveBeenCalled();

    releasePhase1();
    await first;
  });

  it('chunk_fts 补齐先于注释执行（不被数分钟的注释挡在后面）', async () => {
    // code review 回归：backfill_chunk_fts 原本是 runBackfill 的第一件事（code review #10
    // 特意前置），settleIndexing 把注释插在 runBackfill 之前后，老库的 BM25 通道会失效数
    // 分钟。修复为 settleIndexing 先单独跑一次 fts 补齐。
    const order: string[] = [];
    mocks.invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'backfill_chunk_fts') order.push('fts');
      return undefined;
    });
    mocks.annotateBookChunksMock.mockImplementation(async () => {
      order.push('annotate');
      return { ok: 1, fail: 0 };
    });

    await ensureBookIndexed(BOOK);

    await vi.waitFor(() => expect(order).toContain('annotate'));
    expect(order[0]).toBe('fts');
  });

  it('注释抛异常时仍走 backfill 兜底，状态不会永久停在 pending', async () => {
    mocks.annotateBookChunksMock.mockRejectedValue(new Error('注释炸了'));

    await ensureBookIndexed(BOOK);

    await vi.waitFor(() => expect(mocks.backfillBookEmbeddingsMock).toHaveBeenCalled());
    await vi.waitFor(() =>
      expect(lastStatusCall()).toEqual(['b1', 'done', 'BAAI/bge-m3@ctxTEST']),
    );
  });
});
