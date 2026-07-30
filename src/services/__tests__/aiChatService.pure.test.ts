/**
 * aiChatService.pure.test.ts — 纯函数 / SQLite IO 单元测试
 * 覆盖：loadHistory / saveMessage / parseCitationMarkers / citationKey
 * （BEV-379：V1 prompt/工具相关用例（buildSystemPrompt/defineTools/formatToolResult）
 * 已随 V1 链路退役删除，仅保留存活模块的覆盖。）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── 1. hoisted mock 声明（vitest 要求） ───────────────────────────────────────

const {
  mockGetApiKey,
  mockSelect,
  mockExecute,
  mockFetch,
  mockSearchSimilarChunks,
  mockSearchAcrossBooks,
  mockIsBookSearchable,
  mockGetBookIndexState,
  mockWebSearch,
  mockReadWebpage,
  mockGetKeychainKey,
} = vi.hoisted(() => ({
  mockGetApiKey: vi.fn().mockResolvedValue('sk-test'),
  mockSelect: vi.fn().mockResolvedValue([]),
  mockExecute: vi.fn().mockResolvedValue(undefined),
  mockFetch: vi.fn(),
  mockSearchSimilarChunks: vi.fn().mockResolvedValue([]),
  mockSearchAcrossBooks: vi.fn().mockResolvedValue([]),
  // BEV-300 无索引显式化：默认全部可检索，个别用例按需改
  mockIsBookSearchable: vi.fn().mockResolvedValue(true),
  // BEV-301 索引状态：默认未建，个别用例按需改
  mockGetBookIndexState: vi.fn().mockResolvedValue('none'),
  // BEV-329：web 搜索和网页读取
  mockWebSearch: vi.fn().mockResolvedValue({ results: [], isWeakHit: false, unavailable: false }),
  mockReadWebpage: vi.fn().mockResolvedValue(null),
  // BEV-329：Keychain key 获取
  mockGetKeychainKey: vi.fn().mockResolvedValue(''),
}));

// ── 2. 模块 mock ──────────────────────────────────────────────────────────────

vi.mock('@/services/env', () => ({ isTauri: () => true }));
vi.mock('@/services/db', () => ({
  getDb: vi.fn().mockResolvedValue({ select: mockSelect, execute: mockExecute }),
}));
vi.mock('@/services/translationService', () => ({ getApiKey: mockGetApiKey }));
vi.mock('@/services/httpClient', () => ({ appFetch: mockFetch }));
vi.mock('@/services/semanticSearchService', () => ({
  searchSimilarChunks: mockSearchSimilarChunks,
  searchAcrossBooks: mockSearchAcrossBooks,
}));
vi.mock('@/services/bookAnalysisService', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isBookSearchable: mockIsBookSearchable,
  getBookIndexState: mockGetBookIndexState,
}));
vi.mock('@/services/webSearchService', () => ({
  webSearch: mockWebSearch,
}));
vi.mock('@/services/webReadService', () => ({
  readWebpage: mockReadWebpage,
}));
vi.mock('@/services/apiKeyStore', () => ({
  getKeychainKey: mockGetKeychainKey,
}));

import {
  loadHistory,
  saveMessage,
  parseCitationMarkers,
  citationKey,
} from '@/services/aiChatService';

describe('loadHistory', () => {
  beforeEach(() => { mockSelect.mockReset(); });

  it('返回按 created_at ASC 排序的消息', async () => {
    mockSelect.mockResolvedValueOnce([
      { id: 'id-3', role: 'assistant', content: '回答', created_at: 3000 },
      { id: 'id-2', role: 'user',      content: '问题', created_at: 2000 },
      { id: 'id-1', role: 'user',      content: '你好', created_at: 1000 },
    ]);
    const history = await loadHistory('book-001');
    expect(history[0].content).toBe('你好');
    expect(history[1].content).toBe('问题');
    expect(history[2].content).toBe('回答');
  });

  it('无记录时返回空数组', async () => {
    mockSelect.mockResolvedValueOnce([]);
    const history = await loadHistory('book-001');
    expect(history).toEqual([]);
  });

  it('正确映射 role 字段', async () => {
    // DB 以 created_at DESC 返回（新→旧），loadHistory 内部 .reverse() 后变为 ASC（旧→新）
    mockSelect.mockResolvedValueOnce([
      { id: 'a1', role: 'assistant', content: 'hello', created_at: 2 }, // 较新
      { id: 'u1', role: 'user',      content: 'hi',    created_at: 1 }, // 较旧
    ]);
    const history = await loadHistory('book-001');
    expect(history[0].role).toBe('user');      // 较旧 → index 0
    expect(history[1].role).toBe('assistant'); // 较新 → index 1
  });

  it('将 limit 参数传入 SQL 查询', async () => {
    mockSelect.mockResolvedValueOnce([]);
    await loadHistory('book-001', 5);
    expect(mockSelect).toHaveBeenCalledWith(
      expect.stringContaining('LIMIT ?'),
      ['book-001', 5],
    );
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('saveMessage', () => {
  beforeEach(() => { mockExecute.mockReset(); });

  it('写入 user 消息到 ai_conversations', async () => {
    await saveMessage('book-001', 'user', '这本书讲了什么？');
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ai_conversations'),
      expect.arrayContaining(['book-001', 'user', '这本书讲了什么？']),
    );
  });

  it('写入 assistant 消息到 ai_conversations', async () => {
    await saveMessage('book-001', 'assistant', '这本书主要讲...');
    expect(mockExecute).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO ai_conversations'),
      expect.arrayContaining(['book-001', 'assistant', '这本书主要讲...']),
    );
  });

  it('写入的 id 不为空', async () => {
    await saveMessage('book-001', 'user', 'test');
    const args = mockExecute.mock.calls[0][1] as string[];
    expect(args[0]).toBeTruthy(); // id
  });
});

// ─────────────────────────────────────────────────────────────────────────────

describe('parseCitationMarkers', () => {
  it('无 marker → 返回空', () => {
    expect(parseCitationMarkers('一段没有引用的普通回答。')).toEqual([]);
  });

  it('抽取段落编号与逐字片段', () => {
    const content = '专注是稀缺的[段落 2："attention is scarce"]。';
    expect(parseCitationMarkers(content)).toEqual([
      { chunkIndex: 2, quote: 'attention is scarce' },
    ]);
  });

  it('同段不同片段 = 两条；同段同片段去重', () => {
    const content =
      '甲[段落 4："set a goal"]。乙[段落 4："avoid caffeine"]。丙又说[段落 4："set a goal"]。';
    expect(parseCitationMarkers(content)).toEqual([
      { chunkIndex: 4, quote: 'set a goal' },
      { chunkIndex: 4, quote: 'avoid caffeine' },
    ]);
  });

  it('兼容无片段的裸标记 [段落 N]', () => {
    expect(parseCitationMarkers('文本[段落 3]')).toEqual([{ chunkIndex: 3, quote: '' }]);
  });

  it('兼容中文引号/冒号与多余空格', () => {
    expect(parseCitationMarkers('文本[段落  1：“原文片段”]')).toEqual([
      { chunkIndex: 1, quote: '原文片段' },
    ]);
  });
});

// ── BEV-155 citationKey（行内角标 → 引用映射键） ──────────────────────────────

describe('citationKey', () => {
  it('归一化空白与大小写', () => {
    expect(citationKey(2, '  Attention   IS scarce ')).toBe(citationKey(2, 'attention is scarce'));
  });
  it('段落不同 → 键不同', () => {
    expect(citationKey(1, 'x')).not.toBe(citationKey(2, 'x'));
  });
});

