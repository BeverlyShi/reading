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

import { extractCard, normalizeCard, normalizeCards, isEmptyCard } from '../cardExtractService';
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
