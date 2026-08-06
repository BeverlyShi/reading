/**
 * aiChatTraceSink.retrieval.test.ts — P1-3a/P1-3b：sinkRetrieval 落盘 hits 补齐
 * rrfScore/fusedRank/directRead/contextPreview，字段不存在时不写 key。
 *
 * sinkRetrieval 顶部有 `if (!sinkEnabled()) return;` 门，非 Tauri 环境（vitest 恒如此）
 * 下短路，appendLine 从不被触达——这里沿用 errorLogSink.test.ts 的手法：mock isTauri()
 * 为 true、`import.meta.env.DEV = true`，让门打开；appendLine 内 traceObserver 是同步
 * 调用（先于文件写入的 await），mock 掉 @tauri-apps/plugin-fs / @tauri-apps/api/path 避免
 * 真实文件 IO 报错即可安全观测落盘 record 的形状。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/plugin-fs', () => ({
  mkdir: vi.fn(),
  writeTextFile: vi.fn(),
  BaseDirectory: { AppData: 'AppData' },
}));

vi.mock('@tauri-apps/api/path', () => ({
  appDataDir: vi.fn(() => Promise.resolve('/mock/appdata')),
  join: vi.fn((...args: string[]) => Promise.resolve(args.join('/'))),
}));

vi.mock('../env', () => ({
  isTauri: vi.fn(() => true),
}));

import { setTraceObserver, sinkRetrieval, sinkRetrievalPipeline, type TraceRecord } from '../aiChatTraceSink';
import type { SemanticSearchHit } from '../semanticSearchService';
import type { RetrievalPipelineTrace } from '../retrieval/ports';
import type { ParagraphChunk } from '../../types/mindmap';

function chunk(overrides: Partial<ParagraphChunk> = {}): ParagraphChunk {
  return {
    id: 'chunk-1',
    bookId: 'book-1',
    chapterChunkId: 'ch-1',
    text: '正文内容',
    charCount: 4,
    cfiStart: null,
    cfiEnd: null,
    seq: 0,
    contextText: null,
    structGroupId: null,
    ...overrides,
  };
}

describe('sinkRetrieval：hits 字段补齐（P1-3a）', () => {
  beforeEach(() => {
    import.meta.env.DEV = true;
  });

  afterEach(() => {
    setTraceObserver(null);
  });

  it('rrfScore/fusedRank/directRead/contextPreview/matchedBy 均存在时逐一落盘', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    const hits: SemanticSearchHit[] = [{
      chunk: chunk({ contextText: '这是 AI 生成的上下文注释' }),
      score: 0,
      rrfScore: 0.032,
      bm25Rank: 0,
      bm25Score: 2.5,
      fusedRank: 2,
      directRead: true,
      matchedBy: ['bm25'],
    }];

    await sinkRetrieval('query text', hits, false);

    expect(observer).toHaveBeenCalled();
    const record = observer.mock.calls[0][0] as TraceRecord;
    expect(record.hits?.[0]).toMatchObject({
      chunkId: 'chunk-1',
      rrfScore: 0.032,
      bm25Rank: 0,
      bm25Score: 2.5,
      fusedRank: 2,
      directRead: true,
      matchedBy: ['bm25'],
      contextPreview: '这是 AI 生成的上下文注释',
    });
  });

  it('缺省字段（无 rrfScore/fusedRank/directRead/contextText/matchedBy）时不写对应 key', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    const hits: SemanticSearchHit[] = [{
      chunk: chunk(),
      score: 0.87,
    }];

    await sinkRetrieval('query text', hits, false);

    const record = observer.mock.calls[0][0] as TraceRecord;
    const hit = record.hits?.[0];
    expect(hit).not.toHaveProperty('vectorRank');
    expect(hit).not.toHaveProperty('bm25Rank');
    expect(hit).not.toHaveProperty('bm25Score');
    expect(hit).not.toHaveProperty('rrfScore');
    expect(hit).not.toHaveProperty('fusedRank');
    expect(hit).not.toHaveProperty('matchedBy');
    expect(hit).not.toHaveProperty('directRead');
    expect(hit).not.toHaveProperty('contextPreview');
  });

  it('P1-2：lexicalQuery/rulesApplied/lexicalFallback 存在时落盘，为空数组/undefined 时不写 key', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    const hits: SemanticSearchHit[] = [
      {
        chunk: chunk({ id: 'chunk-en' }),
        score: 0.8,
        lexicalQuery: 'Busy Brain definition',
        lexicalRulesApplied: ['nfkc', 'stopwords_en'],
      },
      {
        chunk: chunk({ id: 'chunk-en-fallback' }),
        score: 0.5,
        lexicalRulesApplied: ['nfkc', 'stopwords_en'],
        lexicalFallback: 'vector_only',
      },
      {
        chunk: chunk({ id: 'chunk-zh' }),
        score: 0.6,
        lexicalQuery: '大脑忙碌的定义',
        lexicalRulesApplied: [],
      },
    ];

    await sinkRetrieval('query text', hits, false);

    const record = observer.mock.calls[0][0] as TraceRecord;
    expect(record.hits?.[0]).toMatchObject({ lexicalQuery: 'Busy Brain definition', rulesApplied: ['nfkc', 'stopwords_en'] });
    expect(record.hits?.[0]).not.toHaveProperty('lexicalFallback');
    expect(record.hits?.[1]).not.toHaveProperty('lexicalQuery');
    expect(record.hits?.[1]).toMatchObject({ rulesApplied: ['nfkc', 'stopwords_en'], lexicalFallback: 'vector_only' });
    // 中文书 rulesApplied=[] 视为「无规则套用」，不落 key（与 filteredCount=0 不落 key 同规则）
    expect(record.hits?.[2]).toMatchObject({ lexicalQuery: '大脑忙碌的定义' });
    expect(record.hits?.[2]).not.toHaveProperty('rulesApplied');
  });

  it('contextPreview 截断到 200 字', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    const longContext = 'A'.repeat(250);
    const hits: SemanticSearchHit[] = [{
      chunk: chunk({ contextText: longContext }),
      score: 0.5,
    }];

    await sinkRetrieval('query text', hits, false);

    const record = observer.mock.calls[0][0] as TraceRecord;
    const preview = record.hits?.[0].contextPreview;
    expect(preview).toBeDefined();
    expect(preview!.length).toBeLessThanOrEqual(201); // truncate() 附加省略号
  });
});

describe('sinkRetrievalPipeline：kind=retrieval_pipeline 落盘（P1-3b）', () => {
  beforeEach(() => {
    import.meta.env.DEV = true;
  });

  afterEach(() => {
    setTraceObserver(null);
  });

  it('正常检索：pipelineTrace 整体挂在记录上，phase=research', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    const trace: RetrievalPipelineTrace = {
      naturalQuery: '问题',
      lexicalQueries: [{ bookId: 'b1', lexicalQuery: '问题', rulesApplied: [] }],
      directReadOnly: false,
      rerankRequested: true,
      rerankApplied: true,
      degraded: false,
      pool: [
        {
          chunkId: 'c1', bookId: 'b1', vectorRank: 0, rrfScore: 0.03, fusedRank: 0,
          rerankScore: 0.9, rerankRank: 0, matchedBy: ['vector'],
        },
      ],
      poolTotal: 1,
    };

    await sinkRetrievalPipeline(trace);

    expect(observer).toHaveBeenCalled();
    const record = observer.mock.calls[0][0] as TraceRecord;
    expect(record.kind).toBe('retrieval_pipeline');
    expect(record.phase).toBe('research');
    expect(record.pipelineTrace).toEqual(trace);
  });

  it('降级/异常/空结果也要产出事件（degraded=true + degradedReason）', async () => {
    const observer = vi.fn();
    setTraceObserver(observer);
    const trace: RetrievalPipelineTrace = {
      naturalQuery: '问题',
      lexicalQueries: [],
      directReadOnly: false,
      rerankRequested: true,
      rerankApplied: false,
      degraded: true,
      degradedReason: 'pipeline_exception: 无 siliconflow key',
      pool: [],
      poolTotal: 0,
    };

    await sinkRetrievalPipeline(trace);

    const record = observer.mock.calls[0][0] as TraceRecord;
    expect(record.pipelineTrace?.degraded).toBe(true);
    expect(record.pipelineTrace?.degradedReason).toContain('pipeline_exception');
    expect(record.pipelineTrace?.pool).toEqual([]);
  });
});
