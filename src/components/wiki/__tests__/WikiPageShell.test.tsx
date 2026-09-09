import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent } from '@testing-library/react';
import { useEffect } from 'react';
import type { KnowledgeMapProps, OutputMapContext } from '../KnowledgeMap';

import { WikiPageShell } from '@/components/wiki/WikiPageShell';
import { buildNameIndex } from '@/services/wiki/pageView';
import { buildWikiIndex, type WikiIndex, type WikiIndexPorts, type WikiPage } from '@/services/wiki/wikiIndex';
import type { WikiEntry } from '@/services/wiki/wikiService';
import { buildRelationMap } from '@/services/wiki/relationMap';
import { migrateTopicMarkdown } from '@/services/wiki/topicDocument';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { useTopicDraftIndex } from '../useTopicDraftIndex';
import { TopicMaterialsRail } from '../TopicMaterialsRail';

vi.mock('@/stores/bookStore', () => ({
  useBookStore: (selector: (state: { books: [] }) => unknown) => selector({ books: [] }),
}));

vi.mock('@/components/wiki/useRelationMap', () => ({
  useRelationMap: (index: WikiIndex) => ({ root: '/wiki', graph: buildRelationMap(index, []), loading: false, error: null, canPrune: true }),
}));

// Capture the same component's exploration state while its portal changes target.
vi.mock('@/components/wiki/KnowledgeMap', async () => {
  const { useEffect, useState } = await import('react');
  const { createPortal } = await import('react-dom');
  return {
    KnowledgeMap: ({ centerId, embedded, container, homeRequest, onExpand, onClose, onOpenPage, output, scope }: KnowledgeMapProps) => {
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
        <div data-testid={embedded ? 'inline-map' : 'expanded-map'} data-scope={JSON.stringify(scope ? [...scope] : [])} data-knowledge-map={embedded ? undefined : 'true'} data-home={centerId} data-focus={focus} data-panned={panned}>
          <button onClick={() => setFocus('page:concepts/某个概念.md')}>聚焦地图概念</button>
          <button onClick={() => setPanned(true)}>平移地图</button>
          <button onClick={() => onOpenPage('concepts/某个概念.md')}>从地图打开概念</button>
          <button onClick={() => onOpenPage(centerId.slice(5))}>从地图打开主页</button>
          {output && <button onClick={() => output.onCite({ rel: CONCEPT, title: '某个概念' } as WikiPage)}>引用地图概念</button>}
          <button onClick={embedded ? onExpand : onClose}>{embedded ? '放大地图' : '收回地图'}</button>
        </div>, embedded ? container! : document.body,
      );
    },
  };
});

// 预览栏整栏是可写编辑器（读盘、自动保存）：这些用例只关心右栏怎么跟着栏走，桩成一个空壳
vi.mock('@/components/wiki/PeekColumn', () => ({
  PeekColumn: ({ rel, onFocusIn, onClose }: {
    rel: string; onFocusIn?: () => void; onClose: () => void;
  }) => (
    <div data-peek={rel} onMouseDown={onFocusIn}>
      <button onClick={onClose}>关掉 {rel}</button>
    </div>
  ),
}));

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
const FILES: Record<string, string> = {
  [CENTER]: '正文引了 [[某个概念]]。',
  [CONCEPT]: '---\n---\n\n内容\n',
  [QUESTION]: '---\nstatus: 未解答\n---\n\n问题正文\n',
  [ENTITY]: '---\n---\n\n某个人\n',
};

async function renderShell(outputMap?: OutputMapContext, beforeOpenMap?: () => Promise<void>) {
  const index: WikiIndex = await buildWikiIndex(memoryPorts(FILES));
  render(
    <WikiPageShell
      page={index.byRel.get(CENTER)!}
      title="文章"
      header={null}
      index={index}
      names={buildNameIndex(index)}
      onOpenPage={vi.fn()}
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
}

/** 右栏那个 aside（三档都带 border-l） */
function rail(): HTMLElement {
  return document.querySelector('aside.border-l') as HTMLElement;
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

describe('WikiPageShell · 右栏按栏数降级', () => {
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

  it('窄屏目录仍与正文并排，不放回资料区或变为浮层', async () => {
    wide(false);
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
        left={() => <div data-testid="materials">主题资料</div>}
        body={() => <h2>学习目标</h2>}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '目录' }));
    const outline = screen.getByRole('navigation', { name: '文档目录' });
    const card = screen.getByRole('heading', { name: '学习目标' }).closest('[data-slot=card]');
    expect(outline.closest('aside')?.parentElement).toBe(card?.parentElement);
    expect(screen.getByTestId('materials').parentElement?.contains(outline)).toBe(false);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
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
        left={openPeek => <button onClick={() => openPeek(CONCEPT)}>预览资料</button>}
        body={() => <Editor />}
      />,
    );

    const editor = screen.getByRole('textbox', { name: '主题正文' });
    fireEvent.change(editor, { target: { value: '尚未保存的草稿' } });
    const toggle = screen.getByRole('button', { name: '目录' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('navigation', { name: '文档目录' })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const outline = screen.getByRole('navigation', { name: '文档目录' });
    const card = editor.closest('[data-slot=card]');
    expect(outline.closest('aside')?.parentElement).toBe(card?.parentElement);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '主题正文' })).toBe(editor);
    fireEvent.click(screen.getByRole('button', { name: '预览资料' }));
    expect(document.querySelector(`[data-peek="${CONCEPT}"]`)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '主题正文' })).toBe(editor);
    expect(editor).toHaveValue('尚未保存的草稿');
    fireEvent.click(toggle);
    expect(screen.queryByRole('navigation', { name: '文档目录' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '主题正文' })).toBe(editor);
    fireEvent.click(screen.getByRole('button', { name: `关掉 ${CONCEPT}` }));
    expect(document.querySelector(`[data-peek="${CONCEPT}"]`)).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: '主题正文' })).toBe(editor);
    expect(editor).toHaveValue('尚未保存的草稿');
    fireEvent.click(screen.getByRole('tab', { name: '关系' }));
    fireEvent.click(screen.getByRole('button', { name: '收起资料与关系' }));
    expect(screen.getByRole('textbox', { name: '主题正文' })).toBe(editor);
    expect(editor).toHaveValue('尚未保存的草稿');
    fireEvent.click(screen.getByRole('button', { name: '展开资料与关系' }));
    fireEvent.click(screen.getByRole('tab', { name: '资料' }));
    expect(screen.getByRole('textbox', { name: '主题正文' })).toBe(editor);
    expect(editor).toHaveValue('尚未保存的草稿');
    expect(mounted).toHaveBeenCalledOnce();
    expect(unmounted).not.toHaveBeenCalled();
  });

  it('开一栏：右栏缩成文字栏，图收进按钮；Esc 只收悬浮层，不连带关栏', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('开概念'));
    expect(screen.queryByTestId('inline-map')).toBeNull();

    fireEvent.click(screen.getByText('局部关系图'));
    expect(screen.getByTestId('inline-map')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('inline-map')).toBeNull();
    // 栏还在：那一下 Esc 被悬浮层拦住了
    expect(document.querySelectorAll('[data-peek]')).toHaveLength(1);
  });

  it('开两栏：右栏缩成 48 的图标轨', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('开概念'));
    fireEvent.click(screen.getByText('开问题'));
    expect(screen.getByRole('button', { name: '局部关系图' })).toBeTruthy();
    expect(rail().className).toContain('w-12');
  });

  it('右栏跟着聚焦栏走：点哪一栏讲哪一页，那一栏关掉就退回主页', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('开概念'));
    fireEvent.click(screen.getByText('开问题'));
    fireEvent.click(screen.getByText('开实体'));
    // 后开的那一栏就是聚焦栏
    expect(screen.getByTitle('某个人')).toBeTruthy();

    fireEvent.mouseDown(document.querySelector(`[data-peek="${CONCEPT}"]`)!);
    expect(screen.getByTitle('某个概念')).toBeTruthy();

    // 聚焦栏被关掉：右栏不接着讲一个已经不在的页，退回主栏
    fireEvent.click(screen.getByText(`关掉 ${CONCEPT}`));
    expect(screen.getByTitle('文章')).toBeTruthy();
  });

  it('主题资料回调透传当前预览 rel，切换和关闭预览会持续更新', async () => {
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

    expect(screen.getByTestId('focused-material')).toHaveTextContent('主栏');
    fireEvent.click(screen.getByRole('button', { name: '切换概念' }));
    expect(screen.getByTestId('focused-material')).toHaveTextContent(CONCEPT);
    fireEvent.click(screen.getByRole('button', { name: '切换实体' }));
    expect(screen.getByTestId('focused-material')).toHaveTextContent(ENTITY);
    fireEvent.click(screen.getByRole('button', { name: `关掉 ${ENTITY}` }));
    expect(screen.getByTestId('focused-material')).toHaveTextContent('主栏');
  });

});


describe('WikiPageShell · 主题资料与关系面板', () => {
  const original = window.matchMedia;
  beforeEach(() => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() });
  });
  afterEach(() => { window.matchMedia = original; });

  it.each(['questions/agent 学习.md', '输出/agent 学习.md'])('原生正文链接 %s 后资料栏与图谱立即显示，撤销后移除', async target => {
    const rel = 'questions/harness层是智能的一部分还是临时脚手架.md';
    const source = 'sources/lilian-weng-harness-engineering-2026.md';
    const baseline = serializeNativeTopic(migrateTopicMarkdown(`[[${source}]]`));
    const index = await buildWikiIndex(memoryPorts({ [rel]: baseline, [source]: '来源', [target]: '学习笔记' }));
    function DraftTopic({ text }: { text: string }) {
      const live = useTopicDraftIndex(index, rel, text);
      const page = live.byRel.get(rel)!;
      return <WikiPageShell
        page={page} title={page.title} header={<h1>{page.title}</h1>} index={live} names={buildNameIndex(live)}
        onOpenPage={vi.fn()} onOpenBook={vi.fn()} body={() => null}
        left={onOpenPage => <TopicMaterialsRail page={page} index={live} onOpenPage={onOpenPage} onOpenBook={vi.fn()} onChangeBookIds={vi.fn()} />}
      />;
    }
    const view = render(<DraftTopic text={baseline} />);
    expect(screen.getByLabelText('1 项资料')).toBeInTheDocument();
    const linked = serializeNativeTopic(migrateTopicMarkdown(`[[${source}]]\n\n[[agent 学习]]`));
    view.rerender(<DraftTopic text={linked} />);
    expect(screen.getByRole('button', { name: '预览：agent 学习' })).toBeInTheDocument();
    expect(screen.getByLabelText('2 项资料')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '关系' }));
    expect(JSON.parse(screen.getByTestId('inline-map').dataset.scope!)).toContain(`page:${target}`);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '放大地图' })); });
    expect(JSON.parse(screen.getByTestId('expanded-map').dataset.scope!)).toContain(`page:${target}`);
    fireEvent.click(screen.getByRole('button', { name: '收回地图' }));
    view.rerender(<DraftTopic text={baseline} />);
    expect(JSON.parse(screen.getByTestId('inline-map').dataset.scope!)).not.toContain(`page:${target}`);
    fireEvent.click(screen.getByRole('tab', { name: '资料' }));
    expect(screen.queryByRole('button', { name: '预览：agent 学习' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('1 项资料')).toBeInTheDocument();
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
      left={openPeek => <button onClick={() => openPeek(CONCEPT)}>预览资料</button>}
      aside={<p>主题元信息</p>}
      body={() => <textarea aria-label="主题正文" defaultValue="初始正文" />}
    />);
    return { onOpenPage };
  }

  it('默认资料视图无右栏，切换及收起后保留地图探索和主题 home', async () => {
    await renderTopic();
    expect(rail()).toBeNull();
    expect(screen.getByRole('tab', { name: '资料' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByTestId('inline-map')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '关系' }));
    expect(screen.getByText('主题元信息')).toBeVisible();
    fireEvent.click(screen.getByText('聚焦地图概念'));
    fireEvent.click(screen.getByText('平移地图'));
    fireEvent.click(screen.getByRole('tab', { name: '资料' }));
    expect(screen.queryByTestId('inline-map')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: '关系' }));
    fireEvent.click(screen.getByRole('button', { name: '收起资料与关系' }));
    expect(screen.queryByTestId('inline-map')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '展开资料与关系' }));
    const inline = screen.getByTestId('inline-map');
    expect(inline).toHaveAttribute('data-focus', `page:${CONCEPT}`);
    expect(inline).toHaveAttribute('data-panned', 'true');
    expect(inline).toHaveAttribute('data-home', `page:${QUESTION}`);
    expect(screen.getAllByTestId('inline-map')).toHaveLength(1);
  });

  it('大图打开预览后回到关系视图，元信息跟随预览且地图探索不重置', async () => {
    await renderTopic();
    fireEvent.click(screen.getByRole('tab', { name: '关系' }));
    fireEvent.click(screen.getByText('聚焦地图概念'));
    fireEvent.click(screen.getByText('平移地图'));
    await act(async () => { fireEvent.click(screen.getByText('放大地图')); });
    fireEvent.click(screen.getByText('从地图打开概念'));
    expect(screen.queryByTestId('expanded-map')).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '关系' })).toHaveAttribute('aria-selected', 'true');
    expect(document.querySelector(`[data-peek="${CONCEPT}"]`)).toBeInTheDocument();
    expect(screen.queryByText('主题元信息')).not.toBeInTheDocument();
    expect(screen.getByTestId('inline-map')).toHaveAttribute('data-focus', `page:${CONCEPT}`);
    expect(screen.getByTestId('inline-map')).toHaveAttribute('data-panned', 'true');
    expect(rail()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: `关掉 ${CONCEPT}` }));
    expect(screen.getByText('主题元信息')).toBeVisible();
  });

  it('窄屏同样只有可见关系槽，收起展开保留草稿且资料直接导航', async () => {
    window.matchMedia = vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
    const { onOpenPage } = await renderTopic();
    const editor = screen.getByRole('textbox', { name: '主题正文' });
    fireEvent.change(editor, { target: { value: '窄屏草稿' } });
    expect(screen.queryByTestId('inline-map')).not.toBeInTheDocument();
    expect(screen.getAllByRole('complementary')).toHaveLength(1);
    fireEvent.click(screen.getByRole('tab', { name: '关系' }));
    expect(screen.getAllByTestId('inline-map')).toHaveLength(1);
    fireEvent.click(screen.getByText('平移地图'));
    fireEvent.click(screen.getByRole('button', { name: '收起资料与关系' }));
    expect(screen.queryByTestId('inline-map')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '展开资料与关系' }));
    expect(screen.getByTestId('inline-map')).toHaveAttribute('data-panned', 'true');
    expect(screen.getByRole('textbox', { name: '主题正文' })).toBe(editor);
    expect(editor).toHaveValue('窄屏草稿');
    fireEvent.click(screen.getByRole('tab', { name: '资料' }));
    fireEvent.click(screen.getByRole('button', { name: '预览资料' }));
    expect(onOpenPage).toHaveBeenCalledWith(CONCEPT);
    expect(document.querySelector('[data-peek]')).not.toBeInTheDocument();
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

  it('从大图打开预览，图收回侧边弹层且继续保留刚才探索', async () => {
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
    expect(rail().className).toContain('w-[240px]');
  });

  it('从小图打开预览，full到text结构变化不丢地图实例', async () => {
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

  it('右栏元信息跟焦点走，侧边图标重新打开才让地图回到主页面', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('开概念'));
    fireEvent.click(screen.getByText('开问题'));
    fireEvent.click(screen.getByRole('button', { name: '局部关系图' }));
    fireEvent.click(screen.getByText('聚焦地图概念'));
    fireEvent.click(screen.getByText('平移地图'));
    fireEvent.mouseDown(document.querySelector(`[data-peek="${CONCEPT}"]`)!);
    expect(screen.getByTitle('某个概念')).toBeTruthy();
    expect(screen.getByTestId('inline-map').getAttribute('data-home')).toBe(`page:${CENTER}`);
    expect(screen.getByTestId('inline-map').getAttribute('data-panned')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    fireEvent.click(screen.getByRole('button', { name: '局部关系图' }));
    expect(screen.getByTestId('inline-map').getAttribute('data-focus')).toBe(`page:${CENTER}`);
    expect(screen.getByTestId('inline-map').getAttribute('data-panned')).toBe('false');
  });

  it('大图Esc仅收回，下面的小图弹层与预览保留', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('开概念'));
    fireEvent.click(screen.getByRole('button', { name: '局部关系图' }));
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

  it('输出大图引用先收回DOM，再调用插入动作；预览降档与普通页面一致', async () => {
    const onCite = vi.fn(() => {
      expect(screen.queryByTestId('expanded-map')).toBeNull();
      expect(screen.getByTestId('inline-map')).toBeTruthy();
    });
    await renderShell({ citedRels: new Set([CONCEPT]), citedBlocks: new Map(), onCite, onBrowse: vi.fn() });
    await act(async () => { fireEvent.click(screen.getByText('放大地图')); });
    fireEvent.click(screen.getByText('引用地图概念'));
    expect(onCite).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByText('从地图打开概念'));
    expect(rail().className).toContain('w-[240px]');
    expect(screen.getByTestId('inline-map').getAttribute('data-home')).toBe(`page:${CENTER}`);
  });

});
