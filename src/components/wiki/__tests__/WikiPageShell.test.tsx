import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from 'vitest';
import { act, cleanup, render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { useEffect } from 'react';
import type { KnowledgeMapProps, OutputMapContext } from '../KnowledgeMap';

import { WikiPageShell, type OpenBookRequest } from '@/components/wiki/WikiPageShell';
import { useCiteStore } from '@/stores/citeStore';
import { useTopicMaterialsViewStore } from '@/stores/topicMaterialsViewStore';
import { buildNameIndex } from '@/services/wiki/pageView';
import { buildWikiIndex, type WikiIndex, type WikiIndexPorts, type WikiPage } from '@/services/wiki/wikiIndex';
import type { WikiEntry } from '@/services/wiki/wikiService';
import { buildRelationMap } from '@/services/wiki/relationMap';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { useTopicDraftIndex } from '../useTopicDraftIndex';
import { TopicMapList } from '../TopicMapDrawer';
import type { TopicWorkspace } from '../topicWorkspace';

// 标签页按主题写 localStorage：用例之间清干净，免得上一条的标签被下一条恢复出来
beforeEach(() => localStorage.clear());

const shellBooks = vi.hoisted(() => ({ books: [] as Array<{ id: string; title: string; format: 'epub' | 'pdf' | 'article' | 'transcript'; createdAt: number }> }));

// 原文标签里的阅读器：渲染整个桩掉，但接真实的键盘 hook——Esc 让不让路要跟标签页的监听真打一场。
// 目录开合是桩自己的状态，「打开目录」钮模拟阅读器里有东西可关
vi.mock('@/pages/ReaderPage', async () => {
  const { useState } = await import('react');
  const { useKeyboardShortcuts } = await import('@/hooks/useKeyboardShortcuts');
  const noop = () => {};
  return {
    ReaderPage: ({ bookId, active, embedded, locate, onLocated }: {
      bookId: string; active?: boolean; embedded: { onToggleFocus: () => void; focused?: boolean; topicRel?: string };
      locate?: string; onLocated?: () => void;
    }) => {
      const [tocOpen, setTocOpen] = useState(false);
      useKeyboardShortcuts({
        goNext: noop, goPrev: noop, onClose: noop,
        tocOpen, setTocOpen,
        immersive: false, setImmersive: noop,
        bubble: { showActionBar: false, visible: false } as never, closeBubble: noop,
        active, embedded: true,
        onExitFocus: embedded.focused ? embedded.onToggleFocus : undefined,
      });
      return (
        <div data-testid="embedded-reader" data-book={bookId} data-active={String(active)} data-toc={String(tocOpen)} data-locate={locate ?? ''} data-topic={embedded.topicRel ?? ''} data-focused={String(!!embedded.focused)}>
          <button onClick={() => setTocOpen(true)}>打开目录</button>
          <button onClick={embedded.onToggleFocus}>整屏阅读</button>
          <button onClick={onLocated}>跳完了</button>
        </div>
      );
    },
  };
});
vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector: (state: { books: typeof shellBooks.books }) => unknown) => selector({ books: shellBooks.books }),
}));

vi.mock('@/components/wiki/useRelationMap', () => ({
  // 书名取自桩书库：书库里没有的原文在地图列表里不列（已删的书）
  useRelationMap: (index: WikiIndex) => ({ root: '/wiki', graph: buildRelationMap(index, shellBooks.books.map(book => ({ id: book.id, title: book.title }))), loading: false, error: null, canPrune: true }),
}));

// Capture the same component's exploration state while its portal changes target.
vi.mock('@/components/wiki/KnowledgeMap', async importOriginal => {
  const { useEffect, useState } = await import('react');
  const { createPortal } = await import('react-dom');
  return {
    ...await importOriginal<typeof import('../KnowledgeMap')>(),
    KnowledgeMap: ({ centerId, embedded, container, homeRequest, onExpand, onClose, onOpenPage, onOpenBook, output, scope, emphasis }: KnowledgeMapProps) => {
      const [focus, setFocus] = useState(centerId);
      const [panned, setPanned] = useState(false);
      useEffect(() => { setFocus(centerId); setPanned(false); }, [centerId, homeRequest]);
      useEffect(() => {
        if (embedded) return;
        const onKey = (event: KeyboardEvent) => {
          if (event.key === 'Escape') { event.stopImmediatePropagation(); onClose(); }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
      }, [embedded, onClose]);
      if (embedded && !container) return null;
      return createPortal(
        <div data-testid={embedded ? 'inline-map' : 'expanded-map'} data-scope={JSON.stringify(scope ? [...scope] : [])} data-emphasis={JSON.stringify(emphasis ? [...emphasis] : [])} data-knowledge-map={embedded ? undefined : 'true'} data-home={centerId} data-focus={focus} data-panned={panned}>
          <button onClick={() => setFocus('page:concepts/某个概念.md')}>聚焦地图概念</button>
          <button onClick={() => setPanned(true)}>平移地图</button>
          <button onClick={() => onOpenPage('concepts/某个概念.md')}>从地图打开概念</button>
          <button onClick={() => onOpenPage(centerId!.slice(5))}>从地图打开主页</button>
          <button onClick={() => onOpenBook('b1')}>从地图打开原文</button>
          {output && <button onClick={() => output.onCite({ rel: CONCEPT, title: '某个概念' } as WikiPage)}>引用地图概念</button>}
          <button onClick={embedded ? onExpand : onClose}>{embedded ? '放大地图' : '收回地图'}</button>
        </div>, embedded ? container! : document.body,
      );
    },
  };
});

// 非主题标签整块是可写编辑器（读盘、自动保存）：这些用例只关心标签怎么切，桩成一个空壳
vi.mock('@/components/wiki/PeekColumn', () => ({
  PeekColumn: ({ rel, onFocusIn }: { rel: string; onFocusIn?: () => void }) => (
    <div data-peek={rel} onMouseDown={onFocusIn} />
  ),
}));

// 主题工作区的非主标签是文档卡片（同样读盘、自动保存）：桩成空壳，卡片本身另有专属用例
vi.mock('@/components/wiki/WikiDocCard', () => ({
  WikiDocCard: ({ rel, readOnly, onFocusIn, onOpenBook, onOpenPeek }: {
    rel: string; readOnly?: boolean; onFocusIn?: () => void;
    onOpenBook?: (bookId: string, opts?: { position?: string }) => void;
    onOpenPeek?: (rel: string, opts?: { background?: boolean }) => void;
  }) => (
    <div data-peek={rel} data-doc-card-tab="" data-readonly={String(!!readOnly)} onMouseDown={onFocusIn}>
      {/* 摘录页正文里那一行「原文位置」 */}
      <button onClick={() => onOpenBook?.('b1', { position: 'para:3' })}>原文位置</button>
      <button onClick={() => onOpenBook?.('b1')}>读原文</button>
      {/* 正文里的 wiki 链接被 ⌘ 点：开后台标签 */}
      <button onClick={() => onOpenPeek?.(EXCERPT, { background: true })}>⌘点摘录链接</button>
      <button onClick={() => onOpenPeek?.(ENTITY, { background: true })}>⌘点实体链接</button>
    </div>
  ),
}));

/** 关标签：✕ 长在标签上，不在内容卡片里 */
function closeTab(title: string) {
  fireEvent.click(screen.getByRole('button', { name: `关闭 ${title}` }));
}

/** 当前显示的是哪一页：标签条上被选中的那个标签 */
function currentTab(): HTMLElement {
  return screen.getByRole('tab', { selected: true });
}

function memoryPorts(files: Record<string, string>): WikiIndexPorts {
  const tree: WikiEntry[] = Object.keys(files).map(rel => ({
    relPath: rel, name: rel.split('/').pop()!, isDir: false,
  }));
  return { listTree: async () => tree, readFile: async (rel: string) => files[rel] ?? '' };
}

const CENTER = '输出/文章.md';
const CONCEPT = 'concepts/某个概念.md';
const QUESTION = 'questions/久期是什么.md';
const ENTITY = 'entities/某个人.md';
const EXCERPT = 'excerpts/某段摘录.md';
const FILES: Record<string, string> = {
  [CENTER]: '正文引了 [[某个概念]]。',
  [CONCEPT]: '---\n---\n\n内容\n',
  [QUESTION]: '---\nstatus: 未解答\n---\n\n问题正文\n',
  [ENTITY]: '---\n---\n\n某个人\n',
  [EXCERPT]: '---\nbook_id: b1\n---\n\n摘的一段\n',
};

async function renderShell(outputMap?: OutputMapContext, beforeOpenMap?: () => Promise<void>) {
  const index: WikiIndex = await buildWikiIndex(memoryPorts(FILES));
  const onOpenPage = vi.fn();
  render(
    <WikiPageShell
      page={index.byRel.get(CENTER)!}
      title="文章"
      header={null}
      index={index}
      names={buildNameIndex(index)}
      onOpenPage={onOpenPage}
      onOpenBook={vi.fn()}
      // 正文里给几个开栏入口：多栏那几档全靠它们开出来
      body={openPeek => (
        <div>
          正文
          <button onClick={() => openPeek(CONCEPT)}>开概念</button>
          <button onClick={() => openPeek(QUESTION)}>开问题</button>
          <button onClick={() => openPeek(ENTITY)}>开实体</button>
        </div>
      )}
      outputMap={outputMap}
      beforeOpenMap={beforeOpenMap}
    />,
  );
  return { onOpenPage };
}

/** 右栏那个 aside（两档都带 border-l；主题工作区的地图抽屉也带，排除掉） */
function rail(): HTMLElement {
  return document.querySelector('aside.border-l:not([aria-label="地图"])') as HTMLElement;
}

describe('WikiPageShell · 右栏', () => {
  const wide = (matches: boolean) => {
    window.matchMedia = vi.fn().mockReturnValue({
      matches,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia;
  };

  const original = window.matchMedia;
  beforeEach(() => wide(false));
  afterEach(() => { window.matchMedia = original; });

  it('默认出局部关系图', async () => {
    await renderShell();
    expect(screen.getByTestId('inline-map')).toBeTruthy();
  });


});

describe('WikiPageShell · 标签页', () => {
  const wide = (matches: boolean) => {
    window.matchMedia = vi.fn().mockReturnValue({
      matches,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia;
  };

  const original = window.matchMedia;
  beforeEach(() => wide(true));
  afterEach(() => { window.matchMedia = original; });

  it('一栏没开：右栏是今天那块整块，图直接在里面', async () => {
    await renderShell();
    expect(screen.getByTestId('inline-map')).toBeTruthy();
  });

  it('窄屏的主题工作区照样开标签：点文档在主题里开，不整页跳走', async () => {
    wide(false);
    const index = await buildWikiIndex(memoryPorts(FILES));
    const onOpenPage = vi.fn();
    render(
      <WikiPageShell
        page={index.byRel.get(QUESTION)!}
        title="久期是什么"
        header={<h1>久期是什么</h1>}
        index={index}
        names={buildNameIndex(index)}
        onOpenPage={onOpenPage}
        onOpenBook={vi.fn()}
        head={workspace => <button onClick={workspace.toggleMap}>地图</button>}
        left={openPeek => <button onClick={() => openPeek(CONCEPT)}>预览资料</button>}
        body={() => <h2>学习目标</h2>}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '地图' }));
    fireEvent.click(screen.getByRole('button', { name: '预览资料' }));
    expect(onOpenPage).not.toHaveBeenCalled();
    expect(document.querySelector(`[data-peek="${CONCEPT}"]`)).toBeInTheDocument();
    expect(screen.getByRole('tablist', { name: '页面标签' })).toBeInTheDocument();
  });

  it('主题开关目录和首个预览时，主编辑器保持挂载并保留未保存输入', async () => {
    const index = await buildWikiIndex(memoryPorts(FILES));
    const mounted = vi.fn();
    const unmounted = vi.fn();
    function Editor() {
      useEffect(() => { mounted(); return unmounted; }, []);
      return <textarea aria-label="主题正文" defaultValue="初始正文" />;
    }
    render(
      <WikiPageShell
        page={index.byRel.get(QUESTION)!}
        title="久期是什么"
        header={<h1>久期是什么</h1>}
        index={index}
        names={buildNameIndex(index)}
        onOpenPage={vi.fn()}
        onOpenBook={vi.fn()}
        head={workspace => (
          <>
            <button aria-expanded={workspace.outlineOpen} onClick={workspace.toggleOutline}>目录</button>
            <button onClick={workspace.toggleMap}>地图</button>
          </>
        )}
        left={openPeek => <button onClick={() => openPeek(CONCEPT)}>预览资料</button>}
        body={() => <Editor />}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '地图' }));

    // 切到别的标签时主编辑器只是被 hidden 藏起来，查询要放行 hidden 才找得到同一个实例
    const topicEditor = () => screen.getByRole('textbox', { name: '主题正文', hidden: true });
    const editor = topicEditor();
    fireEvent.change(editor, { target: { value: '尚未保存的草稿' } });
    // 目录默认展开，与正文卡片并排
    const toggle = screen.getByRole('button', { name: '目录' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const outline = screen.getByRole('navigation', { name: '文档目录' });
    const card = editor.closest('[data-doc-card]');
    // 目录在卡片左边：aside 与卡片的版心容器同在一个网格里，排在前面
    expect(outline.closest('aside')?.parentElement).toBe(card?.parentElement?.parentElement);
    expect(outline.closest('aside')!.compareDocumentPosition(card!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 目录不是弹层（页面上唯一的 dialog 是地图抽屉）
    expect(screen.queryAllByRole('dialog').map(dialog => dialog.getAttribute('aria-labelledby') && within(dialog).queryByText('地图') ? '地图' : '?')).toEqual(['地图']);
    // 目录里的「收起」：缩成一列小横线，点它展开回来
    fireEvent.click(screen.getByRole('button', { name: '收起目录' }));
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('navigation', { name: '文档目录' })).not.toBeInTheDocument();
    expect(topicEditor()).toBe(editor);
    fireEvent.click(screen.getByRole('button', { name: '展开目录' }));
    expect(screen.getByRole('navigation', { name: '文档目录' })).toBeInTheDocument();
    expect(topicEditor()).toBe(editor);
    fireEvent.click(screen.getByRole('button', { name: '预览资料' }));
    expect(document.querySelector(`[data-peek="${CONCEPT}"]`)).toBeInTheDocument();
    expect(topicEditor()).toBe(editor);
    expect(editor).toHaveValue('尚未保存的草稿');
    fireEvent.click(toggle);
    expect(screen.queryByRole('navigation', { name: '文档目录', hidden: true })).not.toBeInTheDocument();
    expect(topicEditor()).toBe(editor);
    closeTab('某个概念');
    expect(document.querySelector(`[data-peek="${CONCEPT}"]`)).not.toBeInTheDocument();
    expect(topicEditor()).toBe(editor);
    expect(editor).toHaveValue('尚未保存的草稿');
    // 开关地图抽屉不动编辑器
    fireEvent.click(screen.getByRole('button', { name: '关闭地图' }));
    expect(topicEditor()).toBe(editor);
    expect(editor).toHaveValue('尚未保存的草稿');
    fireEvent.click(screen.getByRole('button', { name: '地图' }));
    expect(topicEditor()).toBe(editor);
    expect(editor).toHaveValue('尚未保存的草稿');
    expect(mounted).toHaveBeenCalledOnce();
    expect(unmounted).not.toHaveBeenCalled();
  });

  it('开标签不再挤右栏：单栏恒是 400 整块；Esc 关掉当前标签，主题标签钉着关不掉', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('开概念'));
    expect(rail().className).toContain('w-[400px]');
    expect(screen.getByTestId('inline-map')).toBeTruthy();
    expect(document.querySelectorAll('[data-peek]')).toHaveLength(1);

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.querySelectorAll('[data-peek]')).toHaveLength(0);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(currentTab()).toHaveTextContent('文章');
  });

  it('一次只显示当前标签那一页，其余标签保持挂载但藏起来', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('开概念'));
    fireEvent.click(screen.getByText('开问题'));
    expect(screen.getAllByRole('tab')).toHaveLength(3);
    const concept = document.querySelector(`[data-peek="${CONCEPT}"]`)!.parentElement!;
    const question = document.querySelector(`[data-peek="${QUESTION}"]`)!.parentElement!;
    expect(concept.hidden).toBe(true);
    expect(question.hidden).toBe(false);
  });

  it('点标签换当前页，关掉当前标签落到相邻标签', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('开概念'));
    fireEvent.click(screen.getByText('开问题'));
    fireEvent.click(screen.getByText('开实体'));
    // 后开的那一个就是当前标签
    expect(currentTab()).toHaveTextContent('某个人');

    fireEvent.mouseDown(screen.getByRole('tab', { name: /某个概念/ }));
    expect(currentTab()).toHaveTextContent('某个概念');

    // 关掉当前标签：落到右邻居，不回主题标签
    closeTab('某个概念');
    expect(currentTab()).toHaveTextContent('久期是什么');
    expect(document.querySelector(`[data-peek="${CONCEPT}"]`)).toBeNull();
  });

  it('抽屉列表回调透传当前标签的 rel，切换和关闭标签会持续更新', async () => {
    const index = await buildWikiIndex(memoryPorts(FILES));
    render(
      <WikiPageShell
        page={index.byRel.get(QUESTION)!}
        title="久期是什么"
        header={<h1>久期是什么</h1>}
        index={index}
        names={buildNameIndex(index)}
        onOpenPage={vi.fn()}
        onOpenBook={vi.fn()}
        head={workspace => <button onClick={workspace.toggleMap}>地图</button>}
        left={(openPeek, focusedRel) => (
          <>
            <output data-testid="focused-material">{focusedRel ?? '主栏'}</output>
            <button onClick={() => openPeek(CONCEPT)}>切换概念</button>
            <button onClick={() => openPeek(ENTITY)}>切换实体</button>
          </>
        )}
        body={() => null}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: '地图' }));
    expect(screen.getByTestId('focused-material')).toHaveTextContent('主栏');
    fireEvent.click(screen.getByRole('button', { name: '切换概念' }));
    expect(screen.getByTestId('focused-material')).toHaveTextContent(CONCEPT);
    fireEvent.click(screen.getByRole('button', { name: '切换实体' }));
    expect(screen.getByTestId('focused-material')).toHaveTextContent(ENTITY);
    // 关掉当前标签落到相邻标签，全关完才回到主题标签
    closeTab('某个人');
    expect(screen.getByTestId('focused-material')).toHaveTextContent(CONCEPT);
    closeTab('某个概念');
    expect(screen.getByTestId('focused-material')).toHaveTextContent('主栏');
  });

});


describe('WikiPageShell · 主题地图抽屉', () => {
  const original = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  });
  afterEach(() => { window.matchMedia = original; });

  const openDrawer = () => fireEvent.click(screen.getByRole('button', { name: '地图' }));
  /** 抽屉画整张图（不限范围），一层邻居走强调范围 */
  const inlineScope = () => {
    expect(JSON.parse(screen.getByTestId('inline-map').dataset.scope!)).toEqual([]);
    return JSON.parse(screen.getByTestId('inline-map').dataset.emphasis!) as string[];
  };

  it.each(['questions/agent 学习.md', '输出/agent 学习.md'])('原生正文链接 %s 后局部图立即带上它、抽屉列表跟着草稿在框外分组里出现，撤销后移除；放大是整库', async target => {
    const rel = 'questions/harness层是智能的一部分还是临时脚手架.md';
    const source = 'concepts/lilian-weng-harness-engineering-2026.md';
    const baseline = serializeNativeTopic(migrateTopicMarkdown(`[[${source}]]`));
    const index = await buildWikiIndex(memoryPorts({ [rel]: baseline, [source]: '来源', [target]: '学习笔记' }));
    function DraftTopic({ text }: { text: string }) {
      const live = useTopicDraftIndex(index, rel, text);
      const page = live.byRel.get(rel)!;
      return <WikiPageShell
        page={page} title={page.title} header={<h1>{page.title}</h1>} index={live} names={buildNameIndex(live)}
        onOpenPage={vi.fn()} onOpenBook={vi.fn()} body={() => null}
        head={workspace => <button onClick={workspace.toggleMap}>地图</button>}
        left={(onOpenPage, focusedRel, workspace) => <TopicMapList topic={page} graph={workspace.mapGraph} index={live} focusedRel={focusedRel} onOpenPage={onOpenPage} />}
      />;
    }
    // 列表与地图同一张图：主题正文链出去的书与页面进框外各区域分组（主题本身是组名）
    const linkedRows = () => screen.queryAllByRole('region')
      .filter(section => !section.getAttribute('aria-label')?.startsWith('本主题 · '))
      .flatMap(section => [...section.querySelectorAll('[data-row], [data-region], [data-material]')].map(row => row.getAttribute('data-row') ?? row.getAttribute('data-region') ?? `book:${row.getAttribute('data-material')}`));
    shellBooks.books = [{ id: 'b1', title: '一本书', format: 'epub', createdAt: 1 }];
    onTestFinished(() => { shellBooks.books = []; });
    const view = render(<DraftTopic text={baseline} />);
    openDrawer();
    expect(linkedRows()).toEqual([`page:${source}`]);
    const linked = serializeNativeTopic(migrateTopicMarkdown(`[[${source}]]\n\n[[agent 学习]]\n\n[[book:b1]]`));
    view.rerender(<DraftTopic text={linked} />);
    expect(linkedRows()).toEqual(expect.arrayContaining(['book:b1', `page:${target}`]));
    expect(inlineScope()).toContain(`page:${target}`);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '在全库地图中查看' })); });
    // 放大成全屏是整库地图：不再限定范围，也不再强调邻居
    expect(JSON.parse(screen.getByTestId('expanded-map').dataset.scope!)).toEqual([]);
    expect(JSON.parse(screen.getByTestId('expanded-map').dataset.emphasis!)).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: '收回地图' }));
    view.rerender(<DraftTopic text={baseline} />);
    expect(inlineScope()).not.toContain(`page:${target}`);
    expect(linkedRows()).toEqual([`page:${source}`]);
    expect(index.byRel.get(rel)?.outLinks).toEqual([source]);
  });

  async function renderTopic() {
    const index = await buildWikiIndex(memoryPorts(FILES));
    const onOpenPage = vi.fn();
    render(<WikiPageShell
      page={index.byRel.get(QUESTION)!}
      title="久期是什么"
      header={<h1>久期是什么</h1>}
      index={index}
      names={buildNameIndex(index)}
      onOpenPage={onOpenPage}
      onOpenBook={vi.fn()}
      head={workspace => <button aria-pressed={workspace.mapOpen} onClick={workspace.toggleMap}>地图</button>}
      left={openPeek => <button onClick={() => openPeek(CONCEPT)}>预览资料</button>}
      aside={<p>主题元信息</p>}
      body={() => <textarea aria-label="主题正文" defaultValue="初始正文" />}
    />);
    return { onOpenPage };
  }

  it('默认关着、没有右栏也不挂地图；开了是右侧抽屉，局部图以主题为中心；✕ 与 Esc 都能关', async () => {
    await renderTopic();
    expect(rail()).toBeNull();
    expect(screen.queryByRole('dialog', { name: '地图' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('inline-map')).not.toBeInTheDocument();
    openDrawer();
    expect(screen.getByRole('button', { name: '地图' })).toHaveAttribute('aria-pressed', 'true');
    const drawer = screen.getByRole('dialog', { name: '地图' });
    expect(within(drawer).getByTestId('inline-map')).toHaveAttribute('data-home', `page:${QUESTION}`);
    expect(within(drawer).getByRole('button', { name: '预览资料' })).toBeInTheDocument();
    // 主题元信息（右栏附加内容）不进抽屉
    expect(screen.queryByText('主题元信息')).not.toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole('button', { name: '关闭地图' }));
    expect(screen.queryByRole('dialog', { name: '地图' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('inline-map')).not.toBeInTheDocument();
    openDrawer();
    fireEvent.keyDown(within(screen.getByRole('dialog', { name: '地图' })).getByRole('button', { name: '预览资料' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '地图' })).not.toBeInTheDocument();
  });

  it('局部图中心跟着焦点标签走：开出概念就以它为中心，关掉回到主题', async () => {
    await renderTopic();
    openDrawer();
    fireEvent.click(screen.getByRole('button', { name: '预览资料' }));
    expect(document.querySelector(`[data-peek="${CONCEPT}"]`)).toBeInTheDocument();
    expect(screen.getByTestId('inline-map')).toHaveAttribute('data-home', `page:${CONCEPT}`);
    // 一层邻居：中心自己在范围里
    expect(inlineScope()).toContain(`page:${CONCEPT}`);
    closeTab('某个概念');
    expect(screen.getByTestId('inline-map')).toHaveAttribute('data-home', `page:${QUESTION}`);
  });

  it('放大后从全库地图打开页面：大图收回，抽屉还开着，标签开出来', async () => {
    await renderTopic();
    openDrawer();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '在全库地图中查看' })); });
    expect(screen.getByTestId('expanded-map')).toBeInTheDocument();
    fireEvent.click(screen.getByText('从地图打开概念'));
    expect(screen.queryByTestId('expanded-map')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: '地图' })).toBeInTheDocument();
    expect(document.querySelector(`[data-peek="${CONCEPT}"]`)).toBeInTheDocument();
    expect(rail()).toBeNull();
  });

  it('窄屏同样是抽屉：开关不丢草稿，列表里开页面在主题里开标签', async () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    const { onOpenPage } = await renderTopic();
    const editor = screen.getByRole('textbox', { name: '主题正文' });
    fireEvent.change(editor, { target: { value: '窄屏草稿' } });
    expect(screen.queryByTestId('inline-map')).not.toBeInTheDocument();
    openDrawer();
    expect(screen.getAllByTestId('inline-map')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: '关闭地图' }));
    openDrawer();
    expect(screen.getByRole('textbox', { name: '主题正文' })).toBe(editor);
    expect(editor).toHaveValue('窄屏草稿');
    fireEvent.click(screen.getByRole('button', { name: '预览资料' }));
    expect(onOpenPage).not.toHaveBeenCalled();
    expect(document.querySelector(`[data-peek="${CONCEPT}"]`)).toBeInTheDocument();
  });
});

describe('WikiPageShell · 主题工作区', () => {
  const original = window.matchMedia;
  const BOOK_TITLE = '一本书名很长很长需要截断才能放进标签的书';
  beforeEach(() => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    shellBooks.books = [{ id: 'b1', title: BOOK_TITLE, format: 'epub', createdAt: 1 }];
  });
  afterEach(() => {
    window.matchMedia = original;
    shellBooks.books = [];
  });

  /** 页面标签条 */
  const pageTabs = () => within(screen.getByRole('tablist', { name: '页面标签' }));
  const activePageTab = () => pageTabs().getByRole('tab', { selected: true });
  const pageTabTexts = () => pageTabs().queryAllByRole('tab').map(tab => tab.textContent);
  /** 主题页不画主标签：概览卡在不在显示只能看它那一格藏没藏 */
  const noteShown = () => !screen.getByRole('heading', { name: '笔记正文' }).closest('[hidden]');

  async function renderWorkspace(request?: { openBookRequest?: OpenBookRequest; onOpenBookHandled?: () => void }) {
    const index = await buildWikiIndex(memoryPorts(FILES));
    const onOpenBook = vi.fn();
    const onOpenPage = vi.fn();
    const build = (title: string, openBookRequest = request?.openBookRequest) => (<WikiPageShell
      openBookRequest={openBookRequest}
      onOpenBookHandled={request?.onOpenBookHandled}
      page={index.byRel.get(QUESTION)!}
      title={title}
      header={<h1>{title}</h1>}
      index={index}
      names={buildNameIndex(index)}
      onOpenPage={onOpenPage}
      onOpenBook={onOpenBook}
      head={workspace => (
        <div data-testid="ws-head">
          <button aria-expanded={workspace.outlineOpen} onClick={workspace.toggleOutline}>目录</button>
          <button aria-pressed={workspace.mapOpen} onClick={workspace.toggleMap}>地图</button>
          <output data-testid="active-rel">{workspace.activeRel ?? '研究笔记'}</output>
          <output data-testid="focus-title">{workspace.focus?.title ?? ''}</output>
          {workspace.focus && <button onClick={workspace.focus.onExit}>面包屑退出专注</button>}
        </div>
      )}
      left={(openPeek, _focused, workspace) => (
        <>
          <button onClick={() => openPeek(CONCEPT, { readOnly: true })}>开概念</button>
          <button onClick={() => openPeek('book:b1')}>开原文</button>
          <button onClick={() => openPeek('book:b2')}>开原文2</button>
          <button onClick={() => openPeek('book:b3')}>开原文3</button>
          <button onClick={() => openPeek('book:b4')}>开原文4</button>
          <button onClick={() => openPeek('book:gone')}>开已删资料</button>
          <button onClick={workspace.openNote}>回研究笔记</button>
          <button onClick={() => workspace.closeTabs(rel => rel.startsWith('book:'))}>关原文标签</button>
          <button onClick={() => workspace.closeRel(CONCEPT)}>关概念页</button>
        </>
      )}
      body={() => <h2>笔记正文</h2>}
    />);
    const utils = render(build('久期是什么'));
    // 测试用的开标签入口都放在抽屉里：先把地图打开
    fireEvent.click(screen.getByRole('button', { name: '地图' }));
    return {
      ...utils, onOpenBook, onOpenPage, index,
      rerenderTitle: (title: string) => utils.rerender(build(title)),
      rerenderRequest: (openBookRequest?: OpenBookRequest) => utils.rerender(build('久期是什么', openBookRequest)),
    };
  }

  it('头部 → 整宽标签条 → 正文；地图抽屉是右侧浮层；主标签不画出来，标签条空着也在，内容区就是概览卡', async () => {
    const { rerenderTitle } = await renderWorkspace();
    const head = screen.getByTestId('ws-head');
    expect(screen.queryByRole('complementary', { name: '主题资料与关系' })).not.toBeInTheDocument();
    const drawer = screen.getByRole('dialog', { name: '地图' });
    const tablist = screen.getByRole('tablist', { name: '页面标签' });
    // 抽屉是从右侧滑出、盖在正文上的浮层（portal 到 body）：不在头部里、不在标签条里、不占布局
    expect(head.contains(drawer)).toBe(false);
    expect(drawer.contains(tablist)).toBe(false);
    expect(drawer).toHaveAttribute('data-side', 'right');
    // 浮起的卡片：四周留白、圆角
    expect(drawer).toHaveClass('fixed', 'w-[360px]', 'inset-y-3', 'right-3', 'rounded-xl');

    // 一个标签都没开：标签条还在，只是不画主题名那一格；没有前进后退
    expect(pageTabTexts()).toEqual([]);
    expect(screen.queryByLabelText('久期是什么 固定在这里')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '后退' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '前进' })).not.toBeInTheDocument();
    expect(noteShown()).toBe(true);
    expect(screen.getByRole('heading', { name: '笔记正文' }).closest('[data-doc-card]')).toBeTruthy();

    // 主题改名：页头跟着变（标签上没有主题名可对）
    rerenderTitle('久期到底是什么');
    expect(screen.getByRole('heading', { name: '久期到底是什么' })).toBeInTheDocument();
  });

  it('openMaterials 开出「资料」标签、筛选写进 store；再调只换筛选，不新开第二个', async () => {
    const index = await buildWikiIndex(memoryPorts(FILES));
    render(<WikiPageShell
      page={index.byRel.get(QUESTION)!}
      title="久期是什么"
      header={<h1>久期是什么</h1>}
      index={index}
      names={buildNameIndex(index)}
      onOpenPage={vi.fn()}
      onOpenBook={vi.fn()}
      head={workspace => (
        <div>
          <button aria-pressed={workspace.mapOpen} onClick={workspace.toggleMap}>地图</button>
          <button onClick={() => workspace.openMaterials?.('photos')}>看照片集</button>
          <button onClick={() => workspace.openMaterials?.('doc')}>看文档</button>
          <output data-testid="active-rel">{workspace.activeRel ?? '首页'}</output>
        </div>
      )}
      left={openPeek => <button onClick={() => openPeek(CONCEPT)}>开概念</button>}
      materialsTab={() => <p data-testid="materials-table">资料表格</p>}
      body={() => <h2>笔记正文</h2>}
    />);
    fireEvent.click(screen.getByRole('button', { name: '看照片集' }));
    expect(pageTabTexts()).toEqual(['资料']);
    expect(activePageTab()).toHaveTextContent('资料');
    expect(screen.getByTestId('materials-table')).toBeVisible();
    expect(useTopicMaterialsViewStore.getState().filterByTopic[QUESTION]).toBe('photos');

    // 切到别的标签再从首页卡片点另一类：切回同一个「资料」标签，只换筛选
    fireEvent.click(screen.getByRole('button', { name: '地图' }));
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    expect(activePageTab()).toHaveTextContent('某个概念');
    fireEvent.click(screen.getByRole('button', { name: '看文档' }));
    expect(pageTabTexts()).toEqual(['资料', '某个概念']);
    expect(activePageTab()).toHaveTextContent('资料');
    expect(screen.getAllByTestId('materials-table')).toHaveLength(1);
    expect(useTopicMaterialsViewStore.getState().filterByTopic[QUESTION]).toBe('doc');
  });

  it('标签条照原型：整宽浅灰底、无底线、标签贴底；当前标签白底顶部圆角、名字加粗；名字前没有类型点与任何图形', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    const strip = screen.getByRole('tablist', { name: '页面标签' }).closest<HTMLElement>('[data-tab-strip]')!;
    expect(strip).toHaveClass('h-9', 'bg-muted', 'items-end');
    expect(strip.className).not.toMatch(/border-b/);
    const active = activePageTab();
    expect(active).toHaveClass('bg-background', 'text-foreground', 'rounded-t-[7px]', 'h-[30px]', 'basis-[200px]', 'min-w-[100px]');
    expect(active.querySelector('.truncate')).toHaveClass('font-semibold');
    const idle = pageTabs().getByRole('tab', { name: '某个概念' });
    expect(idle).toHaveClass('text-muted-foreground', 'hover:text-foreground');
    expect(idle).not.toHaveClass('bg-background');
    expect(idle.querySelector('.truncate')).not.toHaveClass('font-semibold');
    for (const tab of pageTabs().getAllByRole('tab')) {
      expect(tab.querySelector('.rounded-full')).toBeNull();
      expect(tab.querySelector('svg:not(button svg)')).toBeNull();
      expect(tab.textContent).not.toMatch(/·/);
    }
  });

  it('✕ 悬停才出（visibility，不改宽度），当前标签也一样；钉住的不出 ✕', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    for (const title of ['某个概念', BOOK_TITLE]) {
      const close = screen.getByRole('button', { name: `关闭 ${title}` });
      expect(close).toHaveClass('invisible', 'group-hover:visible');
      expect(close.className).not.toMatch(/\bhidden\b|opacity-/);
    }
    fireEvent.contextMenu(pageTabs().getByRole('tab', { name: '某个概念' }));
    fireEvent.click(screen.getByRole('menuitem', { name: '钉住' }));
    expect(screen.queryByRole('button', { name: '关闭 某个概念' })).not.toBeInTheDocument();
  });

  it('主题工作区正文不套卡片外框：栏与文档卡都没有圆角描边', async () => {
    await renderWorkspace();
    const card = screen.getByRole('heading', { name: '笔记正文' }).closest<HTMLElement>('[data-doc-card]')!;
    expect(card.className).not.toMatch(/rounded|shadow|border/);
    const tablist = screen.getByRole('tablist', { name: '页面标签' });
    let el: HTMLElement | null = tablist;
    while (el && !el.hasAttribute('data-tab-dropzone')) {
      expect(el.className).not.toMatch(/rounded-xl/);
      el = el.parentElement;
    }
    expect(card.closest('.rounded-xl')).toBeNull();
  });

  it('标签只显示名字（概念名 / 书名），不带类型前缀；原文标签里直接读，⤢ 原地进专注态不跳走', async () => {
    const { onOpenBook } = await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    expect(activePageTab()).toHaveTextContent('某个概念');
    expect(screen.getByTestId('active-rel')).toHaveTextContent(CONCEPT);

    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    expect(activePageTab()).toHaveTextContent(BOOK_TITLE);
    const original = screen.getByRole('article', { name: '原文' });
    expect(original).toHaveAttribute('data-peek', 'book:b1');
    expect(within(original).getByTestId('embedded-reader')).toHaveAttribute('data-book', 'b1');
    // 主题工作区把主题 rel 交给阅读器的文档头（「放进「主题」」用）
    expect(within(original).getByTestId('embedded-reader')).toHaveAttribute('data-topic', QUESTION);
    fireEvent.click(within(original).getByRole('button', { name: '整屏阅读' }));
    expect(onOpenBook).not.toHaveBeenCalled();
    expect(screen.getByTestId('embedded-reader')).toHaveAttribute('data-focused', 'true');
    fireEvent.click(screen.getByRole('button', { name: '面包屑退出专注' }));

    fireEvent.click(screen.getByRole('button', { name: '开已删资料' }));
    expect(screen.getByText('这份资料已不在全部资料中')).toBeInTheDocument();
  });

  it('放大后从全库地图打开原文：在工作区开出原文标签，大图收回、抽屉还在、原标签都在；再点只切过去', async () => {
    const { onOpenBook } = await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    await act(async () => { fireEvent.click(screen.getByText('放大地图')); });
    expect(screen.getByTestId('expanded-map')).toBeInTheDocument();
    fireEvent.click(screen.getByText('从地图打开原文'));
    expect(onOpenBook).not.toHaveBeenCalled();
    expect(screen.queryByTestId('expanded-map')).not.toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: '地图' })).toBeInTheDocument();
    expect(activePageTab()).toHaveTextContent(BOOK_TITLE);
    expect(screen.getByRole('article', { name: '原文' })).toHaveAttribute('data-peek', 'book:b1');
    expect(pageTabTexts()).toHaveLength(2);
    expect(pageTabTexts().some(text => text?.includes('某个概念'))).toBe(true);

    fireEvent.mouseDown(pageTabs().getByRole('tab', { name: /某个概念/ }));
    expect(activePageTab()).toHaveTextContent('某个概念');
    fireEvent.click(screen.getByText('从地图打开原文'));
    expect(activePageTab()).toHaveTextContent(BOOK_TITLE);
    expect(pageTabTexts()).toHaveLength(2);
  });

  it('工作区能力：回研究笔记、按 rel 关标签、按页关标签、目录开关、地图开关', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    fireEvent.click(screen.getByRole('button', { name: '回研究笔记' }));
    expect(pageTabs().queryAllByRole('tab', { selected: true })).toHaveLength(0);
    expect(noteShown()).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: '关原文标签' }));
    expect(pageTabTexts()).toEqual(['某个概念']);
    fireEvent.click(screen.getByRole('button', { name: '关概念页' }));
    // 最后一个标签关掉：落回主标签，标签条空着，概览卡回到内容区
    expect(pageTabTexts()).toEqual([]);
    expect(noteShown()).toBe(true);

    const toggle = screen.getByRole('button', { name: '目录' });
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('navigation', { name: '文档目录' })).toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: '展开目录' })).toBeInTheDocument();

    const map = screen.getByRole('button', { name: '地图' });
    expect(map).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(map);
    expect(map).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByRole('dialog', { name: '地图' })).not.toBeInTheDocument();
  });

  it('研究笔记已删：标签条空着，首页铺地图 + 列表（不走 body），目录开着也不出目录、也没有收起条', async () => {
    const index = await buildWikiIndex(memoryPorts(FILES));
    render(
      <WikiPageShell
        page={{ ...index.byRel.get(QUESTION)!, noResearchNote: true }}
        title="久期是什么"
        header={<h1>久期是什么</h1>}
        index={index}
        names={buildNameIndex(index)}
        onOpenPage={vi.fn()}
        onOpenBook={vi.fn()}
        head={workspace => <button aria-expanded={workspace.outlineOpen} onClick={workspace.toggleOutline}>目录</button>}
        left={(_open, focusedRel, workspace) => <p>{`首页列表 ${String(focusedRel)} ${String(workspace.mapInline)}`}</p>}
        body={() => <p>还没有研究笔记</p>}
      />,
    );
    expect(screen.getByRole('button', { name: '目录' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('navigation', { name: '文档目录' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '展开目录' })).not.toBeInTheDocument();
    expect(pageTabTexts()).toEqual([]);
    expect(screen.queryByText('还没有研究笔记')).not.toBeInTheDocument();
    // 首页的列表没有焦点页，工作区标着地图正铺在首页上（抽屉不出、页头藏「地图」）
    expect(screen.getByText('首页列表 null true')).toBeInTheDocument();
    expect(document.querySelector('[data-topic-home]')).not.toBeNull();
  });

  it('目录开合记在本机：收起后重开主题还是收起的', async () => {
    const view = await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '收起目录' }));
    expect(screen.getByRole('button', { name: '展开目录' })).toBeInTheDocument();
    view.unmount();
    await renderWorkspace();
    expect(screen.getByRole('button', { name: '目录' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('button', { name: '展开目录' })).toBeInTheDocument();
  });

  it('原文标签按格式分发：文章 / PDF / EPUB 在标签里读，转写稿仍是原文卡片', async () => {
    shellBooks.books = [
      { id: 'b1', title: 'EPUB 书', format: 'epub', createdAt: 1 },
      { id: 'b2', title: 'PDF 书', format: 'pdf', createdAt: 1 },
      { id: 'b3', title: '网页文章', format: 'article', createdAt: 1 },
      { id: 'b4', title: '播客转写', format: 'transcript', createdAt: 1 },
    ];
    const { onOpenBook } = await renderWorkspace();
    for (const [button, id] of [['开原文', 'b1'], ['开原文2', 'b2'], ['开原文3', 'b3']]) {
      fireEvent.click(screen.getByRole('button', { name: button }));
      const original = screen.getByRole('article', { name: '原文' });
      expect(within(original).getByTestId('embedded-reader')).toHaveAttribute('data-book', id);
    }

    fireEvent.click(screen.getByRole('button', { name: '开原文4' }));
    const card = screen.getByRole('article', { name: '原文' });
    expect(within(card).queryByTestId('embedded-reader')).not.toBeInTheDocument();
    expect(card).toHaveTextContent('播客转写');
    fireEvent.click(within(card).getByRole('button', { name: '整屏阅读' }));
    expect(onOpenBook).toHaveBeenCalledWith('b4');
  });

  it('摘录条目的「原文位置」：开原文标签并把位置交给阅读器，跳完清掉；再点不重复开标签', async () => {
    const { onOpenBook } = await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    const card = document.querySelector(`[data-peek="${CONCEPT}"]`)!;

    fireEvent.click(within(card as HTMLElement).getByRole('button', { name: '原文位置' }));
    expect(activePageTab()).toHaveTextContent(BOOK_TITLE);
    expect(pageTabTexts()).toHaveLength(2);
    // 整屏阅读没被调起来：位置只有标签里的阅读器接得住
    expect(onOpenBook).not.toHaveBeenCalled();
    expect(screen.getByTestId('embedded-reader')).toHaveAttribute('data-locate', 'para:3');

    fireEvent.click(screen.getByRole('button', { name: '跳完了' }));
    expect(screen.getByTestId('embedded-reader')).toHaveAttribute('data-locate', '');

    // 原文标签已经开着：切过去并重新交一次位置，不再开第二个标签
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    fireEvent.click(within(card as HTMLElement).getByRole('button', { name: '原文位置' }));
    expect(pageTabTexts()).toHaveLength(2);
    expect(activePageTab()).toHaveTextContent(BOOK_TITLE);
    expect(screen.getByTestId('embedded-reader')).toHaveAttribute('data-locate', 'para:3');

    // 不带位置的书链接照旧整屏阅读（位置原样转交，这一次是空）
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    fireEvent.click(within(card as HTMLElement).getByRole('button', { name: '读原文' }));
    expect(onOpenBook).toHaveBeenCalledWith('b1', undefined);
  });

  it('只读标签里开出来的摘录页不继承只读：摘录是自己的笔记，别的类型照旧只读', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    const card = document.querySelector(`[data-peek="${CONCEPT}"]`) as HTMLElement;
    expect(card).toHaveAttribute('data-readonly', 'true');

    fireEvent.click(within(card).getByRole('button', { name: '⌘点摘录链接' }));
    expect(document.querySelector(`[data-peek="${EXCERPT}"]`)).toHaveAttribute('data-readonly', 'false');

    fireEvent.click(within(card).getByRole('button', { name: '⌘点实体链接' }));
    expect(document.querySelector(`[data-peek="${ENTITY}"]`)).toHaveAttribute('data-readonly', 'true');
  });

  it('原文阅读器只在聚焦栏的当前标签是它时 active：切走、分屏点进另一栏立即失活，点回来立即生效', async () => {
    await renderWorkspace();
    const reader = () => screen.getByTestId('embedded-reader');
    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    expect(reader()).toHaveAttribute('data-active', 'true');

    fireEvent.click(screen.getByRole('button', { name: '回研究笔记' }));
    expect(reader()).toHaveAttribute('data-active', 'false');
    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    expect(reader()).toHaveAttribute('data-active', 'true');

    fireEvent.contextMenu(pageTabs().getByRole('tab', { name: BOOK_TITLE }));
    fireEvent.click(screen.getByRole('menuitem', { name: '在右侧分屏打开' }));
    expect(screen.getAllByRole('tablist', { name: '页面标签' })).toHaveLength(2);

    fireEvent.mouseDown(screen.getByRole('heading', { name: '笔记正文' }));
    expect(reader()).toHaveAttribute('data-active', 'false');
    fireEvent.mouseDown(reader());
    expect(reader()).toHaveAttribute('data-active', 'true');
  });

  it('Esc：阅读器用掉了（关目录）工作区不动；没东西可关时与其他标签一样关掉当前标签', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    fireEvent.click(screen.getByRole('button', { name: '打开目录' }));
    expect(reader()).toHaveAttribute('data-toc', 'true');

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(reader()).toHaveAttribute('data-toc', 'false');
    expect(pageTabTexts()).toEqual([BOOK_TITLE]);

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(pageTabTexts()).toEqual([]);
    expect(screen.queryByTestId('embedded-reader')).not.toBeInTheDocument();

    // 对照：概念标签上的 Esc 同样是关掉当前标签
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(pageTabTexts()).toEqual([]);

    function reader() { return screen.getByTestId('embedded-reader'); }
  });

  it('专注态：⤢ 让原文标签独占——标签条藏起、头部接书名；阅读器不重挂；⤢ / 面包屑都退出，标签原样都在', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    const reader = screen.getByTestId('embedded-reader');

    fireEvent.click(within(reader).getByRole('button', { name: '整屏阅读' }));
    expect(screen.queryByRole('tablist', { name: '页面标签' })).not.toBeInTheDocument();
    expect(screen.getByTestId('focus-title')).toHaveTextContent(BOOK_TITLE);
    expect(screen.getByTestId('embedded-reader')).toBe(reader);
    expect(reader).toHaveAttribute('data-focused', 'true');
    expect(reader).toHaveAttribute('data-active', 'true');

    fireEvent.click(within(reader).getByRole('button', { name: '整屏阅读' }));
    expect(pageTabTexts()).toEqual(['某个概念', BOOK_TITLE]);
    expect(screen.getByTestId('focus-title')).toHaveTextContent('');
    expect(reader).toHaveAttribute('data-focused', 'false');

    fireEvent.click(within(reader).getByRole('button', { name: '整屏阅读' }));
    fireEvent.click(screen.getByRole('button', { name: '面包屑退出专注' }));
    expect(pageTabTexts()).toEqual(['某个概念', BOOK_TITLE]);
  });

  it('专注态的 Esc：先关阅读器里的东西（目录），再退出专注，都不关标签', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    fireEvent.click(screen.getByRole('button', { name: '整屏阅读' }));
    fireEvent.click(screen.getByRole('button', { name: '打开目录' }));

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByTestId('embedded-reader')).toHaveAttribute('data-toc', 'false');
    expect(screen.getByTestId('embedded-reader')).toHaveAttribute('data-focused', 'true');

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(screen.getByTestId('embedded-reader')).toHaveAttribute('data-focused', 'false');
    expect(pageTabTexts()).toEqual([BOOK_TITLE]);
  });

  it('专注态里另一栏藏起来（不卸载、点不到），退出后回来', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    fireEvent.contextMenu(pageTabs().getByRole('tab', { name: BOOK_TITLE }));
    fireEvent.click(screen.getByRole('menuitem', { name: '在右侧分屏打开' }));
    const note = screen.getByRole('heading', { name: '笔记正文' });
    const otherPane = () => note.closest('[data-tab-dropzone] > div')!;
    expect(otherPane()).not.toHaveAttribute('inert');

    fireEvent.click(screen.getByRole('button', { name: '整屏阅读' }));
    expect(otherPane()).toHaveAttribute('inert');
    expect(otherPane()).toHaveClass('invisible');
    expect(screen.getByRole('heading', { name: '笔记正文', hidden: true })).toBe(note);

    fireEvent.click(screen.getByRole('button', { name: '面包屑退出专注' }));
    expect(otherPane()).not.toHaveAttribute('inert');
    expect(screen.getAllByRole('tablist', { name: '页面标签' })).toHaveLength(2);
  });

  it('专注中的原文标签不再是当前标签（被关掉）：自动退出专注', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    fireEvent.click(screen.getByRole('button', { name: '整屏阅读' }));
    expect(screen.getByTestId('focus-title')).toHaveTextContent(BOOK_TITLE);
    fireEvent.click(screen.getByRole('button', { name: '关原文标签' }));
    expect(screen.getByRole('tablist', { name: '页面标签' })).toBeInTheDocument();
    expect(screen.getByTestId('focus-title')).toHaveTextContent('');
  });

  it('App 递来的打开请求：开原文标签、带位置交给阅读器、普通态打开（不进专注），处理完回调一次；同一个请求不重复处理', async () => {
    const onOpenBookHandled = vi.fn();
    const request = { bookId: 'b1', position: 'para:5', seq: 1 };
    const { rerenderRequest, unmount } = await renderWorkspace({ openBookRequest: request, onOpenBookHandled });
    await waitFor(() => expect(screen.getByTestId('embedded-reader')).toHaveAttribute('data-locate', 'para:5'));
    expect(screen.getByTestId('embedded-reader')).toHaveAttribute('data-focused', 'false');
    expect(onOpenBookHandled).toHaveBeenCalledOnce();

    rerenderRequest(request);
    expect(onOpenBookHandled).toHaveBeenCalledOnce();
    expect(screen.getByTestId('embedded-reader')).toHaveAttribute('data-focused', 'false');
    unmount();
  });

  it('引用选取态：来源在右边分出的一栏打开、亮光环与「引用到〈x〉| 完成」；完成后这次分出的栏收掉', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    act(() => useCiteStore.getState().start({ targetRel: CONCEPT, targetTitle: '某个概念', sourceRel: 'book:b1', insert: () => true }));
    await waitFor(() => expect(screen.getAllByRole('tablist', { name: '页面标签' })).toHaveLength(2));
    const right = screen.getAllByRole('tablist', { name: '页面标签' })[1];
    expect(within(right).getByRole('tab', { selected: true })).toHaveTextContent(BOOK_TITLE);
    expect(document.querySelectorAll('[data-cite-glow]')).toHaveLength(1);
    expect(screen.getByText(/引用到/).closest('[role=status]')).toHaveTextContent('引用到 〈某个概念〉');

    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    expect(useCiteStore.getState().session).toBeNull();
    await waitFor(() => expect(screen.getAllByRole('tablist', { name: '页面标签' })).toHaveLength(1));
    expect(document.querySelector('[data-cite-glow]')).toBeNull();
    expect(pageTabTexts()).toEqual(['某个概念']);
  });

  it('引用前就分着屏：来源开在另一栏，完成后两栏都留着；来源标签被关掉会话跟着结束', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    fireEvent.contextMenu(pageTabs().getByRole('tab', { name: BOOK_TITLE }));
    fireEvent.click(screen.getByRole('menuitem', { name: '在右侧分屏打开' }));
    fireEvent.mouseDown(screen.getByRole('heading', { name: '笔记正文' }));
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    act(() => useCiteStore.getState().start({ targetRel: CONCEPT, targetTitle: '某个概念', sourceRel: 'book:b1', insert: () => true }));
    await waitFor(() => expect(document.querySelector('[data-cite-glow]')).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '完成' }));
    await waitFor(() => expect(document.querySelector('[data-cite-glow]')).toBeNull());
    expect(screen.getAllByRole('tablist', { name: '页面标签' })).toHaveLength(2);

    act(() => useCiteStore.getState().start({ targetRel: CONCEPT, targetTitle: '某个概念', sourceRel: 'book:b1', insert: () => true }));
    await waitFor(() => expect(document.querySelector('[data-cite-glow]')).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: '关原文标签' }));
    await waitFor(() => expect(useCiteStore.getState().session).toBeNull());
  });

  it('原文标签保活：显示中的必挂，另按最近激活保活，总数超过两个就卸掉最早的，切回来重新挂上', async () => {
    shellBooks.books = [
      { id: 'b1', title: 'EPUB 书', format: 'epub', createdAt: 1 },
      { id: 'b2', title: 'PDF 书', format: 'pdf', createdAt: 1 },
      { id: 'b3', title: '网页文章', format: 'article', createdAt: 1 },
    ];
    await renderWorkspace();
    const mounted = () => screen.queryAllByTestId('embedded-reader').map(el => el.dataset.book).sort();

    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    expect(mounted()).toEqual(['b1']);
    fireEvent.click(screen.getByRole('button', { name: '开原文2' }));
    expect(mounted()).toEqual(['b1', 'b2']);
    fireEvent.click(screen.getByRole('button', { name: '开原文3' }));
    expect(mounted()).toEqual(['b2', 'b3']);

    // 停在研究笔记上：最近的两个原文保活
    fireEvent.click(screen.getByRole('button', { name: '回研究笔记' }));
    expect(mounted()).toEqual(['b2', 'b3']);
    // 切回最早那个：重新挂上，挤掉此时最久没看的 b2
    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    expect(mounted()).toEqual(['b1', 'b3']);
    // 知识页标签照旧全部保活
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    expect(document.querySelector(`[data-peek="${CONCEPT}"]`)).toBeInTheDocument();
  });

  it('隐藏标签的藏法：保活中的原文保留布局只藏起来（不 hidden、不可交互、读屏跳过），超出上限的原文与知识页照旧 hidden', async () => {
    shellBooks.books = [
      { id: 'b1', title: 'EPUB 书', format: 'epub', createdAt: 1 },
      { id: 'b2', title: 'PDF 书', format: 'pdf', createdAt: 1 },
      { id: 'b3', title: '网页文章', format: 'article', createdAt: 1 },
    ];
    await renderWorkspace();
    for (const name of ['开概念', '开原文', '开原文2', '开原文3']) {
      fireEvent.click(screen.getByRole('button', { name }));
    }
    const readerOf = (id: string) => screen.getAllByTestId('embedded-reader').find(el => el.dataset.book === id)!;
    const panelOf = (el: HTMLElement) => el.closest('article')!.parentElement!;

    const current = panelOf(readerOf('b3'));
    const kept = panelOf(readerOf('b2'));
    // 标签内容区里一个标签一个容器：主题、概念、b1、b2、b3（主题那一格不画标签，标签条少它一个）
    const panels = [...current.parentElement!.children] as HTMLElement[];
    expect(pageTabTexts()[1]).toContain('EPUB 书');
    const [, concept, evicted] = panels;

    expect(kept.hidden).toBe(false);
    expect(kept.style.visibility).toBe('hidden');
    expect(kept).toHaveAttribute('inert');
    expect(kept).toHaveAttribute('aria-hidden', 'true');
    expect(within(kept).getByTestId('embedded-reader')).toBeInTheDocument();

    expect(current.hidden).toBe(false);
    expect(current.style.visibility).toBe('');
    expect(current).not.toHaveAttribute('inert');
    expect(current).not.toHaveAttribute('aria-hidden');

    expect(evicted.hidden).toBe(true);
    expect(within(evicted).queryByTestId('embedded-reader')).not.toBeInTheDocument();

    expect(concept.querySelector(`[data-peek="${CONCEPT}"]`)).toBeInTheDocument();
    expect(concept.hidden).toBe(true);

    // 两个阅读器同时挂着，按角色只找得到正在显示的那个
    expect(screen.getByRole('article', { name: '原文' })).toBe(current.firstElementChild);
  });

  it('Esc 已被弹层用掉（defaultPrevented）：工作区不关标签；普通 Esc 照旧关', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    const consume = (event: KeyboardEvent) => { if (event.key === 'Escape') event.preventDefault(); };
    document.addEventListener('keydown', consume);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    document.removeEventListener('keydown', consume);
    expect(pageTabTexts()).toEqual(['某个概念']);

    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(pageTabTexts()).toEqual([]);
  });

  it('原文标签随标签布局存盘，从阅读器返回重开主题时恢复回来', async () => {
    await renderWorkspace();
    fireEvent.click(screen.getByRole('button', { name: '开原文' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
    cleanup();
    await renderWorkspace();
    expect(pageTabTexts()).toEqual([BOOK_TITLE]);
  });
});

describe('WikiPageShell · 进主题停在首页与「+」菜单', () => {
  const original = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  });
  afterEach(() => {
    window.matchMedia = original;
  });

  const OLD = '输出/旧稿.md';
  const NEW = '输出/新稿.md';
  const pageTabTexts = () => within(screen.getByRole('tablist', { name: '页面标签' })).queryAllByRole('tab').map(tab => tab.textContent);

  async function renderTopic(withOutputs: boolean, onNewOutput?: (workspace: TopicWorkspace) => void, onNewKnowledge?: (workspace: TopicWorkspace, kind: 'concept' | 'entity', name: string) => void) {
    const files: Record<string, string> = { ...FILES };
    const mtimes: Record<string, number> = {};
    if (withOutputs) {
      files[OLD] = '---\nrelations:\n  parent: [久期是什么]\n---\n\n旧\n';
      files[NEW] = '---\nrelations:\n  parent: [久期是什么]\n---\n\n新\n';
      mtimes[OLD] = 1_000;
      mtimes[NEW] = 2_000;
    }
    const index = await buildWikiIndex({
      listTree: async () => Object.keys(files).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false, mtimeMs: mtimes[rel] })),
      readFile: async (rel: string) => files[rel] ?? '',
    });
    return render(
      <WikiPageShell
        page={index.byRel.get(QUESTION)!}
        title="久期是什么"
        header={<h1>久期是什么</h1>}
        index={index}
        names={buildNameIndex(index)}
        onOpenPage={vi.fn()}
        onOpenBook={vi.fn()}
        head={workspace => <div data-testid="ws-head"><button onClick={workspace.toggleMap}>地图</button></div>}
        left={openPeek => <button onClick={() => openPeek(CONCEPT)}>开概念</button>}
        onNewOutput={onNewOutput}
        onNewKnowledge={onNewKnowledge}
        body={() => <h2>笔记正文</h2>}
      />,
    );
  }

  it('标签末尾「+」：上面新建总结 / 概念 / 实体，下面按类分组列本主题的页面（带日期、开着的打勾），点了开 / 切过去不重复开', async () => {
    const onNewOutput = vi.fn();
    await renderTopic(true, onNewOutput);
    await act(async () => {});
    expect(pageTabTexts()).toEqual([]);
    const plus = screen.getByRole('button', { name: '新建或打开' });
    // 「+」在标签条上、在标签列表后面
    const strip = screen.getByRole('tablist', { name: '页面标签' });
    expect(strip.closest('[data-tab-strip]')?.contains(plus)).toBe(true);
    expect(strip.compareDocumentPosition(plus) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(plus.querySelector('svg')).toHaveClass('size-3');

    // 先从「+」开一篇
    fireEvent.click(plus);
    let menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: /新稿/ }));
    expect(pageTabTexts()).toEqual(['新稿']);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());

    fireEvent.click(plus);
    menu = await screen.findByRole('menu');
    expect(within(menu).getByText('总结')).toBeInTheDocument();
    const items = within(menu).getAllByRole('menuitem');
    expect(items.map(item => item.textContent?.replace(/\d+月\d+日$/, ''))).toEqual(['新建总结', '新建概念…', '新建实体…', '新稿', '旧稿']);
    expect(items[3]).toHaveAttribute('data-open');
    expect(items[4]).not.toHaveAttribute('data-open');
    fireEvent.click(items[4]);
    expect(pageTabTexts()).toEqual(['新稿', '旧稿']);
    expect(within(strip).getByRole('tab', { selected: true })).toHaveTextContent('旧稿');

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    fireEvent.click(plus);
    menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: /新稿/ }));
    expect(pageTabTexts()).toEqual(['新稿', '旧稿']);
    expect(within(strip).getByRole('tab', { selected: true })).toHaveTextContent('新稿');

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    fireEvent.click(plus);
    menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '新建总结' }));
    expect(onNewOutput).toHaveBeenCalledOnce();
    expect(onNewOutput.mock.lastCall?.[0]).toEqual(expect.objectContaining({ openPeek: expect.any(Function) }));
  });

  it('没有总结：「+」菜单里只有三项新建', async () => {
    await renderTopic(false, vi.fn());
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: '新建或打开' }));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map(item => item.textContent)).toEqual(['新建总结', '新建概念…', '新建实体…']);
    expect(within(menu).queryByText('总结')).toBeNull();
  });

  it('「+」→ 新建概念…：菜单原地换成起名框，回车按名字新建；名字被别的类型占用就拦住', async () => {
    const onNewKnowledge = vi.fn();
    await renderTopic(true, vi.fn(), onNewKnowledge);
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: '新建或打开' }));
    let menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '新建概念…' }));
    menu = await screen.findByRole('menu');
    const input = within(menu).getByRole('textbox', { name: '概念名称' });
    // 「新稿」已是一篇总结：拦住，回车不建
    fireEvent.change(input, { target: { value: '新稿' } });
    expect(menu).toHaveTextContent('换一个吧');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onNewKnowledge).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: ' 凸性 ' } });
    expect(menu).toHaveTextContent('回车新建概念');
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(onNewKnowledge).toHaveBeenCalledWith(expect.objectContaining({ openPeek: expect.any(Function) }), 'concept', '凸性');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
  });

  it('有总结、除主标签外没开标签：进主题不自动开总结，停在首页', async () => {
    await renderTopic(true);
    await act(async () => {});
    expect(pageTabTexts()).toEqual([]);
  });

  it('一篇总结都没有：不开标签，停在概览', async () => {
    await renderTopic(false);
    await act(async () => {});
    expect(pageTabTexts()).toEqual([]);
  });

  it('恢复出来的标签已经有了：不再另开总结', async () => {
    const view = await renderTopic(false);
    fireEvent.click(screen.getByRole('button', { name: '地图' }));
    fireEvent.click(screen.getByRole('button', { name: '开概念' }));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
    view.unmount();
    await renderTopic(true);
    await act(async () => {});
    expect(pageTabTexts()).toEqual(['某个概念']);
  });
});

describe('WikiPageShell · 大小窗口共享探索', () => {
  const original = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  });
  afterEach(() => { window.matchMedia = original; });

  it('从小窗放大再收回仍保留焦点与视口，普通地图home不随预览栏改变', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('聚焦地图概念'));
    fireEvent.click(screen.getByText('平移地图'));
    await act(async () => { fireEvent.click(screen.getByText('放大地图')); });
    expect(screen.getByTestId('expanded-map').getAttribute('data-focus')).toBe(`page:${CONCEPT}`);
    fireEvent.click(screen.getByText('收回地图'));
    const inline = screen.getByTestId('inline-map');
    expect(inline.getAttribute('data-panned')).toBe('true');
    expect(inline.getAttribute('data-focus')).toBe(`page:${CONCEPT}`);
    expect(inline.getAttribute('data-home')).toBe(`page:${CENTER}`);
  });

  it('从大图打开页面，图收回小窗且继续保留刚才探索', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('聚焦地图概念'));
    fireEvent.click(screen.getByText('平移地图'));
    await act(async () => { fireEvent.click(screen.getByText('放大地图')); });
    fireEvent.click(screen.getByText('从地图打开概念'));
    expect(screen.queryByTestId('expanded-map')).toBeNull();
    expect(document.querySelector(`[data-peek="${CONCEPT}"]`)).toBeTruthy();
    const inline = screen.getByTestId('inline-map');
    expect(inline.getAttribute('data-panned')).toBe('true');
    expect(inline.getAttribute('data-home')).toBe(`page:${CENTER}`);
    expect(inline.getAttribute('data-focus')).toBe(`page:${CONCEPT}`);
    expect(rail().className).toContain('w-[400px]');
  });

  it('从小图打开页面，标签开出来不丢地图实例', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('平移地图'));
    fireEvent.click(screen.getByText('从地图打开概念'));
    expect(screen.getByTestId('inline-map').getAttribute('data-panned')).toBe('true');
    expect(document.querySelector(`[data-peek="${CONCEPT}"]`)).toBeTruthy();
  });

  it('打开主页面回到主栏，不重复创建它的预览栏', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('从地图打开概念'));
    expect(document.querySelectorAll('[data-peek]')).toHaveLength(1);
    fireEvent.click(screen.getByText('从地图打开主页'));
    expect(document.querySelectorAll('[data-peek]')).toHaveLength(1);
    expect(document.querySelector(`[data-peek="${CENTER}"]`)).toBeNull();
  });

  it('切标签不重建地图，home 与探索状态都不动', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('开概念'));
    fireEvent.click(screen.getByText('开问题'));
    fireEvent.click(screen.getByText('聚焦地图概念'));
    fireEvent.click(screen.getByText('平移地图'));
    fireEvent.mouseDown(screen.getByRole('tab', { name: /某个概念/ }));
    expect(currentTab()).toHaveTextContent('某个概念');
    expect(screen.getByTestId('inline-map').getAttribute('data-home')).toBe(`page:${CENTER}`);
    expect(screen.getByTestId('inline-map').getAttribute('data-panned')).toBe('true');
  });

  it('大图Esc仅收回，小图与已开的标签都保留', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('开概念'));
    await act(async () => { fireEvent.click(screen.getByText('放大地图')); });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByTestId('inline-map')).toBeTruthy();
    expect(document.querySelector(`[data-peek="${CONCEPT}"]`)).toBeTruthy();
  });

  it('输出地图也常驻小窗，放大仍等待正文保存，收回后保留同一实例', async () => {
    let saved!: () => void;
    const beforeOpenMap = vi.fn(() => new Promise<void>(resolve => { saved = resolve; }));
    await renderShell({ citedRels: new Set(), citedBlocks: new Map(), onCite: vi.fn(), onBrowse: vi.fn() }, beforeOpenMap);
    expect(screen.getByTestId('inline-map')).toBeTruthy();
    fireEvent.click(screen.getByText('平移地图'));
    fireEvent.click(screen.getByText('放大地图'));
    expect(screen.queryByTestId('expanded-map')).toBeNull();
    await act(async () => { saved(); });
    expect(screen.getByTestId('expanded-map').getAttribute('data-home')).toBe(`page:${CENTER}`);
    fireEvent.click(screen.getByText('收回地图'));
    expect(screen.getByTestId('inline-map').getAttribute('data-panned')).toBe('true');
  });

  it('输出大图引用先收回DOM，再调用插入动作；右栏与普通页面一致', async () => {
    const onCite = vi.fn(() => {
      expect(screen.queryByTestId('expanded-map')).toBeNull();
      expect(screen.getByTestId('inline-map')).toBeTruthy();
    });
    await renderShell({ citedRels: new Set([CONCEPT]), citedBlocks: new Map(), onCite, onBrowse: vi.fn() });
    await act(async () => { fireEvent.click(screen.getByText('放大地图')); });
    fireEvent.click(screen.getByText('引用地图概念'));
    expect(onCite).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText('从地图打开概念'));
    expect(rail().className).toContain('w-[400px]');
    expect(screen.getByTestId('inline-map').getAttribute('data-home')).toBe(`page:${CENTER}`);
  });

});

describe('WikiPageShell · 标签拖动 · 分屏 · 右键菜单', () => {
  const original = window.matchMedia;
  let geometry: ReturnType<typeof vi.spyOn> | null = null;
  beforeEach(() => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  });
  afterEach(() => {
    window.matchMedia = original;
    geometry?.mockRestore();
    geometry = null;
  });

  /**
   * 命中判定读的是 getBoundingClientRect，jsdom 一律给 0，快照就全是空的。
   * 这里按 DOM 结构造一套确定几何：内容区 1000×600，各栏标签条平分宽度、高 36，标签一律 100 宽。
   */
  function stubGeometry() {
    const make = (left: number, right: number, top: number, bottom: number) => ({
      left, right, top, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}),
    } as DOMRect);
    geometry = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.tabDropzone !== undefined) return make(0, 1000, 0, 600);
      const strip = this.dataset.tabStrip !== undefined ? this : this.closest<HTMLElement>('[data-tab-strip]');
      if (!strip) return make(0, 0, 0, 0);
      const strips = [...document.querySelectorAll<HTMLElement>('[data-tab-strip]')];
      const paneWidth = 1000 / strips.length;
      const paneLeft = strips.indexOf(strip) * paneWidth;
      if (this === strip) return make(paneLeft, paneLeft + paneWidth, 0, 36);
      const position = [...strip.querySelectorAll<HTMLElement>('[data-tab-id]')].indexOf(this);
      if (position === -1) return make(0, 0, 0, 0);
      return make(paneLeft + position * 100, paneLeft + position * 100 + 100, 0, 36);
    }) as unknown as ReturnType<typeof vi.spyOn>;
  }

  /** 按下某个标签中点，把指针拖到 (x, y)；不松手，投放线还挂着 */
  function dragTo(tabName: RegExp | string, x: number, y: number) {
    const tab = screen.getByRole('tab', { name: tabName });
    const box = tab.getBoundingClientRect();
    fireEvent.pointerDown(tab, { button: 0, clientX: box.left + box.width / 2, clientY: 18 });
    fireEvent.pointerMove(window, { clientX: x, clientY: y });
  }

  /** 各栏标签条上的标签文字，按栏与标签顺序 */
  function tabsByPane(): string[][] {
    return screen.getAllByRole('tablist', { name: '页面标签' })
      .map(strip => [...strip.querySelectorAll<HTMLElement>('[data-tab-id]')].map(tab => tab.textContent ?? ''));
  }

  /** 在某个标签上右键，返回菜单项文字 */
  function openMenu(tabName: RegExp | string): HTMLElement[] {
    fireEvent.contextMenu(screen.getByRole('tab', { name: tabName }));
    return screen.getAllByRole('menuitem');
  }

  function clickMenuItem(tabName: RegExp | string, label: string) {
    openMenu(tabName);
    fireEvent.click(screen.getByRole('menuitem', { name: label }));
  }

  async function renderWithTabs() {
    const shell = await renderShell();
    fireEvent.click(screen.getByText('开概念'));
    fireEvent.click(screen.getByText('开问题'));
    fireEvent.click(screen.getByText('开实体'));
    return shell;
  }

  it('右键菜单七项齐全，主题标签只剩复制页面链接能用', async () => {
    await renderWithTabs();
    // 「在本页打开」原先长在卡片栏头上，栏头撤掉后只剩这一个入口
    expect(openMenu(/某个概念/).map(item => item.textContent)).toEqual([
      '关闭', '关闭其他', '关闭右侧标签', '钉住', '在右侧分屏打开', '在本页打开', '复制页面链接',
    ]);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

    const main = openMenu(/文章/);
    const disabled = main.filter(item => item.getAttribute('data-disabled') !== null).map(item => item.textContent);
    // 主题标签本来就钉着，那一项显示「取消钉住」但点不动；它自己就是本页，也没有「在本页打开」
    expect(disabled).toEqual(['关闭', '取消钉住', '在右侧分屏打开', '在本页打开']);
  });

  it('右键菜单开着按 Esc：只收起菜单，标签一个不少', async () => {
    await renderWithTabs();
    const before = tabsByPane();
    openMenu(/某个概念/);
    // 标签右键菜单是 Base UI：它在 document 冒泡阶段拿 Esc 关自己并截断传播，工作区收不到这一次
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryAllByRole('menuitem')).toHaveLength(0));
    expect(tabsByPane()).toEqual(before);
  });

  it('「在本页打开」整页跳到那一页，卡片里不再有栏头按钮', async () => {
    const { onOpenPage } = await renderWithTabs();
    clickMenuItem(/某个概念/, '在本页打开');
    expect(onOpenPage).toHaveBeenCalledWith(CONCEPT);
    // 标签之外不该再冒出第二个「在本页打开」「固定」入口
    expect(screen.queryByRole('button', { name: '在本页打开' })).toBeNull();
    expect(screen.queryByRole('button', { name: '固定' })).toBeNull();
  });

  it('关闭 / 关闭其他 / 关闭右侧标签 各自生效', async () => {
    await renderWithTabs();
    clickMenuItem(/久期是什么/, '关闭右侧标签');
    expect(tabsByPane()).toEqual([['文章', '某个概念', '久期是什么']]);

    clickMenuItem(/某个概念/, '关闭');
    expect(tabsByPane()).toEqual([['文章', '久期是什么']]);

    fireEvent.click(screen.getByText('开实体'));
    clickMenuItem(/某个人/, '关闭其他');
    expect(tabsByPane()).toEqual([['文章', '某个人']]);
    expect(currentTab()).toHaveTextContent('某个人');
  });

  it('钉住把标签挪到主题标签之后，取消钉住落回未钉住区最前', async () => {
    await renderWithTabs();
    clickMenuItem(/某个人/, '钉住');
    expect(tabsByPane()).toEqual([['文章', '某个人', '某个概念', '久期是什么']]);
    // 钉住的标签没有 ✕，只有钉子
    expect(screen.queryByRole('button', { name: '关闭 某个人' })).toBeNull();

    // 再钉一个：排在已钉住的后面；取消钉住则落到未钉住区最前
    clickMenuItem(/某个概念/, '钉住');
    expect(tabsByPane()).toEqual([['文章', '某个人', '某个概念', '久期是什么']]);
    clickMenuItem(/某个人/, '取消钉住');
    expect(tabsByPane()).toEqual([['文章', '某个概念', '某个人', '久期是什么']]);
  });

  it('复制页面链接把 [[标题]] 写进剪贴板', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      await renderWithTabs();
      clickMenuItem(/某个概念/, '复制页面链接');
      expect(writeText).toHaveBeenCalledWith('[[某个概念]]');
    } finally {
      if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
      else Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('右键「在右侧分屏打开」分出第二栏，之后这一项变成「移到另一栏」', async () => {
    await renderWithTabs();
    clickMenuItem(/某个概念/, '在右侧分屏打开');
    expect(tabsByPane()).toEqual([['文章', '久期是什么', '某个人'], ['某个概念']]);

    clickMenuItem(/某个人/, '移到另一栏');
    expect(tabsByPane()).toEqual([['文章', '久期是什么'], ['某个概念', '某个人']]);
  });

  it('拖标签跨过邻居后换位：拖动中让位、松手才真正重排', async () => {
    await renderWithTabs();
    stubGeometry();
    // 某个概念（第 2 格）拖过 某个人（第 4 格）的中点
    dragTo(/某个概念/, 360, 18);
    const dragged = screen.getByRole('tab', { name: /某个概念/ });
    expect(dragged.style.transform).toBe('translateX(210px)');
    // 被跨过的两个整体左让一个标签宽，让位带过渡
    const question = screen.getByRole('tab', { name: /久期是什么/ });
    expect(question.style.transform).toBe('translateX(-100px)');
    expect(question.style.transition).toBe('transform 150ms ease');
    // 拖动中不动状态：顺序还是原来的
    expect(tabsByPane()).toEqual([['文章', '某个概念', '久期是什么', '某个人']]);

    fireEvent.pointerUp(window, { clientX: 360, clientY: 18 });
    expect(tabsByPane()).toEqual([['文章', '久期是什么', '某个人', '某个概念']]);
    expect(screen.getByRole('tab', { name: /某个概念/ }).style.transform).toBe('');
  });

  it('主题标签拖不动', async () => {
    await renderWithTabs();
    stubGeometry();
    dragTo(/文章/, 360, 18);
    expect(screen.getByRole('tab', { name: /文章/ }).style.transform).toBe('');
    fireEvent.pointerUp(window, { clientX: 360, clientY: 18 });
    expect(tabsByPane()).toEqual([['文章', '某个概念', '久期是什么', '某个人']]);
  });

  it('拖到内容区右缘出投放线，松手分成两栏；关闭此栏回单栏', async () => {
    await renderWithTabs();
    stubGeometry();
    dragTo(/久期是什么/, 950, 300);
    expect(document.querySelector('[data-drop-edge="right"]')).toBeInTheDocument();
    expect(document.querySelector('[data-drop-edge="left"]')).toBeNull();

    fireEvent.pointerUp(window, { clientX: 950, clientY: 300 });
    expect(document.querySelector('[data-drop-edge]')).toBeNull();
    expect(tabsByPane()).toEqual([['文章', '某个概念', '某个人'], ['久期是什么']]);
    // 分屏后右栏降级为 text 档
    expect(rail().className).not.toContain('w-[400px]');

    const closePane = screen.getAllByRole('button', { name: '关闭此栏' });
    expect(closePane).toHaveLength(2);
    fireEvent.click(closePane[1]);
    expect(tabsByPane()).toEqual([['文章', '某个概念', '某个人']]);
    expect(screen.queryByRole('button', { name: '关闭此栏' })).toBeNull();
  });

  it('拖到左缘：新栏在最左，主题标签那栏整体让到右边', async () => {
    await renderWithTabs();
    stubGeometry();
    dragTo(/某个人/, 40, 300);
    expect(document.querySelector('[data-drop-edge="left"]')).toBeInTheDocument();
    fireEvent.pointerUp(window, { clientX: 40, clientY: 300 });
    expect(tabsByPane()).toEqual([['某个人'], ['文章', '某个概念', '久期是什么']]);
  });

  it('分屏后把标签拖到另一栏的标签条上 = 移过去', async () => {
    await renderWithTabs();
    clickMenuItem(/某个人/, '在右侧分屏打开');
    stubGeometry();
    // 左栏的 久期是什么 拖到右栏标签条上 某个人 的右边
    dragTo(/久期是什么/, 620, 18);
    fireEvent.pointerUp(window, { clientX: 620, clientY: 18 });
    expect(tabsByPane()).toEqual([['文章', '某个概念'], ['某个人', '久期是什么']]);
  });
});

describe('WikiPageShell · 键盘与持久化', () => {
  const wide = (matches: boolean) => {
    window.matchMedia = vi.fn().mockReturnValue({
      matches,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }) as unknown as typeof window.matchMedia;
  };

  const original = window.matchMedia;
  beforeEach(() => wide(true));
  afterEach(() => { window.matchMedia = original; });

  /** 标签条上的标签文字，按顺序 */
  function tabTexts(): string[] {
    return screen.getAllByRole('tab').map(tab => tab.textContent ?? '');
  }

  async function renderWithTabs() {
    await renderShell();
    fireEvent.click(screen.getByText('开概念'));
    fireEvent.click(screen.getByText('开问题'));
    fireEvent.click(screen.getByText('开实体'));
  }

  it('⌘W 关掉聚焦栏当前标签，钉住的（含主题标签）按不动', async () => {
    await renderWithTabs();
    fireEvent.keyDown(window, { key: 'w', metaKey: true });
    expect(tabTexts()).toEqual(['文章', '某个概念', '久期是什么']);

    // 关到只剩主题标签，再按就没反应了
    fireEvent.keyDown(window, { key: 'w', metaKey: true });
    fireEvent.keyDown(window, { key: 'w', metaKey: true });
    expect(tabTexts()).toEqual(['文章']);
    fireEvent.keyDown(window, { key: 'w', metaKey: true });
    expect(tabTexts()).toEqual(['文章']);
  });

  it('⌘⇧T 按关闭的倒序把标签恢复回来', async () => {
    await renderWithTabs();
    fireEvent.keyDown(window, { key: 'w', metaKey: true });
    fireEvent.keyDown(window, { key: 'w', metaKey: true });
    expect(tabTexts()).toEqual(['文章', '某个概念']);

    fireEvent.keyDown(window, { key: 'T', metaKey: true, shiftKey: true });
    expect(tabTexts()).toEqual(['文章', '某个概念', '久期是什么']);
    fireEvent.keyDown(window, { key: 'T', metaKey: true, shiftKey: true });
    expect(currentTab()).toHaveTextContent('某个人');
  });

  it('⌘1…9 跳到第 n 个标签，⌘9 恒是最后一个，编辑器里照样生效', async () => {
    await renderWithTabs();
    fireEvent.keyDown(window, { key: '1', metaKey: true });
    expect(currentTab()).toHaveTextContent('文章');
    fireEvent.keyDown(window, { key: '3', metaKey: true });
    expect(currentTab()).toHaveTextContent('久期是什么');
    fireEvent.keyDown(window, { key: '9', metaKey: true });
    expect(currentTab()).toHaveTextContent('某个人');
    // 没那么多标签：什么也不发生
    fireEvent.keyDown(window, { key: '8', metaKey: true });
    expect(currentTab()).toHaveTextContent('某个人');

    // 带 ⌘ 的组合在正文（contenteditable）里也要生效，浏览器就是这样
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    document.body.appendChild(editable);
    fireEvent.keyDown(editable, { key: '2', metaKey: true });
    expect(currentTab()).toHaveTextContent('某个概念');
    // 光杆 Esc 相反：让给编辑器自己的菜单，不关标签
    fireEvent.keyDown(editable, { key: 'Escape' });
    expect(tabTexts()).toHaveLength(4);
    editable.remove();
  });

  it('标签与分屏形状按主题存盘，重开同一主题恢复回来', async () => {
    await renderWithTabs();
    fireEvent.keyDown(window, { key: '2', metaKey: true });
    // 写盘是 debounce 300ms 的
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
    expect(localStorage.getItem(`pageTabs:${CENTER}`)).toContain(CONCEPT);

    cleanup();
    await renderShell();
    expect(tabTexts()).toEqual(['文章', '某个概念', '久期是什么', '某个人']);
    expect(currentTab()).toHaveTextContent('某个概念');
  });

  it('恢复时把已经删掉的页面筛掉', async () => {
    await renderWithTabs();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 350)); });
    cleanup();

    // 索引里没有「某个人」了：那条标签不该被恢复出来
    const index = await buildWikiIndex(memoryPorts({ [CENTER]: FILES[CENTER], [CONCEPT]: FILES[CONCEPT], [QUESTION]: FILES[QUESTION] }));
    render(
      <WikiPageShell
        page={index.byRel.get(CENTER)!}
        title="文章"
        header={null}
        index={index}
        names={buildNameIndex(index)}
        onOpenPage={vi.fn()}
        onOpenBook={vi.fn()}
        body={() => <div>正文</div>}
      />,
    );
    expect(tabTexts()).toEqual(['文章', '某个概念', '久期是什么']);
  });
});
