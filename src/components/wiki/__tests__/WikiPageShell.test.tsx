import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

import { WikiPageShell } from '@/components/wiki/WikiPageShell';
import { buildNameIndex } from '@/services/wiki/pageView';
import { buildWikiIndex, type WikiIndex, type WikiIndexPorts } from '@/services/wiki/wikiIndex';
import type { WikiEntry } from '@/services/wiki/wikiService';

// 关系图会查书名（Tauri）：这里只关心右栏出的是谁，桩掉即可
vi.mock('@/services/bookService', () => ({ getBookDigests: vi.fn().mockResolvedValue([]) }));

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

async function renderShell(sidebar?: () => React.ReactNode) {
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
      sidebar={sidebar}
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
    expect(screen.getByTestId('relation-graph-edges')).toBeTruthy();
  });

  it('给了 sidebar 就整个换掉右栏，关系图不出', async () => {
    await renderShell(() => <div>线索面板</div>);
    expect(screen.queryByTestId('relation-graph-edges')).toBeNull();
    expect(screen.getByText('线索面板')).toBeTruthy();
  });

  it('宽屏（多栏那套版面）同样替换', async () => {
    wide(true);
    await renderShell(() => <div>线索面板</div>);
    expect(screen.queryByTestId('relation-graph-edges')).toBeNull();
    expect(screen.getByText('线索面板')).toBeTruthy();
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
    expect(screen.getByTestId('relation-graph-edges')).toBeTruthy();
  });

  it('开一栏：右栏缩成文字栏，图收进按钮；Esc 只收悬浮层，不连带关栏', async () => {
    await renderShell();
    fireEvent.click(screen.getByText('开概念'));
    expect(screen.queryByTestId('relation-graph-edges')).toBeNull();

    fireEvent.click(screen.getByText('局部关系图'));
    expect(screen.getByTestId('relation-graph-edges')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('relation-graph-edges')).toBeNull();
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

  it('线索面板没有文字栏这一档：开一栏就直接进图标轨，点开还是整块面板', async () => {
    await renderShell(() => <div>线索面板</div>);
    fireEvent.click(screen.getByText('开概念'));
    expect(screen.queryByText('线索面板')).toBeNull();
    expect(rail().className).toContain('w-12');

    fireEvent.click(screen.getByRole('button', { name: '线索面板' }));
    expect(screen.getByText('线索面板')).toBeTruthy();
  });
});
