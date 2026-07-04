/**
 * cardExtractService.test.ts — BEV-294 结论卡提炼（Node 树契约）
 *
 * 纯确定性：mock appFetch / apiKeyStore（llmClient 底层），喂模型返回的 Node 树 JSON，验证 normalizeCard 的映射与兜底：
 *  1. {topic, headline, layout?, loop?, children[]} → {archetype, headline, loop, nodes(label/slot/orderIndex)}
 *  2. 板块的 layout/children → detail.subCard（孙级 → subCard.items[].children）
 *  3. 嵌套矩阵：整卡禁叶子、链路不套链路、叶子内剥结构、未知版式降级、深度剪枝
 *  4. 兜底：headline 缺失用 topic；空 children → nodes []；finish_reason=length 抛错
 * 不调真实 API。
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const appFetch = vi.fn();
vi.mock('../httpClient', () => ({ appFetch: (...a: unknown[]) => appFetch(...a) }));
vi.mock('../apiKeyStore', () => ({ getKeychainKey: () => Promise.resolve('sk-test') }));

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

function requestBody() {
  return JSON.parse((appFetch.mock.calls[0][1] as { body: string }).body);
}

beforeEach(() => appFetch.mockReset());

describe('extractCard / normalizeCard（Node 树契约）', () => {
  it('默认板块卡：children → nodes(point)，板块子级 → subCard', async () => {
    mockResponse({
      topic: 'HBM 的护城河',
      headline: 'HBM 是算力时代的新石油',
      children: [
        { text: '需求被物理锁定', children: [{ text: '带宽墙' }, { text: '模型规模指数增长' }] },
        { text: '供给高度集中' },
      ],
    });
    const card = await extractCard('原始回复', CTX);

    expect(card.archetype).toBe('points');
    expect(card.headline).toBe('HBM 是算力时代的新石油');
    expect(card.title).toBe('HBM 的护城河');
    expect(card.loop).toBeUndefined();
    expect(card.nodes).toHaveLength(2);
    expect(card.nodes.map(n => n.slot)).toEqual(['point', 'point']);
    expect(card.nodes.map(n => n.orderIndex)).toEqual([0, 1]);

    const sub = card.nodes[0].detail.subCard!;
    expect(sub.archetype).toBe('points');
    expect(sub.title).toBe('');           // Node 树契约：子卡无 topic
    expect(sub.items.map(i => i.label)).toEqual(['带宽墙', '模型规模指数增长']);
    expect(card.nodes[1].detail.subCard).toBeUndefined();
  });

  it('整卡 chain：slot=step，loop 透传', async () => {
    mockResponse({
      topic: 't', headline: 'h', layout: 'chain', loop: '需求增长 → 反哺产能',
      children: [{ text: '第一步' }, { text: '第二步' }],
    });
    const card = await extractCard('原始回复', CTX);
    expect(card.archetype).toBe('chain');
    expect(card.loop).toBe('需求增长 → 反哺产能');
    expect(card.nodes.map(n => n.slot)).toEqual(['step', 'step']);
  });

  it('整卡 loop 只在 chain 生效：默认板块卡忽略 loop', async () => {
    mockResponse({ topic: 't', headline: 'h', loop: '不该出现', children: [{ text: 'a' }] });
    const card = await extractCard('原始回复', CTX);
    expect(card.loop).toBeUndefined();
  });

  it('整卡叶子版式（contrast）→ 降级为默认板块（叶子不能成卡）', async () => {
    mockResponse({ topic: 't', headline: 'h', layout: 'contrast', children: [{ text: '左' }, { text: '右' }] });
    const card = await extractCard('原始回复', CTX);
    expect(card.archetype).toBe('points');
    expect(card.nodes).toHaveLength(2);
  });

  it('板块挂叶子子级：contrast role / metric value 透传，叶子内剥 layout/children', async () => {
    mockResponse({
      topic: 't', headline: 'h',
      children: [
        { text: '两代对比', layout: 'contrast', children: [
          { text: 'CPU 时代', role: 'lhead' },
          { text: '看峰值算力', role: 'left', layout: 'chain', children: [{ text: '违规孙级' }] }, // 叶子内违规 → 剥
          { text: 'AI 时代', role: 'rhead' },
          { text: '看 token 吞吐', role: 'right' },
        ] },
        { text: '历代带宽', layout: 'metric', children: [
          { text: 'A100', value: '2 TB/s' },
          { text: 'H100', value: '3.35 TB/s' },
        ] },
      ],
    });
    const card = await extractCard('原始回复', CTX);
    const contrast = card.nodes[0].detail.subCard!;
    expect(contrast.archetype).toBe('contrast');
    expect(contrast.items.map(i => i.role)).toEqual(['lhead', 'left', 'rhead', 'right']);
    expect(contrast.items[1].layout).toBeUndefined();
    expect(contrast.items[1].children).toBeUndefined();
    const metric = card.nodes[1].detail.subCard!;
    expect(metric.archetype).toBe('metric');
    expect(metric.items[0].value).toBe('2 TB/s');
  });

  it('嵌套矩阵：整卡 chain 的步骤再挂 chain → 子卡降级 points；子卡 chain 的 loop 透传', async () => {
    mockResponse({
      topic: 't', headline: 'h', layout: 'chain',
      children: [
        { text: '步骤一', layout: 'chain', children: [{ text: '违规子链' }] }, // chain 套 chain → 降级
        { text: '步骤二' },
      ],
    });
    const card = await extractCard('原始回复', CTX);
    const sub = card.nodes[0].detail.subCard!;
    expect(sub.archetype).toBe('points');
    expect(sub.loop).toBeUndefined(); // 降级后不是 chain，loop 不生效
  });

  it('板块 chain 子卡带 loop；孙级未知版式剥 layout、children 保留为普通列表', async () => {
    mockResponse({
      topic: 't', headline: 'h',
      children: [
        { text: '发展链', layout: 'chain', loop: '回到起点', children: [
          { text: '阶段一' },
          { text: '阶段二', layout: 'timeline', children: [{ text: '孙级' }] }, // 未知版式 → 剥
        ] },
      ],
    });
    const card = await extractCard('原始回复', CTX);
    const sub = card.nodes[0].detail.subCard!;
    expect(sub.archetype).toBe('chain');
    expect(sub.loop).toBe('回到起点');
    expect(sub.items[1].layout).toBeUndefined();
    expect(sub.items[1].children).toHaveLength(1);
  });

  it('深度剪枝：第 4 层（孙级的 children）被剪掉', async () => {
    mockResponse({
      topic: 't', headline: 'h',
      children: [
        { text: '板块', children: [
          { text: '子级', children: [
            { text: '孙级', children: [{ text: '曾孙级（超深）' }] },
          ] },
        ] },
      ],
    });
    const card = await extractCard('原始回复', CTX);
    const sub = card.nodes[0].detail.subCard!;
    expect(sub.items[0].children![0].label).toBe('孙级');
    expect(sub.items[0].children![0].children).toBeUndefined();
  });

  it('空 children → nodes 为空（上层视为无可提炼内容）', async () => {
    mockResponse({ topic: 't', headline: 'h', children: [] });
    const card = await extractCard('原始回复', CTX);
    expect(card.nodes).toHaveLength(0);
  });

  it('headline 缺失 → 用 topic 兜底', async () => {
    mockResponse({ topic: '主题兜底', children: [{ text: '要点' }] });
    const card = await extractCard('原始回复', CTX);
    expect(card.headline).toBe('主题兜底');
  });

  it('text 空白的板块被丢弃', async () => {
    mockResponse({ topic: 't', headline: 'h', children: [{ text: '  ' }, { text: '有效' }] });
    const card = await extractCard('原始回复', CTX);
    expect(card.nodes).toHaveLength(1);
    expect(card.nodes[0].label).toBe('有效');
  });

  it('finish_reason=length → 抛错（不静默吞残缺 JSON）', async () => {
    mockResponse({ topic: 't', headline: 'h', children: [{ text: '要点' }] }, 'length');
    await expect(extractCard('原始回复', CTX)).rejects.toThrow(/截断|length/);
  });

  it('契约放 system prompt；user 只有上下文 + 原文；参数对齐原型（0.3 + json_object）', async () => {
    mockResponse({ topic: 't', headline: 'h', children: [{ text: '要点' }] });
    await extractCard('原始回复', CTX, '用户的问题');
    const body = requestBody();
    const sysMsg = body.messages.find((m: { role: string }) => m.role === 'system').content as string;
    const userMsg = body.messages.find((m: { role: string }) => m.role === 'user').content as string;
    // Node 树契约在 system：children 递归 + 嵌套矩阵 + 整卡禁叶子
    expect(sysMsg).toContain('"children"');
    expect(sysMsg).toContain('链路不套链路'.replace('链路不套链路', 'chain 套 chain')); // 硬性规则
    expect(sysMsg).toContain('叶子不能成卡');
    // 旧契约痕迹不再出现
    expect(sysMsg).not.toContain('"slot"');
    expect(sysMsg).not.toContain('drill');
    expect(sysMsg).not.toContain('problem_solution');
    expect(sysMsg).not.toContain('hierarchy');
    // user 只有上下文 + 问题 + 原文
    expect(userMsg).toContain('书名：忙碌的大脑');
    expect(userMsg).toContain('用户的问题');
    expect(userMsg).toContain('原始回复');
    expect(userMsg).not.toContain('"children"');
    // 调用参数
    expect(body.temperature).toBe(0.3);
    expect(body.response_format).toEqual({ type: 'json_object' });
  });
});

describe('extractCards / 多轮总结', () => {
  it('按 cards 数组产出多张卡，过滤无板块的空卡', async () => {
    mockResponse({
      cards: [
        { topic: '话题A', headline: '结论A', children: [{ text: 'a1' }] },
        { topic: '话题B', headline: '结论B', layout: 'chain', loop: '循环', children: [{ text: '步骤1' }, { text: '步骤2' }] },
        { topic: '空卡', headline: 'x', children: [] },
      ],
    });
    const cards = await extractCards('用户：问\n\nAI：答', CTX);
    expect(cards).toHaveLength(2);
    expect(cards[0].headline).toBe('结论A');
    expect(cards[1].archetype).toBe('chain');
    expect(cards[1].loop).toBe('循环');
    expect(cards[1].nodes.map(n => n.slot)).toEqual(['step', 'step']);
  });

  it('cards 缺失 / 非数组 → 空数组', async () => {
    mockResponse({ foo: 1 });
    expect(await extractCards('t', CTX)).toHaveLength(0);
  });

  it('多卡契约在 system（话题切分 + cards 格式）；user 只有讨论原文；开思考不传 temperature', async () => {
    mockResponse({ cards: [] });
    await extractCards('用户：问\n\nAI：答', CTX);
    const body = requestBody();
    const sysMsg = body.messages.find((m: { role: string }) => m.role === 'system').content as string;
    const userMsg = body.messages.find((m: { role: string }) => m.role === 'user').content as string;
    expect(sysMsg).toContain('话题');
    expect(sysMsg).toContain('"cards"');
    expect(userMsg).toContain('多轮讨论');
    expect(body.thinking).toEqual({ type: 'enabled' });
    expect(body.temperature).toBeUndefined();
    expect(body.response_format).toBeUndefined();
  });
});
