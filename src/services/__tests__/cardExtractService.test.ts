/**
 * cardExtractService.test.ts — BEV-285 / 阶段1 结论卡提炼（单卡）
 *
 * 纯确定性：mock appFetch / getApiKey，喂模型返回的卡 JSON，验证 normalizeCard 的映射与兜底：
 *  1. 卡 JSON → {archetype, headline, nodes(label/slot/orderIndex), detail.sections}
 *  2. drill 各 view → 5 积木 sections 的转换
 *  3. 兜底：非法 archetype 回落 points；空 items → nodes []；headline 缺失用 topic；finish_reason=length 抛错
 * 不调真实 API。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const appFetch = vi.fn();
vi.mock('../httpClient', () => ({ appFetch: (...a: unknown[]) => appFetch(...a) }));
vi.mock('../translationService', () => ({ getApiKey: () => Promise.resolve('sk-test') }));

import { extractCard, extractCards } from '../cardExtractService';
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

describe('extractCard / normalizeCard', () => {
  it('对比卡：archetype/headline/slot/orderIndex + drill→sections', async () => {
    mockResponse({
      topic: '两个时代的 KPI',
      headline: 'KPI 被彻底重写',
      archetype: 'contrast',
      items: [
        { text: 'CPU 时代：performance', slot: 'left', drill: { view: 'points', items: ['看峰值算力'] } },
        { text: 'AI 时代：token 吞吐', slot: 'right', drill: { view: 'quotes', items: [{ q: 'token 产出是终极 KPI' }, { g: '范式转移' }] } },
      ],
    });

    const card = await extractCard('原始回复', CTX);

    expect(card.archetype).toBe('contrast');
    expect(card.headline).toBe('KPI 被彻底重写');
    expect(card.title).toBe('两个时代的 KPI');
    expect(card.nodes).toHaveLength(2);

    expect(card.nodes[0].label).toBe('CPU 时代：performance');
    expect(card.nodes[0].slot).toBe('left');
    expect(card.nodes[0].orderIndex).toBe(0);
    // points drill → 一个 list 积木
    expect(card.nodes[0].detail.sections).toEqual([{ type: 'list', title: '', items: ['看峰值算力'] }]);

    expect(card.nodes[1].slot).toBe('right');
    expect(card.nodes[1].orderIndex).toBe(1);
    // quotes drill → quote(逐字) + text(解读)
    const s = card.nodes[1].detail.sections;
    expect(s).toContainEqual({ type: 'quote', title: '', body: 'token 产出是终极 KPI' });
    expect(s).toContainEqual({ type: 'text', title: '', body: '范式转移' });
  });

  it('list drill → 「名 — 说明」list 积木', async () => {
    mockResponse({
      topic: '代谢激素', headline: '一组被打乱的激素', archetype: 'hublist',
      items: [{ text: '代谢激素群', slot: 'item', drill: { view: 'list', items: [['胰岛素', '控糖'], ['瘦素', '饱腹']] } }],
    });
    const card = await extractCard('原始回复', CTX);
    expect(card.nodes[0].detail.sections).toEqual([
      { type: 'list', title: '', items: ['胰岛素 — 控糖', '瘦素 — 饱腹'] },
    ]);
  });

  it('非法 archetype 回落 points', async () => {
    mockResponse({ topic: 't', headline: 'h', archetype: '乱填的版式', items: [{ text: '要点', slot: 'point' }] });
    const card = await extractCard('原始回复', CTX);
    expect(card.archetype).toBe('points');
  });

  it('slot 缺失按 archetype 取默认；chain → step', async () => {
    mockResponse({ topic: 't', headline: 'h', archetype: 'chain', items: [{ text: '第一步' }, { text: '第二步' }] });
    const card = await extractCard('原始回复', CTX);
    expect(card.nodes.map(n => n.slot)).toEqual(['step', 'step']);
    expect(card.nodes.map(n => n.orderIndex)).toEqual([0, 1]);
  });

  it('空 items → nodes 为空（上层视为无可提炼内容）', async () => {
    mockResponse({ topic: 't', headline: 'h', archetype: 'points', items: [] });
    const card = await extractCard('原始回复', CTX);
    expect(card.nodes).toHaveLength(0);
  });

  it('headline 缺失 → 用 topic 兜底', async () => {
    mockResponse({ topic: '主题兜底', archetype: 'points', items: [{ text: '要点', slot: 'point' }] });
    const card = await extractCard('原始回复', CTX);
    expect(card.headline).toBe('主题兜底');
  });

  it('text 空白的 item 被丢弃', async () => {
    mockResponse({ topic: 't', headline: 'h', archetype: 'points', items: [{ text: '  ', slot: 'point' }, { text: '有效', slot: 'point' }] });
    const card = await extractCard('原始回复', CTX);
    expect(card.nodes).toHaveLength(1);
    expect(card.nodes[0].label).toBe('有效');
  });

  it('finish_reason=length → 抛错（不静默吞残缺 JSON）', async () => {
    mockResponse({ topic: 't', headline: 'h', archetype: 'points', items: [{ text: '要点' }] }, 'length');
    await expect(extractCard('原始回复', CTX)).rejects.toThrow(/截断|length/);
  });

  it('prompt 喂入了版式菜单与返回格式（buildUserPrompt 接好）；退役版式不在菜单（BEV-294 / PR2）', async () => {
    mockResponse({ topic: 't', headline: 'h', archetype: 'points', items: [{ text: '要点' }] });
    await extractCard('原始回复', CTX, '用户的问题');
    const body = JSON.parse((appFetch.mock.calls[0][1] as { body: string }).body);
    const userMsg = body.messages.find((m: { role: string }) => m.role === 'user').content as string;
    expect(userMsg).toContain('metric');
    expect(userMsg).toContain('"archetype"');
    expect(userMsg).toContain('用户的问题');
    // PR2：problem_solution / hierarchy 退役，不再出现在菜单里；drill 生成段已删（PR1）
    expect(userMsg).not.toContain('problem_solution');
    expect(userMsg).not.toContain('hierarchy');
    expect(userMsg).not.toContain('drill');
  });

  it('退役版式（problem_solution）回落 points（BEV-294 / PR2 生成白名单）', async () => {
    mockResponse({ topic: 't', headline: 'h', archetype: 'problem_solution', items: [{ text: '要点', slot: 'problem' }] });
    const card = await extractCard('原始回复', CTX);
    expect(card.archetype).toBe('points');
  });

  it('递归子卡（BEV-294 / PR3）：children/layout/value 透传；链路不套链路降级；叶子内剥结构', async () => {
    mockResponse({
      topic: 't', headline: 'h', archetype: 'chain',
      items: [
        { text: '产能释放 → 过剩', slot: 'step',
          sub: { topic: '细化', archetype: 'chain', items: [   // 卡 chain + 子卡 chain → 违规，子卡降级 points
            { text: '库存堆积' },
            { text: '历代带宽', layout: 'metric', children: [
              { text: 'A100', value: '2 TB/s' },
              { text: 'H100', value: '3.35 TB/s' },
            ] },
            { text: '违规条目', layout: 'timeline', children: [{ text: '孙级' }] }, // 未知版式 → 剥 layout，children 保留为普通列表
          ] } },
      ],
    });
    const card = await extractCard('原始回复', CTX);
    const sub = card.nodes[0].detail.subCard!;
    expect(sub.archetype).toBe('points');                    // 链路不套链路 → 降级
    expect(sub.items).toHaveLength(3);
    expect(sub.items[1].layout).toBe('metric');
    expect(sub.items[1].children![0].value).toBe('2 TB/s');
    expect(sub.items[1].children![0].layout).toBeUndefined(); // 叶子内部条目无 layout
    expect(sub.items[2].layout).toBeUndefined();              // 未知版式被剥
    expect(sub.items[2].children).toHaveLength(1);
  });
});

describe('extractCards / 多轮总结', () => {
  it('按 cards 数组产出多张卡，过滤无要点的空卡', async () => {
    mockResponse({
      cards: [
        { topic: '话题A', headline: '结论A', archetype: 'points', items: [{ text: 'a1', slot: 'point' }] },
        { topic: '话题B', headline: '结论B', archetype: 'contrast', items: [{ text: '左', slot: 'left' }, { text: '右', slot: 'right' }] },
        { topic: '空卡', headline: 'x', archetype: 'points', items: [] },
      ],
    });
    const cards = await extractCards('用户：问\n\nAI：答', CTX);
    expect(cards).toHaveLength(2);
    expect(cards[0].headline).toBe('结论A');
    expect(cards[1].archetype).toBe('contrast');
    expect(cards[1].nodes.map(n => n.slot)).toEqual(['left', 'right']);
  });

  it('cards 缺失 / 非数组 → 空数组', async () => {
    mockResponse({ foo: 1 });
    expect(await extractCards('t', CTX)).toHaveLength(0);
  });

  it('多卡 prompt 含话题切分与 cards 返回格式', async () => {
    mockResponse({ cards: [] });
    await extractCards('用户：问\n\nAI：答', CTX);
    const body = JSON.parse((appFetch.mock.calls[0][1] as { body: string }).body);
    const userMsg = body.messages.find((m: { role: string }) => m.role === 'user').content as string;
    expect(userMsg).toContain('话题');
    expect(userMsg).toContain('"cards"');
    expect(userMsg).toContain('多轮讨论');
  });
});
