/**
 * 阅读器嵌入模式：不沉浸、不碰全局顶栏、工具按钮落在自己的顶部工具行；不再有资料信息条，
 * 书名与所在主题在正文上方的文档头（文章 / PDF 进正文滚动容器的 header 插槽，EPUB 固定在阅读区上方）。
 * 整屏这边顺带守住「设置不再投顶栏」（批 A：收进承载页的「···」→ 阅读设置，面板本体受控渲染）。
 * 视图层用假 vm 测，EPUB 阅读区与 PDF / 文章渲染器一律 mock。Esc 链的用例在 hooks/__tests__/ReaderHooks.test.ts。
 */

import { createRef, forwardRef, type ReactNode } from 'react';
import { act, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAppTopBarStore } from '@/stores/appTopBarStore';
import type { ReaderViewModel } from '../viewTypes';

vi.mock('@/pages/ReaderPage/components/EpubReaderArea', () => ({
  EpubReaderArea: () => <div data-testid="epub-area" />,
}));
vi.mock('@/pages/ReaderPage/components/SelectionOverlay', () => ({ SelectionOverlay: () => null }));
vi.mock('@/components/ArticleReader', () => ({
  ArticleReader: forwardRef<unknown, { header?: ReactNode }>(({ header }, _ref) => <div data-testid="article">{header}</div>),
}));
vi.mock('@/components/PdfReader', () => ({
  PdfReader: forwardRef<unknown, { header?: ReactNode }>(({ header }, _ref) => <div data-testid="pdf">{header}</div>),
}));
// 文档头的样式常量与 DocCard 同源，DocCard 连着书库 store（→ 解析器 → pdfjs，jsdom 里加载不了），桩掉
vi.mock('@/stores/bookStore', () => ({ useBookStore: (selector: (state: { books: [] }) => unknown) => selector({ books: [] }) }));
vi.mock('@/components/PlainTextReader', () => ({ PlainTextReader: () => <div data-testid="plain" /> }));

import { useReaderChrome } from '../hooks/useReaderChrome';
import { EpubReaderView } from '../components/EpubReaderView';
import { NonEpubReaderView } from '../components/NonEpubReaderView';
import { EmbeddedToolbar } from '../components/EmbeddedToolbar';
import { bookInfoSubtitle } from '@/components/materials/BookInfoBar';

const TITLE = '一本很长很长的书';

function makeVm(format: 'epub' | 'pdf' | 'article', overrides: Partial<ReaderViewModel> = {}): ReaderViewModel {
  return {
    book: { id: 'b1', title: TITLE, author: '某作者', format, sourceUrl: 'https://www.example.com/post', createdAt: new Date(2026, 8, 3).getTime(), toc: [] },
    bookId: 'b1',
    bookMissing: false,
    shell: { onClose: vi.fn() },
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
    // 真实的 openFullScreen 先 flush 进度再调 embedded.onOpenFullScreen（见 progressFlush.test）；视图层只管接到按钮上
    openFullScreen: () => overrides.embedded?.onOpenFullScreen(),
    ...overrides,
  } as unknown as ReaderViewModel;
}

let slot: HTMLDivElement;

beforeEach(() => {
  slot = document.createElement('div');
  document.body.appendChild(slot);
  useAppTopBarStore.setState({ immersive: false, actionsSlot: slot });
});

describe('useReaderChrome 沉浸开关', () => {
  it('整屏：切换与 Esc 退出照旧', () => {
    const { result } = renderHook(() => useReaderChrome());
    act(() => result.current.toggleImmersive());
    expect(result.current.immersive).toBe(true);
    act(() => result.current.setImmersive(false));
    expect(result.current.immersive).toBe(false);
  });

  it('嵌入：点正文中间切换、直接打开都无效', () => {
    const { result } = renderHook(() => useReaderChrome({ immersiveEnabled: false }));
    act(() => result.current.toggleImmersive());
    expect(result.current.immersive).toBe(false);
    act(() => result.current.setImmersive(true));
    expect(result.current.immersive).toBe(false);
  });
});

describe('EpubReaderView', () => {
  it('整屏：沉浸同步到全局顶栏、卸载复位；顶栏只剩目录，设置不再投进去', () => {
    const view = render(<EpubReaderView vm={makeVm('epub', { immersive: true })} />);
    expect(useAppTopBarStore.getState().immersive).toBe(true);
    // 目录一枚；设置没有触发器（由「···」开）
    expect(slot.querySelectorAll('button')).toHaveLength(1);
    expect(screen.queryByRole('toolbar')).toBeNull();
    view.unmount();
    expect(useAppTopBarStore.getState().immersive).toBe(false);
  });

  it('嵌入：不读写全局 immersive（卸载也不复位），动作不进统一顶栏', () => {
    useAppTopBarStore.setState({ immersive: true });
    const onOpenFullScreen = vi.fn();
    const view = render(<EpubReaderView vm={makeVm('epub', { embedded: { onOpenFullScreen } })} />);
    expect(useAppTopBarStore.getState().immersive).toBe(true);
    expect(slot.childElementCount).toBe(0);
    view.unmount();
    expect(useAppTopBarStore.getState().immersive).toBe(true);
  });

  it('嵌入：目录 / 设置 +「整屏阅读」在顶部工具行里，没有信息条；文档头固定在阅读区上方', () => {
    const onOpenFullScreen = vi.fn();
    render(<EpubReaderView vm={makeVm('epub', { embedded: { onOpenFullScreen } })} />);
    const toolbar = screen.getByRole('toolbar', { name: '阅读工具' });
    expect(within(toolbar).queryByText(TITLE)).toBeNull();
    expect(document.querySelector('[data-book-info]')).toBeNull();
    const head = document.querySelector<HTMLElement>('[data-reader-doc-head]')!;
    expect(within(head).getByRole('heading', { name: TITLE })).toBeInTheDocument();
    expect(within(head).getByText('某作者 · EPUB')).toBeInTheDocument();
    expect(head).not.toContainElement(screen.getByTestId('epub-area'));
    // 目录、设置、整屏阅读
    expect(within(toolbar).getAllByRole('button')).toHaveLength(3);
    fireEvent.click(within(toolbar).getByRole('button', { name: /整屏阅读/ }));
    expect(onOpenFullScreen).toHaveBeenCalledOnce();
  });

  it('嵌入：目录面板落在阅读器容器内，不贴视口', () => {
    render(<EpubReaderView vm={makeVm('epub', { tocOpen: true, embedded: { onOpenFullScreen: vi.fn() } })} />);
    const panel = screen.getByText('目录').closest('[data-wheel-passthrough]')!;
    expect(panel).toHaveClass('absolute');
    expect(panel).not.toHaveClass('fixed');
    expect(panel.parentElement).toContainElement(screen.getByTestId('epub-area'));
  });
});

describe('NonEpubReaderView', () => {
  it('嵌入文章：文档头在 header 插槽里随正文滚，没有信息条，工具行只有设置与「整屏阅读」', () => {
    render(<NonEpubReaderView vm={makeVm('article', { embedded: { onOpenFullScreen: vi.fn() } })} />);
    const head = within(screen.getByTestId('article')).getByRole('banner');
    expect(within(head).getByRole('heading', { name: TITLE })).toBeInTheDocument();
    expect(within(head).getByText('某作者 · 网页文章')).toBeInTheDocument();
    expect(document.querySelector('[data-book-info]')).toBeNull();
    const toolbar = screen.getByRole('toolbar', { name: '阅读工具' });
    expect(within(toolbar).queryByText(TITLE)).toBeNull();
    expect(within(toolbar).getAllByRole('button')).toHaveLength(2);
    expect(slot.childElementCount).toBe(0);
  });

  it('嵌入 PDF：文档头交给 PDF 阅读器的 header 插槽（同一个滚动容器），工具行里没有信息条', () => {
    const onOpenFullScreen = vi.fn();
    render(<NonEpubReaderView vm={makeVm('pdf', { embedded: { onOpenFullScreen } })} />);
    const toolbar = screen.getByRole('toolbar', { name: '阅读工具' });
    expect(within(toolbar).queryByText(TITLE)).toBeNull();
    expect(document.querySelector('[data-book-info]')).toBeNull();
    expect(within(screen.getByTestId('pdf')).getByRole('heading', { name: TITLE })).toBeInTheDocument();
    expect(within(screen.getByTestId('pdf')).getByText('某作者 · PDF')).toBeInTheDocument();
    fireEvent.click(within(toolbar).getByRole('button', { name: /整屏阅读/ }));
    expect(onOpenFullScreen).toHaveBeenCalledOnce();
  });

  it('整屏文章：设置不投顶栏（收进承载页的「···」），没有工具行也没有 header', () => {
    render(<NonEpubReaderView vm={makeVm('article')} />);
    expect(screen.queryByRole('toolbar')).toBeNull();
    expect(slot.childElementCount).toBe(0);
    expect(screen.getByTestId('article')).toBeEmptyDOMElement();
  });

  it('整屏文章：设置面板受控，settingsOpen 为真就直接开着', () => {
    render(<NonEpubReaderView vm={makeVm('article', { settingsOpen: true })} />);
    // 面板开着 = 字体 / 字号那一组在屏幕上；没有任何触发器按钮
    expect(screen.getByText('字体')).toBeInTheDocument();
    expect(slot.childElementCount).toBe(0);
  });
});

describe('EmbeddedToolbar / bookInfoSubtitle', () => {
  it('点「整屏阅读」调回调', () => {
    const onOpenFullScreen = vi.fn();
    render(<EmbeddedToolbar info={<span>左侧</span>} onOpenFullScreen={onOpenFullScreen} />);
    fireEvent.click(screen.getByRole('button', { name: /整屏阅读/ }));
    expect(onOpenFullScreen).toHaveBeenCalledOnce();
  });

  it('来源、加入日期缺了就略去那一段', () => {
    expect(bookInfoSubtitle({ format: 'pdf', sourceUrl: undefined, createdAt: 0 })).toBe('PDF');
  });
});
