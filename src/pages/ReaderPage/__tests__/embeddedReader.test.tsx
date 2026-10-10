/**
 * 阅读器视图：不沉浸、不往全局顶栏投任何东西；正文上方只有一行文档头（作者 · 格式 · 所在主题 + 目录 / 设置 / 专注），
 * 钉在正文滚动容器外面、不随正文滚走，不写书名、没有资料信息条，也不再有单独的工具行。设置面板受控，入口是文档头。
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

const docHead = () => document.querySelector<HTMLElement>('[data-reader-doc-head]')!;
const toolbar = () => within(screen.getByRole('toolbar', { name: '阅读工具' }));

describe('EpubReaderView', () => {
  it('一行文档头固定在阅读区上方：不写书名、没有信息条；目录 / 设置 / 专注三枚图标，不往全局顶栏投东西', () => {
    const onToggleFocus = vi.fn();
    render(<EpubReaderView vm={makeVm('epub', { embedded: { onToggleFocus } })} />);
    expect(within(docHead()).queryByText(TITLE)).toBeNull();
    expect(within(docHead()).getByText('某作者 · EPUB')).toBeInTheDocument();
    expect(document.querySelector('[data-book-info]')).toBeNull();
    expect(docHead()).not.toContainElement(screen.getByTestId('epub-area'));
    expect(screen.getAllByRole('toolbar')).toHaveLength(1);
    expect(toolbar().getAllByRole('button')).toHaveLength(3);
    fireEvent.click(toolbar().getByRole('button', { name: '整屏阅读' }));
    expect(onToggleFocus).toHaveBeenCalledOnce();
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

  it('专注态：⤢ 是按下态', () => {
    render(<EpubReaderView vm={makeVm('epub', { embedded: { onToggleFocus: vi.fn(), focused: true } })} />);
    expect(toolbar().getByRole('button', { name: '退出整屏阅读' })).toHaveAttribute('aria-pressed', 'true');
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
  it('文章：文档头在正文滚动容器外面、不随正文滚；只有设置与专注两枚图标', () => {
    render(<NonEpubReaderView vm={makeVm('article')} />);
    expect(within(docHead()).getByText('某作者 · 网页文章')).toBeInTheDocument();
    expect(within(docHead()).queryByText(TITLE)).toBeNull();
    expect(docHead()).not.toContainElement(screen.getByTestId('article'));
    expect(document.querySelector('[data-book-info]')).toBeNull();
    expect(toolbar().getAllByRole('button').map(button => button.getAttribute('aria-label'))).toEqual(['阅读设置', '整屏阅读']);
    expect(slot.childElementCount).toBe(0);
  });

  it('PDF：没有目录也没有设置，只有专注', () => {
    const onToggleFocus = vi.fn();
    render(<NonEpubReaderView vm={makeVm('pdf', { embedded: { onToggleFocus } })} />);
    expect(within(docHead()).getByText('某作者 · PDF')).toBeInTheDocument();
    expect(docHead()).not.toContainElement(screen.getByTestId('pdf'));
    expect(toolbar().getAllByRole('button')).toHaveLength(1);
    fireEvent.click(toolbar().getByRole('button', { name: '整屏阅读' }));
    expect(onToggleFocus).toHaveBeenCalledOnce();
  });

  it('文章的设置面板受控：文档头点「阅读设置」开，settingsOpen 为真就开着', () => {
    const setSettingsOpen = vi.fn();
    const { rerender } = render(<NonEpubReaderView vm={makeVm('article', { setSettingsOpen })} />);
    fireEvent.click(toolbar().getByRole('button', { name: '阅读设置' }));
    expect(setSettingsOpen).toHaveBeenCalledWith(true);
    rerender(<NonEpubReaderView vm={makeVm('article', { settingsOpen: true })} />);
    expect(screen.getByText('字体')).toBeInTheDocument();
  });
});

describe('bookInfoSubtitle', () => {
  it('来源、加入日期缺了就略去那一段', () => {
    expect(bookInfoSubtitle({ format: 'pdf', sourceUrl: undefined, createdAt: 0 })).toBe('PDF');
  });
});
