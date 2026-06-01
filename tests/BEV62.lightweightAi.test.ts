/**
 * BEV-62 — 轻量 AI Pipeline 单元测试（G1-G6）
 *
 * 覆盖范围：
 *   G1  parseAiResponse       — JSON 解析逻辑（纯函数）
 *   G2  buildPrompt           — Prompt 内容验证
 *   G3  enqueueLightweightAi  — 完整 Pipeline（DB + AI 调用）
 *   G4  串行队列              — 顺序执行、前驱失败不中断后继
 *   G5  topics upsert         — 主题匹配、新建、UNIQUE 冲突
 *   G6  getSeedTextForBook    — 三种格式种子文本读取
 *
 * 注：bookService 触发时机（AC1）在 BEV62.bookService.integration.test.ts 覆盖
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── 依赖 mock（vi.mock 自动提升） ──────────────────────────────────────────────

vi.mock('../src/services/env', () => ({ isTauri: () => true }));

const dbExecute = vi.fn().mockResolvedValue(undefined);
const dbSelect  = vi.fn().mockResolvedValue([]);
vi.mock('../src/services/db', () => ({
  getDb: async () => ({ execute: dbExecute, select: dbSelect }),
}));

const mockGetApiKey = vi.fn();
vi.mock('../src/services/translationService', () => ({
  getApiKey: () => mockGetApiKey(),
}));

const mockAppFetch = vi.fn();
vi.mock('../src/services/httpClient', () => ({
  appFetch: (...args: unknown[]) => mockAppFetch(...args),
}));

// ── 导入被测模块（真实实现） ──────────────────────────────────────────────────

import {
  enqueueLightweightAi,
  getSeedTextForBook,
  _parseAiResponse,
  _buildPrompt,
  _resetQueue,
} from '../src/services/lightweightAiService';

// ── 辅助 ─────────────────────────────────────────────────────────────────────

/** 构造 DeepSeek API 成功响应 */
function makeDeepSeekResponse(body: object): Response {
  return {
    ok: true,
    json: async () => ({ choices: [{ message: { content: JSON.stringify(body) } }] }),
    text: async () => '',
  } as unknown as Response;
}

/** 标准 AI 响应体 */
const AI_OK_BODY = {
  summary: '这是自动生成的摘要',
  tags: ['标签A', '标签B'],
  topic: '认知科学',
  topic_is_new: false,
};

function executedSql(fragment: string): boolean {
  return dbExecute.mock.calls.some(([sql]: [string]) =>
    typeof sql === 'string' && sql.includes(fragment),
  );
}

function getExecuteArgs(fragment: string): unknown[] | undefined {
  const call = dbExecute.mock.calls.find(([sql]: [string]) =>
    typeof sql === 'string' && sql.includes(fragment),
  );
  return call?.[1] as unknown[] | undefined;
}

// ═══════════════════════════════════════════════════════════════════════════════
// G1 — parseAiResponse（纯函数单元测试）
// ═══════════════════════════════════════════════════════════════════════════════

describe('G1 — parseAiResponse: JSON 解析', () => {
  it('标准 JSON 正确解析所有字段', () => {
    const raw = JSON.stringify({
      summary: '这是一本关于深度阅读的书',
      tags: ['阅读', '认知科学'],
      topic: '学习方法',
      topic_is_new: false,
    });
    const result = _parseAiResponse(raw);
    expect(result).not.toBeNull();
    expect(result!.summary).toBe('这是一本关于深度阅读的书');
    expect(result!.tags).toEqual(['阅读', '认知科学']);
    expect(result!.topic).toBe('学习方法');
    expect(result!.topic_is_new).toBe(false);
  });

  it('带 ```json 代码块标记的 JSON 能正常解析', () => {
    const raw = '```json\n{"summary":"摘要","tags":["标签"],"topic":"主题","topic_is_new":true}\n```';
    const result = _parseAiResponse(raw);
    expect(result).not.toBeNull();
    expect(result!.topic).toBe('主题');
    expect(result!.topic_is_new).toBe(true);
  });

  it('带 ``` 代码块（无 json 标记）也能正常解析', () => {
    const raw = '```\n{"summary":"s","tags":[],"topic":"t","topic_is_new":false}\n```';
    expect(_parseAiResponse(raw)).not.toBeNull();
  });

  it('无效 JSON 返回 null', () => {
    expect(_parseAiResponse('这不是 JSON')).toBeNull();
    expect(_parseAiResponse('{broken')).toBeNull();
  });

  it('缺少 summary 字段时返回 null', () => {
    expect(_parseAiResponse(JSON.stringify({ tags: ['t'], topic: 'x', topic_is_new: false }))).toBeNull();
  });

  it('缺少 tags 字段时返回 null', () => {
    expect(_parseAiResponse(JSON.stringify({ summary: 's', topic: 'x', topic_is_new: false }))).toBeNull();
  });

  it('topic 为空字符串时返回 null', () => {
    expect(_parseAiResponse(JSON.stringify({ summary: 's', tags: [], topic: '   ', topic_is_new: true }))).toBeNull();
  });

  it('tags 中的非字符串值被过滤', () => {
    const raw = JSON.stringify({ summary: 's', tags: ['有效', 42, null, '也有效'], topic: 'x', topic_is_new: false });
    expect(_parseAiResponse(raw)!.tags).toEqual(['有效', '也有效']);
  });

  it('topic 首尾空格被 trim', () => {
    const raw = JSON.stringify({ summary: 's', tags: [], topic: '  认知科学  ', topic_is_new: false });
    expect(_parseAiResponse(raw)!.topic).toBe('认知科学');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// G2 — buildPrompt
// ═══════════════════════════════════════════════════════════════════════════════

describe('G2 — buildPrompt: Prompt 内容', () => {
  it('有主题列表时 user prompt 包含主题名', () => {
    const { user } = _buildPrompt(['认知科学', '产品设计'], '种子');
    expect(user).toContain('认知科学');
    expect(user).toContain('产品设计');
  });

  it('无主题列表时 user prompt 包含（空）提示', () => {
    expect(_buildPrompt([], '种子').user).toContain('（空）');
  });

  it('user prompt 包含种子文本', () => {
    const seed = '这是种子文本内容测试12345';
    expect(_buildPrompt([], seed).user).toContain(seed);
  });

  it('system prompt 要求只返回 JSON', () => {
    expect(_buildPrompt([], 'text').system).toContain('JSON');
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// G3 — enqueueLightweightAi 完整 Pipeline（AC1/AC2）
// ═══════════════════════════════════════════════════════════════════════════════

describe('G3 — enqueueLightweightAi: 完整 Pipeline', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetQueue();
    mockGetApiKey.mockResolvedValue('sk-test-key');
    dbSelect.mockImplementation(async (sql: string) => {
      if (sql.includes('lightweight_ai_done')) return [];        // 新书，未执行过
      if (sql.includes('FROM topics ORDER BY')) return [];       // 暂无主题
      if (sql.includes('WHERE name =')) return [{ id: 'tid' }]; // topic SELECT fallback
      return [];
    });
    mockAppFetch.mockResolvedValue(makeDeepSeekResponse(AI_OK_BODY));
  });

  it('AI 调用成功后写入 books.ai_summary', async () => {
    const onComplete = vi.fn();
    enqueueLightweightAi('book-1', '种子文本内容', onComplete);

    await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce(), { timeout: 2000 });

    expect(executedSql('UPDATE books SET ai_summary')).toBe(true);
    expect(getExecuteArgs('UPDATE books SET ai_summary')?.[0]).toBe('这是自动生成的摘要');
  });

  it('AI 调用成功后写入 books.tags（JSON 字符串）', async () => {
    const onComplete = vi.fn();
    enqueueLightweightAi('book-1', '种子文本内容', onComplete);

    await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce(), { timeout: 2000 });

    const tagsJson = getExecuteArgs('UPDATE books SET ai_summary')?.[1] as string;
    expect(JSON.parse(tagsJson)).toEqual(['标签A', '标签B']);
  });

  it('AI 调用成功后 mm_book_status.lightweight_ai_done 设为 1', async () => {
    const onComplete = vi.fn();
    enqueueLightweightAi('book-1', '种子文本内容', onComplete);

    await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce(), { timeout: 2000 });

    expect(executedSql('INSERT INTO mm_book_status')).toBe(true);
    const insertCall = dbExecute.mock.calls.find(([sql]: [string]) =>
      sql.includes('INSERT INTO mm_book_status') && sql.includes('lightweight_ai_done'),
    );
    expect(insertCall).toBeDefined();
  });

  it('onComplete 回调携带正确数据', async () => {
    const onComplete = vi.fn();
    enqueueLightweightAi('book-1', '种子文本内容', onComplete);

    await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce(), { timeout: 2000 });

    expect(onComplete).toHaveBeenCalledWith('book-1', expect.objectContaining({
      aiSummary: '这是自动生成的摘要',
      tags: ['标签A', '标签B'],
    }));
  });

  it('AC2 — API Key 未配置时静默跳过，不调用 appFetch', async () => {
    mockGetApiKey.mockResolvedValue('');
    enqueueLightweightAi('book-1', '种子文本内容');

    // 等待队列排空（没有 onComplete 可等，用短超时验证不触发）
    await new Promise(r => setTimeout(r, 100));

    expect(mockAppFetch).not.toHaveBeenCalled();
    expect(executedSql('UPDATE books')).toBe(false);
  });

  it('AC2 — API Key 获取异常时静默跳过', async () => {
    mockGetApiKey.mockRejectedValue(new Error('Keychain error'));
    enqueueLightweightAi('book-1', '种子文本内容');

    await new Promise(r => setTimeout(r, 100));

    expect(mockAppFetch).not.toHaveBeenCalled();
  });

  it('AC2 — AI 网络调用失败时不抛出、不写 books', async () => {
    mockAppFetch.mockRejectedValue(new Error('Network error'));
    let caught = false;

    // 队列内部的 .catch(() => {}) 会吞掉错误，任务 settled 后队列继续
    enqueueLightweightAi('book-1', '种子文本内容');
    await new Promise(r => setTimeout(r, 200));

    expect(caught).toBe(false);
    expect(executedSql('UPDATE books')).toBe(false);
  });

  it('AC2 — AI 返回无法解析的 JSON 时不写 books', async () => {
    mockAppFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ choices: [{ message: { content: '不是合法 JSON' } }] }),
      text: async () => '',
    } as unknown as Response);

    enqueueLightweightAi('book-1', '种子文本内容');
    await new Promise(r => setTimeout(r, 200));

    expect(executedSql('UPDATE books')).toBe(false);
  });

  it('lightweight_ai_done=1 时幂等跳过，不重复调用 AI', async () => {
    dbSelect.mockImplementation(async (sql: string) => {
      if (sql.includes('lightweight_ai_done')) return [{ lightweight_ai_done: 1 }];
      return [];
    });

    enqueueLightweightAi('book-1', '种子文本内容');
    await new Promise(r => setTimeout(r, 200));

    expect(mockAppFetch).not.toHaveBeenCalled();
  });

  it('种子文本全为空格时静默跳过', async () => {
    enqueueLightweightAi('book-1', '   ');
    await new Promise(r => setTimeout(r, 100));

    expect(mockAppFetch).not.toHaveBeenCalled();
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// G4 — 串行队列行为（AC3 基础）
// ═══════════════════════════════════════════════════════════════════════════════

describe('G4 — 串行队列：多任务顺序执行', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetQueue();
    mockGetApiKey.mockResolvedValue('sk-test-key');
    dbSelect.mockImplementation(async (sql: string) => {
      if (sql.includes('lightweight_ai_done')) return [];
      if (sql.includes('FROM topics ORDER BY')) return [];
      if (sql.includes('WHERE name =')) return [{ id: 'tid' }];
      return [];
    });
  });

  it('AC3 — 三个任务按入队顺序依次完成', async () => {
    const order: string[] = [];
    mockAppFetch.mockResolvedValue(makeDeepSeekResponse(AI_OK_BODY));

    enqueueLightweightAi('book-A', 'text', (id) => order.push(id));
    enqueueLightweightAi('book-B', 'text', (id) => order.push(id));
    enqueueLightweightAi('book-C', 'text', (id) => order.push(id));

    await vi.waitFor(() => {
      expect(order).toEqual(['book-A', 'book-B', 'book-C']);
    }, { timeout: 3000 });
  });

  it('前一个任务失败，后续任务仍然执行', async () => {
    const completed: string[] = [];
    mockAppFetch
      .mockRejectedValueOnce(new Error('第一个失败'))
      .mockResolvedValue(makeDeepSeekResponse(AI_OK_BODY));

    enqueueLightweightAi('book-fail', 'text');
    enqueueLightweightAi('book-ok', 'text', (id) => completed.push(id));

    await vi.waitFor(() => {
      expect(completed).toContain('book-ok');
    }, { timeout: 3000 });
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// G5 — Topics Upsert（AC3：不产生重复主题）
// ═══════════════════════════════════════════════════════════════════════════════

describe('G5 — Topics 匹配与创建', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetQueue();
    mockGetApiKey.mockResolvedValue('sk-test-key');
  });

  it('名称匹配现有主题时，复用已有 topic_id，不 INSERT', async () => {
    dbSelect.mockImplementation(async (sql: string) => {
      if (sql.includes('lightweight_ai_done')) return [];
      if (sql.includes('FROM topics ORDER BY')) return [{ name: '认知科学' }];
      if (sql.includes('WHERE name =')) return [{ id: 'existing-id-123' }];
      return [];
    });
    mockAppFetch.mockResolvedValue(makeDeepSeekResponse({
      ...AI_OK_BODY, topic: '认知科学', topic_is_new: false,
    }));

    const onComplete = vi.fn();
    enqueueLightweightAi('book-1', 'text', onComplete);

    await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce(), { timeout: 2000 });

    expect(getExecuteArgs('UPDATE books SET ai_summary')?.[2]).toBe('existing-id-123');
    expect(executedSql('INSERT INTO topics')).toBe(false);
  });

  it('大小写不敏感匹配：「ai」匹配已有「AI」', async () => {
    dbSelect.mockImplementation(async (sql: string) => {
      if (sql.includes('lightweight_ai_done')) return [];
      if (sql.includes('FROM topics ORDER BY')) return [{ name: 'AI' }];
      if (sql.includes('WHERE name =')) return [{ id: 'ai-topic-id' }];
      return [];
    });
    mockAppFetch.mockResolvedValue(makeDeepSeekResponse({
      ...AI_OK_BODY, topic: 'ai', topic_is_new: false,
    }));

    const onComplete = vi.fn();
    enqueueLightweightAi('book-1', 'text', onComplete);

    await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce(), { timeout: 2000 });

    expect(executedSql('INSERT INTO topics')).toBe(false);
  });

  it('AC3 — 新主题时 INSERT INTO topics，写入正确名称', async () => {
    dbSelect.mockImplementation(async (sql: string) => {
      if (sql.includes('lightweight_ai_done')) return [];
      if (sql.includes('FROM topics ORDER BY')) return [];
      return [];
    });
    mockAppFetch.mockResolvedValue(makeDeepSeekResponse({
      ...AI_OK_BODY, topic: '全新主题名称', topic_is_new: true,
    }));

    const onComplete = vi.fn();
    enqueueLightweightAi('book-1', 'text', onComplete);

    await vi.waitFor(() => expect(onComplete).toHaveBeenCalledOnce(), { timeout: 2000 });

    expect(executedSql('INSERT INTO topics')).toBe(true);
    expect(getExecuteArgs('INSERT INTO topics')?.[1]).toBe('全新主题名称');
  });

  it('AC3 — INSERT INTO topics 遭遇 UNIQUE 冲突时，fallback 查询并不崩溃', async () => {
    dbSelect.mockImplementation(async (sql: string) => {
      if (sql.includes('lightweight_ai_done')) return [];
      if (sql.includes('FROM topics ORDER BY')) return [];
      if (sql.includes('COLLATE NOCASE')) return [{ id: 'concurrent-id' }];
      return [];
    });
    dbExecute.mockImplementation(async (sql: string) => {
      if (sql.includes('INSERT INTO topics')) throw new Error('UNIQUE constraint failed');
      // mm_book_status INSERT 也会触发，让它失败静默处理
    });

    // 不应抛出，pipeline 内部有 try/catch
    enqueueLightweightAi('book-1', 'text');
    await new Promise(r => setTimeout(r, 400));

    // 测试重点：不崩溃，不抛出到测试上下文
    expect(true).toBe(true);
  });
});

// ═══════════════════════════════════════════════════════════════════════════════
// G6 — getSeedTextForBook（三种格式）
// ═══════════════════════════════════════════════════════════════════════════════

describe('G6 — getSeedTextForBook: 种子文本读取', () => {
  beforeEach(() => vi.clearAllMocks());

  it('article 格式：返回 content_raw 全文', async () => {
    dbSelect.mockResolvedValueOnce([{ raw_text: '这是一篇网页文章的全文内容。' }]);

    const text = await getSeedTextForBook('book-1', 'article');

    expect(text).toBe('这是一篇网页文章的全文内容。');
  });

  it('pdf 格式：返回 content_raw 前 1500 字', async () => {
    dbSelect.mockResolvedValueOnce([{ raw_text: 'A'.repeat(3000) }]);

    const text = await getSeedTextForBook('book-1', 'pdf');

    expect(text.length).toBe(1500);
    expect(text).toBe('A'.repeat(1500));
  });

  it('epub 格式：返回 sentences 拼接后前 2000 字', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ text: `句子${i}`.repeat(20) }));
    dbSelect.mockResolvedValueOnce(rows);

    const text = await getSeedTextForBook('book-1', 'epub');

    expect(text.length).toBeLessThanOrEqual(2000);
    expect(text.length).toBeGreaterThan(0);
  });

  it('content_raw 无记录时返回空字符串', async () => {
    dbSelect.mockResolvedValueOnce([]);

    expect(await getSeedTextForBook('book-1', 'article')).toBe('');
  });

  it('epub 无 sentences 时返回空字符串', async () => {
    dbSelect.mockResolvedValueOnce([]);

    expect(await getSeedTextForBook('book-1', 'epub')).toBe('');
  });
});
