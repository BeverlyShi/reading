/**
 * searchWeb.test.ts — 联网检索适配（BEV-363）+ topic 透传（BEV-368 方案 B）
 *
 * 只测薄适配层本身：webSearch 走注入依赖桩，不碰真实供应商。
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../aiChatTrace', () => ({ traceWebSearch: vi.fn() }));

import { searchWeb } from '../research/tools/searchWeb';
import type { SearchAction } from '../protocol';

function action(overrides: Partial<SearchAction> = {}): SearchAction {
  return { actionId: 'a1', questionId: 'loop', source: 'web', query: 'q', ...overrides };
}

function makeWebSearchMock() {
  return vi.fn(async (_query: string, _opts?: { freshness?: SearchAction['freshness']; topic?: SearchAction['topic'] }) => (
    { results: [], isWeakHit: true, unavailable: false }
  ));
}

describe('searchWeb · topic 透传（BEV-368 方案 B）', () => {
  it('action.topic 存在 → 原样透传进 deps.webSearch 的 opts', async () => {
    const webSearchMock = makeWebSearchMock();
    await searchWeb(action({ topic: 'finance' }), { webSearch: webSearchMock });

    expect(webSearchMock).toHaveBeenCalledTimes(1);
    expect(webSearchMock.mock.calls[0][1]).toEqual({ topic: 'finance' });
  });

  it('action.freshness 与 action.topic 同时存在 → 两者一并透传', async () => {
    const webSearchMock = makeWebSearchMock();
    await searchWeb(action({ freshness: 'week', topic: 'finance' }), { webSearch: webSearchMock });

    expect(webSearchMock.mock.calls[0][1]).toEqual({ freshness: 'week', topic: 'finance' });
  });

  it('两者都缺省 → opts 为 undefined', async () => {
    const webSearchMock = makeWebSearchMock();
    await searchWeb(action(), { webSearch: webSearchMock });

    expect(webSearchMock.mock.calls[0][1]).toBeUndefined();
  });
});
