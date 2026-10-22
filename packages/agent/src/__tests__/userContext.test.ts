import { describe, expect, it } from 'vitest';

import { formatUserContext } from '../extensions/userContext.js';

describe('formatUserContext：每轮附的一行「用户在哪」', () => {
  it('app 没开、没有现场时不附', () => {
    expect(formatUserContext(null, 'zh')).toBeNull();
    expect(formatUserContext({ app_running: false }, 'zh')).toBeNull();
    expect(formatUserContext({ app_running: true }, 'zh')).toBeNull();
  });

  it('写明仅供参考，带上页面、主题和截短的选中文字', () => {
    const line = formatUserContext({
      app_running: true,
      view: 'topic',
      topic: 'AI 生物医药',
      page: { title: '研究笔记', kind: '文档', path: 'x.md' },
      selection: '甲'.repeat(300),
    }, 'zh')!;
    expect(line).toMatch(/^\[用户此刻在 app 里的位置，仅供参考/);
    expect(line).toContain('主题页');
    expect(line).toContain('主题「AI 生物医药」');
    expect(line).toContain('页面「研究笔记」（文档）');
    expect(line).toContain(`「${'甲'.repeat(200)}…」`);
  });

  it('英文', () => {
    expect(formatUserContext({ app_running: true, view: 'reader', book: { title: 'SICP', short_id: 'ab' } }, 'en'))
      .toBe('[Where the user is in the app right now, for reference only; their question may be unrelated] Reader, reading "SICP"');
  });

  it('订阅文章那一屏有标题时只报一次，不先报屏名', () => {
    expect(formatUserContext({ app_running: true, view: 'feed_item', feed_item: { title: '今天的一条', short_id: '12345678' } }, 'zh'))
      .toBe('[用户此刻在 app 里的位置，仅供参考，用户问的不一定和它有关] 订阅文章「今天的一条」');
    expect(formatUserContext({ app_running: true, view: 'feed_item' }, 'zh'))
      .toBe('[用户此刻在 app 里的位置，仅供参考，用户问的不一定和它有关] 订阅文章');
  });
});
