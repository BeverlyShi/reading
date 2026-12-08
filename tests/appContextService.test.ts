/**
 * get_app_context 的 app 侧组装（src/services/appContextService.ts）。
 *
 * buildAppContext 是纯函数：导航栈顶那一屏 + 标签快照 + 几张查表 → AppContext。覆盖屏 → view 的映射、
 * 主题页 / 文档页的分法、聚焦标签决定 page / book、订阅页的条目标签、查不到的字段省略；另验发布机制
 * （publishAppView / publishPageTabs，多套标签各存一份）与 captureAppContext 能把它们接起来（含条目按 id 补查）。
 */

import { afterEach, describe, it, expect, vi } from 'vitest';

const { PAGES, BOOKS, ITEMS } = vi.hoisted(() => ({
  PAGES: {
    'questions/AI 编程.md': { title: 'AI 编程', type: 'question' },
    'outputs/一篇总结.md': { title: '一篇总结', type: 'output' },
    'concepts/上下文工程.md': { title: '上下文工程', type: 'output' },
  } as Record<string, { title: string; type: string }>,
  BOOKS: { 'abcdef123456': { title: 'The Busy Brain Cure' } } as Record<string, { title: string }>,
  ITEMS: { '12345678-aaaa': { title: '今天的一条' } } as Record<string, { title: string }>,
}));

// store 外的条目（列表分批加载没加载到）按 id 去库里补查：库里只有这一条
const findItemsByIdPrefix = vi.hoisted(() => vi.fn(async (prefix: string) => (
  prefix === '87654321-bbbb' ? [{ id: '87654321-bbbb', title: '库里补查到的一条' }] : []
)));
vi.mock('../src/services/feed/feedRepo', () => ({ findItemsByIdPrefix }));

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

// 主题介绍.md：wiki 根与读盘换成内存里的一份（解析 introOf 用真的）
vi.mock('../src/stores/wikiStore', () => ({ useWikiStore: { getState: () => ({ root: '/wiki' }) } }));
vi.mock('../src/services/topics/topicIntro', async importOriginal => ({
  ...(await importOriginal<typeof import('../src/services/topics/topicIntro')>()),
  readTopicIntro: async () => '# 主题介绍\n\n- [[AI 编程]]：AI 怎么改变写代码。不关注模型训练。\n- [[空的]]\n',
}));

import {
  buildAppContext, captureAppContext, firstSentence, publishAppView, publishDigestDate, publishPageTabs, resetPublishedAppState,
  type AppContextInput, type PublishedView,
} from '../src/services/appContextService';
import { createTabsState, tabsReducer } from '../src/components/wiki/pageTabs';

function input(view: PublishedView | null, patch: Partial<AppContextInput> = {}): AppContextInput {
  return {
    view,
    tabs: [],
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
    [{ page: 'triage' }, 'materials'],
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

  it('book 落了盘就带 path（可原样填回 browse_topics read 的 path）', () => {
    const result = buildAppContext(input(
      { page: 'reader', bookId: 'abcdef123456' },
      { book: () => ({ title: 'The Busy Brain Cure', relPath: 'AI 编程/论文/brain.pdf' }) },
    ));
    expect(result.book).toEqual({ title: 'The Busy Brain Cure', short_id: 'b_abcdef', path: 'AI 编程/论文/brain.pdf' });
  });

  it('原文旁边有摘录页（高亮和笔记）就带 excerpts，索引里没有就不带', () => {
    const book = () => ({ title: 'The Busy Brain Cure', relPath: 'AI 编程/论文/brain.pdf' });
    const withExcerpts = buildAppContext(input({ page: 'reader', bookId: 'abcdef123456' }, {
      book,
      page: rel => (rel === 'AI 编程/论文/brain 摘录.md' ? { title: 'brain 摘录', type: 'excerpt' } : PAGES[rel]),
    }));
    expect(withExcerpts.book?.excerpts).toBe('AI 编程/论文/brain 摘录.md');
    expect(buildAppContext(input({ page: 'reader', bookId: 'abcdef123456' }, { book })).book).not.toHaveProperty('excerpts');
  });

  it('阅读壳：书库里查不到这本书就省略 book；从资料列表进来没有主题', () => {
    const result = buildAppContext(input({ page: 'reader', bookId: 'gone', from: 'triage' }));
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
      expect(result.page).toEqual({ title: '一篇总结', kind: '页面', path: 'outputs/一篇总结.md' });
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
    const result = buildAppContext(input({ page: 'wiki', rel: 'questions/AI 编程.md' }, { tabs: [tabs] }));
    expect(result.view).toBe('topic');
    expect(result.topic).toBe('AI 编程');
    expect(result.book).toEqual({ title: 'The Busy Brain Cure', short_id: 'b_abcdef' });
    expect(result).not.toHaveProperty('page');
    expect(result.open_tabs).toEqual([
      { title: 'The Busy Brain Cure', kind: '资料' },
      { title: '上下文工程', kind: '页面' },
    ]);
  });

  it('主题工作区聚焦在 wiki 页标签 → page', () => {
    const tabs = {
      mainRel: 'questions/AI 编程.md',
      tabs: [{ rel: 'questions/AI 编程.md', main: true }, { rel: 'concepts/上下文工程.md', main: false }],
      focusedRel: 'concepts/上下文工程.md',
    };
    const result = buildAppContext(input({ page: 'wiki', rel: 'questions/AI 编程.md' }, { tabs: [tabs] }));
    expect(result.page).toEqual({ title: '上下文工程', kind: '页面', path: 'concepts/上下文工程.md' });
  });

  it('标签快照属于别的宿主页（换页时的残留）→ 不用它', () => {
    const tabs = {
      mainRel: 'questions/别的主题.md',
      tabs: [{ rel: 'concepts/上下文工程.md', main: false }],
      focusedRel: 'concepts/上下文工程.md',
    };
    const result = buildAppContext(input({ page: 'wiki', rel: 'questions/AI 编程.md' }, { tabs: [tabs] }));
    expect(result).not.toHaveProperty('page');
    expect(result).not.toHaveProperty('open_tabs');
  });
});

describe('buildAppContext · 订阅页的条目标签', () => {
  const FEEDS: PublishedView = { page: 'tab', tab: 'feeds' };
  const itemsTabs = (focusedRel: string) => ({
    mainRel: 'items',
    tabs: [
      { rel: 'items', main: true },
      { rel: 'feed:12345678-aaaa', main: false },
      { rel: 'feed:gone', main: false },
    ],
    focusedRel,
  });

  it('聚焦在条目标签 → view=feed_item 带短 ID；open_tabs 列条目标签，查不到的跳过', () => {
    const result = buildAppContext(input(FEEDS, { tabs: [itemsTabs('feed:12345678-aaaa')] }));
    expect(result.view).toBe('feed_item');
    expect(result.feed_item).toEqual({ title: '今天的一条', short_id: '12345678' });
    expect(result.open_tabs).toEqual([{ title: '今天的一条', kind: '订阅文章' }]);
  });

  it('聚焦在列表主标签 → 仍是 view=feeds，没有 feed_item，开着的条目照列', () => {
    const result = buildAppContext(input(FEEDS, { tabs: [itemsTabs('items')] }));
    expect(result.view).toBe('feeds');
    expect(result).not.toHaveProperty('feed_item');
    expect(result.open_tabs).toEqual([{ title: '今天的一条', kind: '订阅文章' }]);
  });

  it('速递里聚焦在条目标签 → feed_item；聚焦在某一天 → digest', () => {
    const digestTabs = (focusedRel: string) => ({
      mainRel: 'digest',
      tabs: [{ rel: 'digest', main: true }, { rel: 'digest:2026-10-16', main: false }, { rel: 'feed:12345678-aaaa', main: false }],
      focusedRel,
    });
    expect(buildAppContext(input(FEEDS, { tabs: [digestTabs('feed:12345678-aaaa')] })))
      .toMatchObject({ view: 'feed_item', feed_item: { title: '今天的一条', short_id: '12345678' } });
    const onDate = buildAppContext(input(FEEDS, { tabs: [digestTabs('digest:2026-10-16')], digest: '2026-10-16' }));
    expect(onDate).toMatchObject({ view: 'digest', digest: '2026-10-16' });
    expect(onDate).not.toHaveProperty('feed_item');
  });

  it('不在订阅页时条目标签不参与', () => {
    const result = buildAppContext(input({ page: 'tab', tab: 'home' }, { tabs: [itemsTabs('feed:12345678-aaaa')] }));
    expect(result.view).toBe('home');
    expect(result).not.toHaveProperty('feed_item');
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

  it('内置助手要全文（fullSelection）：不截断', () => {
    const full = buildAppContext(input({ page: 'tab', tab: 'home' }, { selection: ` ${'a'.repeat(2100)} `, fullSelection: true })).selection;
    expect(full).toBe('a'.repeat(2100));
  });
});

describe('buildAppContext · 当前主题的文件夹与简介', () => {
  const topicInfo = {
    topicFolder: (rel: string) => (rel === 'questions/AI 编程.md' ? 'AI 编程' : undefined),
    topicIntro: (title: string) => (title === 'AI 编程' ? 'AI 怎么改变写代码。不关注模型训练。' : undefined),
  };

  it('主题页和从主题进的阅读壳都带文件夹与简介第一句；查不到就省略', () => {
    expect(buildAppContext(input({ page: 'wiki', rel: 'questions/AI 编程.md' }, topicInfo)))
      .toMatchObject({ topic: 'AI 编程', topic_folder: 'AI 编程', topic_intro: 'AI 怎么改变写代码。' });
    expect(buildAppContext(input({ page: 'reader', bookId: 'abcdef123456', from: { topic: 'questions/AI 编程.md' } }, topicInfo)))
      .toMatchObject({ topic: 'AI 编程', topic_folder: 'AI 编程', topic_intro: 'AI 怎么改变写代码。' });
    const bare = buildAppContext(input({ page: 'wiki', rel: 'questions/AI 编程.md' }));
    expect(bare).not.toHaveProperty('topic_folder');
    expect(bare).not.toHaveProperty('topic_intro');
  });

  it('firstSentence：到第一个句末标点；英文句点后要跟空白；没有标点取整句', () => {
    expect(firstSentence('研究什么问题！关注什么')).toBe('研究什么问题！');
    expect(firstSentence('How AI changes v1.2 code. Not training.')).toBe('How AI changes v1.2 code.');
    expect(firstSentence('  研究  什么 ')).toBe('研究 什么');
  });
});

describe('buildAppContext · 速递', () => {
  it('概览左栏就是速递：停在概览上报 view=home 并带那一天；别的页不报', () => {
    expect(buildAppContext(input({ page: 'tab', tab: 'home' }, { digest: '2026-10-16' })))
      .toMatchObject({ view: 'home', digest: '2026-10-16' });
    expect(buildAppContext(input({ page: 'tab', tab: 'questions' }, { digest: '2026-10-16' })))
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
      page: { title: '上下文工程', kind: '页面', path: 'concepts/上下文工程.md' },
      topic_intro: 'AI 怎么改变写代码。',
    });
    expect(['zh', 'en']).toContain(result.ui_language);

    // 卸载只清自己那一份：别的宿主页清理时不动当前这份
    publishPageTabs('questions/别的主题.md', null);
    expect((await captureAppContext()).page).toBeDefined();
    publishPageTabs('questions/AI 编程.md', null);
    expect((await captureAppContext()).page).toBeUndefined();
  });

  it('订阅条目不在 store 里：按 id 去库里补查到就照报，库里也没有才省略', async () => {
    publishAppView({ page: 'tab', tab: 'feeds' });
    let state = createTabsState('items');
    state = tabsReducer(state, { type: 'open', rel: 'feed:87654321-bbbb' });
    publishPageTabs('items', state);
    expect(await captureAppContext()).toMatchObject({
      view: 'feed_item',
      feed_item: { title: '库里补查到的一条', short_id: '87654321' },
      open_tabs: [{ title: '库里补查到的一条', kind: '订阅文章' }],
    });

    state = tabsReducer(state, { type: 'open', rel: 'feed:nowhere' });
    publishPageTabs('items', state);
    const missing = await captureAppContext();
    expect(missing.view).toBe('feed_item');
    expect(missing).not.toHaveProperty('feed_item');
  });

  it('多套标签各存一份：后发布的不覆盖先发布的，卸载只清自己（同一宿主新挂的那份不被旧的清理擦掉）', async () => {
    let topic = createTabsState('questions/AI 编程.md');
    topic = tabsReducer(topic, { type: 'open', rel: 'concepts/上下文工程.md' });
    publishPageTabs('questions/AI 编程.md', topic, {});
    const items = tabsReducer(createTabsState('items'), { type: 'open', rel: 'feed:12345678-aaaa' });
    const oldItems = {};
    const newItems = {};
    publishPageTabs('items', items, oldItems);
    publishPageTabs('items', items, newItems);
    publishPageTabs('items', null, oldItems);

    publishAppView({ page: 'wiki', rel: 'questions/AI 编程.md' });
    expect((await captureAppContext()).page).toMatchObject({ path: 'concepts/上下文工程.md' });
    publishAppView({ page: 'tab', tab: 'feeds' });
    expect((await captureAppContext()).feed_item).toEqual({ title: '今天的一条', short_id: '12345678' });

    publishPageTabs('items', null, newItems);
    expect(await captureAppContext()).toMatchObject({ view: 'feeds' });
    publishAppView({ page: 'wiki', rel: 'questions/AI 编程.md' });
    expect((await captureAppContext()).page).toBeDefined();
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
