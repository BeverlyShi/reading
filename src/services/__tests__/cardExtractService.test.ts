/**
 * cardExtractService.test.ts — BEV-297 统一卡片契约的解析层验收。
 *
 * 两层覆盖，不调真实 API：
 *  A. normalizeCard / normalizeCards / isEmptyCard 纯函数：字段翻译（content→body、steps→items）、
 *     容错纪律（conclusion 兜底 topic、未知积木降级 text、嵌套剥除、护栏截断）、空卡判据。
 *  B. extractCard 全链路（mock appFetch / apiKeyStore，即 llmClient 底层）：
 *     模型 JSON → ExtractedCard 映射、finish_reason=length 抛错。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const appFetch = vi.fn();
vi.mock('../httpClient', () => ({ appFetch: (...a: unknown[]) => appFetch(...a) }));
vi.mock('../apiKeyStore', () => ({ getKeychainKey: () => Promise.resolve('sk-test') }));

import {
  extractCard, normalizeCard, normalizeCards, isEmptyCard,
  normalizeDimensions, isEmptyDimensions,
} from '../cardExtractService';
import {
  SYSTEM_PROMPT, CARDS_SYSTEM_PROMPT, MERGE_SYSTEM_PROMPT,
  buildSharedBody, buildLeadUserPrompt, buildBlocksUserPrompt, buildDimsUserPrompt,
} from '../prompts/cardExtract';
import type { BookContext } from '../aiChatService';

const CTX: BookContext = { title: '忙碌的大脑', author: '某作者', currentChapter: '第一章' } as BookContext;

function mockResponse(payload: unknown, finishReason = 'stop') {
  appFetch.mockResolvedValueOnce({
    ok: true,
    status: 200,
    text: async () => '',
    json: async () => ({ choices: [{ finish_reason: finishReason, message: { content: JSON.stringify(payload) } }] }),
  });
}

beforeEach(() => appFetch.mockReset());

// ── A. 纯函数 ────────────────────────────────────────────────────────────────

describe('normalizeCard：完整卡解析', () => {
  it('topic/conclusion/summary + 5 种积木全解析，模型字段名翻译为存储字段名', () => {
    const card = normalizeCard({
      topic: '注意力经济',
      conclusion: '平台以免费换注意力，再把注意力卖给广告主。',
      summary: '用户不是客户，而是商品本身。',
      blocks: [
        { type: 'text', title: '机制', content: '推荐算法优化停留时长而非信息质量。' },
        { type: 'list', title: '信号', items: ['无限下拉', '变率奖励通知'] },
        { type: 'table', title: '对比', headers: ['维度', '深阅读'], rows: [['注意力', '单线程']] },
        { type: 'timeline', title: '演化', steps: [{ time: '1971', label: '西蒙提出注意力稀缺' }, { time: '', label: '信息流上线' }], loop: '循环强化' },
        { type: 'quote', title: '', content: '信息的富足造成注意力的贫乏。', source: '西蒙' },
      ],
    });
    expect(card.title).toBe('注意力经济');
    expect(card.conclusion).toBe('平台以免费换注意力，再把注意力卖给广告主。');
    expect(card.summary).toBe('用户不是客户，而是商品本身。');
    expect(card.sections.map(s => s.type)).toEqual(['text', 'list', 'table', 'timeline', 'quote']);
    expect(card.sections[0]).toMatchObject({ type: 'text', body: '推荐算法优化停留时长而非信息质量。' });
    expect(card.sections[3]).toMatchObject({
      type: 'timeline',
      items: [{ time: '1971', label: '西蒙提出注意力稀缺' }, { time: '', label: '信息流上线' }],
      loop: '循环强化',
    });
    expect(card.sections[4]).toMatchObject({ type: 'quote', body: '信息的富足造成注意力的贫乏。', source: '西蒙' });
    expect(isEmptyCard(card)).toBe(false);
  });

  it('timeline steps 宽容接受纯字符串（time 留空）；无有效步骤则整块丢弃', () => {
    const card = normalizeCard({
      topic: 'T', conclusion: 'C',
      blocks: [
        { type: 'timeline', steps: ['先发生 A', '再发生 B'] },
        { type: 'timeline', steps: [] },
        { type: 'timeline', steps: [{ time: '只有时间' }] },
      ],
    });
    expect(card.sections).toHaveLength(1);
    expect(card.sections[0]).toMatchObject({
      type: 'timeline', items: [{ time: '', label: '先发生 A' }, { time: '', label: '再发生 B' }],
    });
  });

  it('未知积木类型：有正文降级 text，无正文丢弃', () => {
    const card = normalizeCard({
      topic: 'T', conclusion: 'C',
      blocks: [
        { type: 'chart', title: '图', content: '正文在这里' },
        { type: 'bogus' },
      ],
    });
    expect(card.sections).toEqual([expect.objectContaining({ type: 'text', title: '图', body: '正文在这里' })]);
  });

  it('积木内嵌套/未知字段被剥除（扁平纪律，与手动编辑同一套 sanitize）', () => {
    const card = normalizeCard({
      topic: 'T', conclusion: 'C',
      blocks: [{ type: 'text', content: 'B', children: [{ type: 'text' }], layout: 'chain' } as Record<string, unknown>],
    });
    const sec = card.sections[0] as unknown as Record<string, unknown>;
    expect(sec.body).toBe('B');
    expect(sec.children).toBeUndefined();
    expect(sec.layout).toBeUndefined();
  });

  it('conclusion 缺失兜底 topic；都缺 = 空卡（调用方不入库）', () => {
    expect(normalizeCard({ topic: '主题', blocks: [] }).conclusion).toBe('主题');
    const empty = normalizeCard({ blocks: [{ type: 'text', content: 'x' }] });
    expect(isEmptyCard(empty)).toBe(true);
  });

  it('纯结论卡合法：blocks 缺失/全丢 → sections 空数组、非空卡', () => {
    const card = normalizeCard({ topic: 'T', conclusion: '只有结论' });
    expect(card.sections).toEqual([]);
    expect(isEmptyCard(card)).toBe(false);
  });

  it('护栏截断：conclusion 超长截断、blocks 超量截到 8', () => {
    const card = normalizeCard({
      topic: 'T',
      conclusion: 'x'.repeat(300),
      blocks: Array.from({ length: 12 }, (_, i) => ({ type: 'text', content: `块${i}` })),
    });
    expect(card.conclusion).toHaveLength(120);
    expect(card.sections).toHaveLength(8);
  });
});

describe('normalizeCards：多卡包络', () => {
  it('过滤空卡、超量截到 8、cards 非数组兜底 []', () => {
    const cards = normalizeCards({
      cards: [
        { topic: 'A', conclusion: '结论A' },
        { blocks: [] },  // 空卡 → 滤掉
        ...Array.from({ length: 10 }, (_, i) => ({ topic: `T${i}`, conclusion: `结论${i}` })),
      ],
    });
    expect(cards.length).toBe(7); // 护栏先截 8（含 1 张空卡），再滤空 → 7
    expect(cards[0].conclusion).toBe('结论A');
    expect(normalizeCards({ cards: 'bogus' })).toEqual([]);
    expect(normalizeCards({})).toEqual([]);
  });
});

// ── B. extractCard 全链路（mock 模型响应）───────────────────────────────────

describe('extractCard（mock llmClient 底层）', () => {
  it('模型 JSON → ExtractedCard：结论/摘要/积木落到位', async () => {
    mockResponse({
      topic: '慢性压力',
      conclusion: '慢性压力的害处在于持续，而非强度。',
      summary: '压力系统为短跑设计，长跑会烧穿它。',
      blocks: [{ type: 'list', title: '例子', items: ['债务', '慢性疾病'] }],
    });
    const card = await extractCard('正文', CTX, '什么是慢性压力？');
    expect(card.conclusion).toBe('慢性压力的害处在于持续，而非强度。');
    expect(card.summary).toBe('压力系统为短跑设计，长跑会烧穿它。');
    expect(card.sections).toEqual([expect.objectContaining({ type: 'list', items: ['债务', '慢性疾病'] })]);
  });

  it('finish_reason=length → 抛「被截断」错误', async () => {
    mockResponse({ topic: 'T', conclusion: 'C' }, 'length');
    await expect(extractCard('正文', CTX)).rejects.toThrow(/截断/);
  });
});

// ── kind 兜底（安全默认）────────────────────────────────────────────────────
// 内容型误判成框架 = 画布被空壳污染（灾难）；框架型误判成内容 = 压成一张卡（现状，无损）。
// 所以宁可漏判：只有严格等于字符串 'framework' 才判框架，其余一律 card。

describe('normalizeCard：kind 安全默认', () => {
  it("kind: 'framework' → 'framework'", () => {
    expect(normalizeCard({ topic: 'T', conclusion: 'C', kind: 'framework' }).kind).toBe('framework');
  });
  it("kind: 'card' → 'card'", () => {
    expect(normalizeCard({ topic: 'T', conclusion: 'C', kind: 'card' }).kind).toBe('card');
  });
  it('kind 缺失 → card', () => {
    expect(normalizeCard({ topic: 'T', conclusion: 'C' }).kind).toBe('card');
  });
  it("kind: 'Framework'（大小写不符）→ card", () => {
    expect(normalizeCard({ topic: 'T', conclusion: 'C', kind: 'Framework' }).kind).toBe('card');
  });
  it("kind: 'outline'（非法值）→ card", () => {
    expect(normalizeCard({ topic: 'T', conclusion: 'C', kind: 'outline' }).kind).toBe('card');
  });
  it('kind: 123（非字符串）→ card', () => {
    expect(normalizeCard({ topic: 'T', conclusion: 'C', kind: 123 }).kind).toBe('card');
  });
  it('kind: null → card', () => {
    expect(normalizeCard({ topic: 'T', conclusion: 'C', kind: null }).kind).toBe('card');
  });
});

// ── normalizeDimensions ─────────────────────────────────────────────────────

describe('normalizeDimensions', () => {
  it('正常 3 个维度 → 原样、顺序不变', () => {
    const dims = normalizeDimensions({
      dimensions: [
        { title: '产品', items: ['SSD', 'HDD'] },
        { title: '竞争格局', items: ['集中度高'] },
        { title: '政策', items: [] },
      ],
    });
    expect(dims).toEqual([
      { title: '产品', items: ['SSD', 'HDD'] },
      { title: '竞争格局', items: ['集中度高'] },
      { title: '政策', items: [] },
    ]);
  });

  it('dimensions 缺失 / 不是数组 → []', () => {
    expect(normalizeDimensions({})).toEqual([]);
    expect(normalizeDimensions({ dimensions: 'bogus' } as unknown as { dimensions?: unknown })).toEqual([]);
  });

  it('某维度 title 为空 → 该维度被丢弃，其余保留', () => {
    const dims = normalizeDimensions({
      dimensions: [
        { title: '产品', items: [] },
        { title: '', items: ['x'] },
        { title: '  ', items: ['y'] },
        { title: '供需', items: [] },
      ],
    });
    expect(dims.map(d => d.title)).toEqual(['产品', '供需']);
  });

  it('items 里有空串 / 非字符串 → 被过滤，其余保留', () => {
    const dims = normalizeDimensions({
      dimensions: [{ title: '维度', items: ['正常', '', '  ', 123, null, '也正常'] }],
    });
    expect(dims[0].items).toEqual(['正常', '也正常']);
  });

  it('items 超长 → 截断到 40 字', () => {
    const dims = normalizeDimensions({ dimensions: [{ title: '维度', items: ['x'.repeat(80)] }] });
    expect(dims[0].items[0]).toHaveLength(40);
  });

  it('超过 16 个维度 → 截到 16', () => {
    const dims = normalizeDimensions({
      dimensions: Array.from({ length: 20 }, (_, i) => ({ title: `维度${i}`, items: [] })),
    });
    expect(dims).toHaveLength(16);
  });

  it('isEmptyDimensions：0 个/1 个 true，2 个 false', () => {
    expect(isEmptyDimensions([])).toBe(true);
    expect(isEmptyDimensions([{ title: 'A', items: [] }])).toBe(true);
    expect(isEmptyDimensions([{ title: 'A', items: [] }, { title: 'B', items: [] }])).toBe(false);
  });
});

// ── prompt 前缀共享（两段式最容易被破坏的不变量）──────────────────────────────

describe('两段式 prompt：三段共享前缀', () => {
  const lead = { title: '存储行业', conclusion: '存储行业正在经历供需重塑。', summary: '' };

  it('buildLeadUserPrompt / buildBlocksUserPrompt / buildDimsUserPrompt 均以 buildSharedBody 开头', () => {
    const shared = buildSharedBody('AI回复正文', CTX, '什么是存储行业？');
    expect(buildLeadUserPrompt('AI回复正文', CTX, '什么是存储行业？').startsWith(shared)).toBe(true);
    expect(buildBlocksUserPrompt('AI回复正文', CTX, '什么是存储行业？', lead).startsWith(shared)).toBe(true);
    expect(buildDimsUserPrompt('AI回复正文', CTX, '什么是存储行业？', lead).startsWith(shared)).toBe(true);
  });

  it('buildSharedBody 不含任何段特有词', () => {
    const shared = buildSharedBody('AI回复正文', CTX, '什么是存储行业？');
    expect(shared).not.toContain('积木');
    expect(shared).not.toContain('维度');
    expect(shared).not.toContain('kind');
  });
});

// ── 旧 prompt 不回归：抽出 BLOCK_CONTRACT 没有改坏旧契约 ─────────────────────

describe('旧三段 prompt 不回归', () => {
  it('SYSTEM_PROMPT / CARDS_SYSTEM_PROMPT / MERGE_SYSTEM_PROMPT 仍含 Block 契约关键片段', () => {
    for (const p of [SYSTEM_PROMPT, CARDS_SYSTEM_PROMPT, MERGE_SYSTEM_PROMPT]) {
      expect(p).toContain('Block 共 5 种类型');
      expect(p).toContain('积木选型指引');
    }
  });
});
