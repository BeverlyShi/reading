/**
 * get_app_context 的 app 侧组装（src/services/appContextService.ts）。
 *
 * buildAppContext 是纯函数：导航栈顶那一屏 + 标签快照 + 几张查表 → AppContext。覆盖屏 → view 的映射、
 * 主题页 / 文档页的分法、聚焦标签决定 page / book、查不到的字段省略；另验发布机制（publishAppView /
 * publishPageTabs）与 captureAppContext 能把它们接起来。
 */

import { afterEach, describe, it, expect, vi } from 'vitest';

const { PAGES, BOOKS, ITEMS } = vi.hoisted(() => ({
  PAGES: {
    'questions/AI 编程.md': { title: 'AI 编程', type: 'question' },
    'outputs/一篇总结.md': { title: '一篇总结', type: 'output' },
    'concepts/上下文工程.md': { title: '上下文工程', type: 'concept' },
  } as Record<string, { title: string; type: string }>,
  BOOKS: { 'abcdef123456': { title: 'The Busy Brain Cure' } } as Record<string, { title: string }>,
  ITEMS: { '12345678-aaaa': { title: '今天的一条' } } as Record<string, { title: string }>,
}));

// 三个 store 真加载会连带拉起解析器（pdfjs 在 jsdom 里起不来）：只给 captureAppContext 读的那几样
vi.mock('../src/stores/wikiIndexStore', () => ({
  useWikiIndexStore: { getState: () => ({ index: { byRel: new Map(Object.entries(PAGES)) } }) },
}));
vi.mock('../src/stores/bookStore', () => ({
  useBookStore: { getState: () => ({ books: Object.entries(BOOKS).map(([id, book]) => ({ id, ...book })) }) },
}));
vi.mock('../src/stores/inboxStore', () => ({
  useInboxStore: { getState: () => ({ items: Object.entries(ITEMS).map(([id, item]) => ({ id, ...item })) }) },
}));

import {
  buildAppContext, captureAppContext, publishAppView, publishDigestDate, publishPageTabs, resetPublishedAppState,
  type AppContextInput, type PublishedView,
} from '../src/services/appContextService';
import { createTabsState, tabsReducer } from '../src/components/wiki/pageTabs';

function input(view: PublishedView | null, patch: Partial<AppContextInput> = {}): AppContextInput {
  return {
    view,
    tabs: null,
    uiLanguage: 'zh',
    capturedAt: '2026-10-15T08:00:00.000Z',
    selection: null,
    page: rel => PAGES[rel],
    book: id => BOOKS[id],
    feedItem: id => ITEMS[id],
    ...patch,
  };
}

describe('buildAppContext · 屏 → view', () => {
  it.each([
    [{ page: 'tab', tab: 'home' }, 'home'],
    [{ page: 'tab', tab: 'questions' }, 'other'],
    [{ page: 'tab', tab: 'feeds' }, 'feeds'],
    [{ page: 'materials' }, 'materials'],
    [{ page: 'feedManager' }, 'feed_manager'],
  ] as Array<[PublishedView, string]>)('%o → %s', (view, expected) => {
    expect(buildAppContext(input(view))).toEqual({
      app_running: true,
      captured_at: '2026-10-15T08:00:00.000Z',
      ui_language: 'zh',
      view: expected,
    });
  });

  it('还没发布过（App 没挂载）：只有 app_running / 采集时间 / 界面语言', () => {
    expect(buildAppContext(input(null, { uiLanguage: 'en' }))).toEqual({
      app_running: true, captured_at: '2026-10-15T08:00:00.000Z', ui_language: 'en',
    });
  });

  it('阅读壳：book 带短 ID；从主题进来的带主题名', () => {
    const result = buildAppContext(input({ page: 'reader', bookId: 'abcdef123456', from: { topic: 'questions/AI 编程.md' } }));
    expect(result.view).toBe('reader');
    expect(result.book).toEqual({ title: 'The Busy Brain Cure', short_id: 'b_abcdef' });
    expect(result.topic).toBe('AI 编程');
  });

  it('阅读壳：书库里查不到这本书就省略 book；从资料列表进来没有主题', () => {
    const result = buildAppContext(input({ page: 'reader', bookId: 'gone', from: 'materials' }));
    expect(result.view).toBe('reader');
    expect(result).not.toHaveProperty('book');
    expect(result).not.toHaveProperty('topic');
  });

  it('订阅条目：feed_item 带 8 位短 ID；查不到就省略', () => {
    expect(buildAppContext(input({ page: 'feedItem', itemId: '12345678-aaaa' })).feed_item)
      .toEqual({ title: '今天的一条', short_id: '12345678' });
    const missing = buildAppContext(input({ page: 'feedItem', itemId: 'zzz' }));
    expect(missing.view).toBe('feed_item');
    expect(missing).not.toHaveProperty('feed_item');
  });
});

describe('buildAppContext · wiki 页', () => {
  it('宿主页是主题 → view=topic、topic=主题名；没开标签时没有 page', () => {
    const result = buildAppContext(input({ page: 'wiki', rel: 'questions/AI 编程.md' }));
    expect(result.view).toBe('topic');
    expect(result.topic).toBe('AI 编程');
    expect(result).not.toHaveProperty('page');
    expect(result).not.toHaveProperty('open_tabs');
  });

  it('宿主页不是主题 → view=document，page 带类型与路径；旧输出文档那一屏同样', () => {
    for (const page of ['wiki', 'outputDoc'] as const) {
      const result = buildAppContext(input({ page, rel: 'outputs/一篇总结.md' }));
      expect(result.view).toBe('document');
      expect(result.page).toEqual({ title: '一篇总结', kind: '总结', path: 'outputs/一篇总结.md' });
      expect(result).not.toHaveProperty('topic');
    }
  });

  it('索引里查不到这一页（还没加载 / 刚删）→ view=other，不猜它是主题还是文档', () => {
    const result = buildAppContext(input({ page: 'wiki', rel: 'questions/不存在.md' }));
    expect(result.view).toBe('other');
    expect(result).not.toHaveProperty('page');
    expect(result).not.toHaveProperty('topic');
  });

  it('主题工作区聚焦在原文标签 → book；open_tabs 不列隐藏的主标签，查不到的标签跳过', () => {
    const tabs = {
      mainRel: 'questions/AI 编程.md',
      tabs: [
        { rel: 'questions/AI 编程.md', main: true },
        { rel: 'book:abcdef123456', main: false },
        { rel: 'concepts/上下文工程.md', main: false },
        { rel: 'concepts/已删.md', main: false },
      ],
      focusedRel: 'book:abcdef123456',
    };
    const result = buildAppContext(input({ page: 'wiki', rel: 'questions/AI 编程.md' }, { tabs }));
    expect(result.view).toBe('topic');
    expect(result.topic).toBe('AI 编程');
    expect(result.book).toEqual({ title: 'The Busy Brain Cure', short_id: 'b_abcdef' });
    expect(result).not.toHaveProperty('page');
    expect(result.open_tabs).toEqual([
      { title: 'The Busy Brain Cure', kind: '原文' },
      { title: '上下文工程', kind: '概念' },
    ]);
  });

  it('主题工作区聚焦在 wiki 页标签 → page', () => {
    const tabs = {
      mainRel: 'questions/AI 编程.md',
      tabs: [{ rel: 'questions/AI 编程.md', main: true }, { rel: 'concepts/上下文工程.md', main: false }],
      focusedRel: 'concepts/上下文工程.md',
    };
    const result = buildAppContext(input({ page: 'wiki', rel: 'questions/AI 编程.md' }, { tabs }));
    expect(result.page).toEqual({ title: '上下文工程', kind: '概念', path: 'concepts/上下文工程.md' });
  });

  it('标签快照属于别的宿主页（换页时的残留）→ 不用它', () => {
    const tabs = {
      mainRel: 'questions/别的主题.md',
      tabs: [{ rel: 'concepts/上下文工程.md', main: false }],
      focusedRel: 'concepts/上下文工程.md',
    };
    const result = buildAppContext(input({ page: 'wiki', rel: 'questions/AI 编程.md' }, { tabs }));
    expect(result).not.toHaveProperty('page');
    expect(result).not.toHaveProperty('open_tabs');
  });
});

describe('buildAppContext · 选中文字', () => {
  it('有选中带上（去首尾空白），空白省略，超长截到 2000 字加「…」', () => {
    expect(buildAppContext(input({ page: 'tab', tab: 'home' }, { selection: '  选中的一句 ' })).selection).toBe('选中的一句');
    expect(buildAppContext(input({ page: 'tab', tab: 'home' }, { selection: '   ' }))).not.toHaveProperty('selection');
    const long = buildAppContext(input({ page: 'tab', tab: 'home' }, { selection: 'a'.repeat(2100) })).selection!;
    expect(long).toBe(`${'a'.repeat(2000)}…`);
  });
});

describe('buildAppContext · 速递', () => {
  it('订阅页停在速递上 → view=digest，带那一天；不在订阅页就不报', () => {
    expect(buildAppContext(input({ page: 'tab', tab: 'feeds' }, { digest: '2026-10-16' })))
      .toMatchObject({ view: 'digest', digest: '2026-10-16' });
    expect(buildAppContext(input({ page: 'tab', tab: 'home' }, { digest: '2026-10-16' })))
      .not.toHaveProperty('digest');
  });
});

describe('发布机制与 captureAppContext', () => {
  afterEach(() => {
    resetPublishedAppState();
  });

  it('publishAppView / publishPageTabs 发布的状态被 captureAppContext 现取', async () => {
    publishAppView({ page: 'wiki', rel: 'questions/AI 编程.md' });
    let state = createTabsState('questions/AI 编程.md');
    state = tabsReducer(state, { type: 'open', rel: 'concepts/上下文工程.md' });
    publishPageTabs('questions/AI 编程.md', state);

    const result = await captureAppContext(new Date('2026-10-15T09:00:00.000Z'));
    expect(result).toMatchObject({
      app_running: true,
      captured_at: '2026-10-15T09:00:00.000Z',
      view: 'topic',
      topic: 'AI 编程',
      page: { title: '上下文工程', kind: '概念', path: 'concepts/上下文工程.md' },
    });
    expect(['zh', 'en']).toContain(result.ui_language);

    // 卸载只清自己那一份：别的宿主页清理时不动当前这份
    publishPageTabs('questions/别的主题.md', null);
    expect((await captureAppContext()).page).toBeDefined();
    publishPageTabs('questions/AI 编程.md', null);
    expect((await captureAppContext()).page).toBeUndefined();
  });

  it('publishDigestDate：发布哪天报哪天；卸载只清自己发布的那一天', async () => {
    publishAppView({ page: 'tab', tab: 'feeds' });
    publishDigestDate('2026-10-16');
    expect(await captureAppContext()).toMatchObject({ view: 'digest', digest: '2026-10-16' });

    publishDigestDate('2026-10-17');
    publishDigestDate(null, '2026-10-16');
    expect((await captureAppContext()).digest).toBe('2026-10-17');
    publishDigestDate(null, '2026-10-17');
    expect(await captureAppContext()).toMatchObject({ view: 'feeds' });
    expect((await captureAppContext()).digest).toBeUndefined();
  });
});
