import { describe, it, expect } from 'vitest';
import { resolveWebCitations } from '../citationLocator';
import type { EvidenceEntry } from '../aiChatLedger';

describe('resolveWebCitations (BEV-329 PR2)', () => {
  // 构造测试用 evidence
  const createWebEvidence = (): EvidenceEntry[] => [
    {
      id: 1,
      quote: '这是网页引文',
      source: 'web',
      sourceIndex: 0,
      chunkId: '',
      cfiStart: '',
      cfiEnd: '',
      web: {
        url: 'https://example.com/article',
        pageTitle: '示例文章',
        publishedAt: '2024-01-15',
        fetchedAt: '2024-07-12',
      },
      supports: ['Q1'],
    },
    {
      id: 2,
      quote: '另一条网页引文',
      source: 'web',
      sourceIndex: 0,
      chunkId: '',
      cfiStart: '',
      cfiEnd: '',
      web: {
        url: 'https://another.com/news',
        publishedAt: '2024-07-10',
      },
      supports: ['Q2'],
    },
  ];

  it('应该过滤 W 编号并映射为 WebCitation', () => {
    const evidence = createWebEvidence();
    const wIds = [1, 2];
    const result = resolveWebCitations(wIds, evidence);

    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({
      id: 1,
      url: 'https://example.com/article',
      pageTitle: '示例文章',
      publishedAt: '2024-01-15',
      fetchedAt: '2024-07-12',
      quote: '这是网页引文',
    });
    expect(result[1].id).toBe(2);
    expect(result[1].url).toBe('https://another.com/news');
  });

  it('空输入应返回空数组', () => {
    expect(resolveWebCitations([], [])).toEqual([]);
    expect(resolveWebCitations([1], [])).toEqual([]);
    expect(resolveWebCitations([], createWebEvidence())).toEqual([]);
  });

  it('无效编号应被跳过', () => {
    const evidence = createWebEvidence();
    const wIds = [1, 999]; // 999 不存在
    const result = resolveWebCitations(wIds, evidence);

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe(1);
  });

  it('应忽略 source=\'book\' 的条目', () => {
    const evidence: EvidenceEntry[] = [
      {
        id: 1,
        quote: '书内引文',
        source: 'book',
        sourceIndex: 5,
        chunkId: 'chunk-1',
        cfiStart: 'cfi-start',
        cfiEnd: 'cfi-end',
        supports: ['Q1'],
      } as EvidenceEntry,
      {
        id: 2,
        quote: '网页引文',
        source: 'web',
        sourceIndex: 0,
        chunkId: '',
        cfiStart: '',
        cfiEnd: '',
        web: { url: 'https://example.com' },
        supports: ['Q1'],
      },
    ];
    const result = resolveWebCitations([1, 2], evidence);

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe(2);
  });

  it('应保留去重后的编号顺序', () => {
    const evidence = createWebEvidence();
    const wIds = [2, 1, 2]; // 重复的 2 应被忽略
    const result = resolveWebCitations(wIds, evidence);

    expect(result).toHaveLength(2);
    expect(result[0].id).toBe(2); // 按输入顺序
    expect(result[1].id).toBe(1);
  });
});
