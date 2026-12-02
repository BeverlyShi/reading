/**
 * 阅读器视图：不沉浸、不往全局顶栏投任何东西；正文上方没有文档头横条，也没有资料信息条。
 * 文章 / EPUB 的笔记、目录、阅读设置是阅读区右上角浮着的图标；PDF 什么也不出。设置面板受控，入口是右上角图标。
 * 视图层用假 vm 测，EPUB 阅读区与 PDF / 文章渲染器一律 mock。Esc 链的用例在 hooks/__tests__/ReaderHooks.test.ts。
 */

import { createRef, forwardRef } from 'react';
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import type { ReaderViewModel } from '../viewTypes';

vi.mock('@/pages/ReaderPage/components/EpubReaderArea', () => ({
  EpubReaderArea: () => <div data-testid="epub-area" />,
}));
vi.mock('@/pages/ReaderPage/components/SelectionOverlay', () => ({ SelectionOverlay: () => null }));
vi.mock('@/components/ArticleReader', () => ({
  ArticleReader: forwardRef<unknown, object>((_props, _ref) => <div data-testid="article" />),
}));
vi.mock('@/components/PdfReader', () => ({
  PdfReader: forwardRef<unknown, object>((_props, _ref) => <div data-testid="pdf" />),
}));
// 文档头的样式常量与 DocCard 同源，DocCard 连着书库 store（→ 解析器 → pdfjs，jsdom 里加载不了），桩掉
vi.mock('@/stores/bookStore', () => ({ useBookStore: (selector: (state: { books: [] }) => unknown) => selector({ books: [] }) }));
vi.mock('@/components/PlainTextReader', () => ({ PlainTextReader: () => <div data-testid="plain" /> }));

import { useReaderChrome } from '../hooks/useReaderChrome';
import { EpubReaderView } from '../components/EpubReaderView';
import { NonEpubReaderView } from '../components/NonEpubReaderView';
import { bookInfoSubtitle } from '@/components/materials/BookInfoBar';

const TITLE = '一本很长很长的书';

function makeVm(format: 'epub' | 'pdf' | 'article', overrides: Partial<ReaderViewModel> = {}): ReaderViewModel {
  return {
    book: { id: 'b1', title: TITLE, author: '某作者', format, sourceUrl: 'https://www.example.com/post', createdAt: new Date(2026, 8, 3).getTime(), toc: [] },
    bookId: 'b1',
    bookMissing: false,
    embedded: { onToggleFocus: vi.fn() },
    themeBg: '#ffffff',
    themeFg: '#222222',
    immersive: false,
    bubble: { showActionBar: false, visible: false },
    closeBubble: vi.fn(),
    tocOpen: false,
    setTocOpen: vi.fn(),
    settingsOpen: false,
    setSettingsOpen: vi.fn(),
    activeHref: null,
    displayToAnchor: vi.fn(),
    contentAreaRef: createRef(),
    glassIconStyle: {},
    readerSettings: { fontFamily: 'serif', fontSize: 18 },
    updateSettings: vi.fn(),
    nonEpubReaderRef: createRef(),
    nonEpubProgress: 0,
    nonEpubCurPage: 1,
    handleNonEpubProgress: vi.fn(),
    handleSelected: vi.fn(),
    highlights: { supported: true, highlights: [], card: null, panelOpen: false, setPanelOpen: vi.fn() },
    ...overrides,
  } as unknown as ReaderViewModel;
}

let slot: HTMLDivElement;

beforeEach(() => {
  slot = document.createElement('div');
  document.body.appendChild(slot);
  useAppTopBarStore.setState({ readerFocus: false, actionsSlot: slot });
});

describe('useReaderChrome 沉浸开关', () => {
  it('关掉沉浸：点正文中间切换、直接打开都无效', () => {
    const { result } = renderHook(() => useReaderChrome({ immersiveEnabled: false }));
    act(() => result.current.toggleImmersive());
    expect(result.current.immersive).toBe(false);
    act(() => result.current.setImmersive(true));
    expect(result.current.immersive).toBe(false);
  });
});

/** 有几处高亮的书：右上角才出「笔记 N」 */
const withHighlights = (count: number, setPanelOpen = vi.fn()) => ({
  supported: true,
  highlights: Array.from({ length: count }, (_, i) => ({ id: `h${i}`, rel: 'x.md', position: 'para:0', paragraphs: ['甲'], color: 'yellow', note: '' })),
  card: null,
  panelOpen: false,
  setPanelOpen,
}) as unknown as ReaderViewModel['highlights'];

const docHead = () => document.querySelector('[data-reader-doc-head]');
const toolbar = () => within(screen.getByRole('toolbar', { name: '阅读工具' }));

describe('EpubReaderView', () => {
  it('没有文档头横条、没有信息条；阅读区右上角浮着目录 / 设置两枚图标，没有专注，不往全局顶栏投东西', () => {
    render(<EpubReaderView vm={makeVm('epub')} />);
    expect(docHead()).toBeNull();
    expect(screen.queryByText('某作者 · EPUB')).toBeNull();
    expect(document.querySelector('[data-book-info]')).toBeNull();
    const tools = screen.getByRole('toolbar', { name: '阅读工具' });
    expect(tools).toHaveClass('absolute');
    expect(tools.parentElement).toContainElement(screen.getByTestId('epub-area'));
    expect(toolbar().getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['目录', '阅读设置']);
    expect(screen.queryByRole('button', { name: '整屏阅读' })).toBeNull();
    expect(slot.childElementCount).toBe(0);
  });

  it('目录开关与阅读设置互斥：开一个关另一个', () => {
    const setTocOpen = vi.fn();
    const setSettingsOpen = vi.fn();
    render(<EpubReaderView vm={makeVm('epub', { setTocOpen, setSettingsOpen })} />);
    fireEvent.click(toolbar().getByRole('button', { name: '目录' }));
    expect(setTocOpen).toHaveBeenCalledOnce();
    expect(setSettingsOpen).toHaveBeenLastCalledWith(false);
    fireEvent.click(toolbar().getByRole('button', { name: '阅读设置' }));
    expect(setSettingsOpen).toHaveBeenLastCalledWith(true);
    expect(setTocOpen).toHaveBeenLastCalledWith(false);
  });

  it('有高亮时右上角多一枚「笔记 N」，与目录、阅读设置互斥', () => {
    const setPanelOpen = vi.fn();
    const setTocOpen = vi.fn();
    render(<EpubReaderView vm={makeVm('epub', { highlights: withHighlights(3, setPanelOpen), setTocOpen })} />);
    expect(toolbar().getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['笔记', '目录', '阅读设置']);
    expect(toolbar().getByRole('button', { name: '笔记' })).toHaveTextContent('3');
    fireEvent.click(toolbar().getByRole('button', { name: '笔记' }));
    expect(setPanelOpen).toHaveBeenCalledOnce();
    expect(setTocOpen).toHaveBeenLastCalledWith(false);
    fireEvent.click(toolbar().getByRole('button', { name: '目录' }));
    expect(setPanelOpen).toHaveBeenLastCalledWith(false);
  });

  it('目录面板落在阅读器容器内，不贴视口', () => {
    render(<EpubReaderView vm={makeVm('epub', { tocOpen: true })} />);
    const panel = screen.getByText('目录', { selector: ':not(button)' }).closest('[data-wheel-passthrough]')!;
    expect(panel).toHaveClass('absolute');
    expect(panel).not.toHaveClass('fixed');
    expect(panel.parentElement).toContainElement(screen.getByTestId('epub-area'));
  });
});

describe('NonEpubReaderView', () => {
  it('文章：是一张页面——没有文档头横条、没有右上角阅读设置、没有进度胶囊', () => {
    render(<NonEpubReaderView vm={makeVm('article')} />);
    expect(docHead()).toBeNull();
    expect(screen.queryByText('某作者 · 网页文章')).toBeNull();
    expect(document.querySelector('[data-book-info]')).toBeNull();
    expect(screen.queryByRole('toolbar', { name: '阅读工具' })).toBeNull();
    expect(screen.queryByText('--')).toBeNull();
    expect(slot.childElementCount).toBe(0);
  });

  it('文章有高亮：右上角只出「笔记 N」，没有阅读设置', () => {
    render(<NonEpubReaderView vm={makeVm('article', { highlights: withHighlights(2) })} />);
    expect(toolbar().getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['笔记']);
    expect(toolbar().getByRole('button', { name: '笔记' })).toHaveTextContent('2');
  });

  it('点空白收起划选操作条：操作条开着时按下正文区就关；没开着不调', () => {
    const closeBubble = vi.fn();
    const { rerender } = render(<NonEpubReaderView vm={makeVm('article', { closeBubble })} />);
    fireEvent.mouseDown(screen.getByTestId('article'));
    expect(closeBubble).not.toHaveBeenCalled();
    rerender(<NonEpubReaderView vm={makeVm('article', { closeBubble, bubble: { showActionBar: true, visible: false } as ReaderViewModel['bubble'] })} />);
    fireEvent.mouseDown(screen.getByTestId('article'));
    expect(closeBubble).toHaveBeenCalledOnce();
  });

  it('PDF：没有目录也没有设置，右上角什么也不出', () => {
    render(<NonEpubReaderView vm={makeVm('pdf')} />);
    expect(docHead()).toBeNull();
    expect(screen.queryByRole('toolbar', { name: '阅读工具' })).toBeNull();
    expect(screen.getByTestId('pdf')).toBeInTheDocument();
  });
});

describe('bookInfoSubtitle', () => {
  it('来源、加入日期缺了就略去那一段', () => {
    expect(bookInfoSubtitle({ format: 'pdf', sourceUrl: undefined, createdAt: 0 })).toBe('PDF');
  });
});
