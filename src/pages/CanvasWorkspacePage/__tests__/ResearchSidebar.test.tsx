/**
 * ResearchSidebar.test.tsx — 研究侧栏 Tab 壳（大纲 2.0 · 阶段 3b 第一批）
 *
 * 验收：大纲固定 Tab 不可关、阅读单实例 Tab 可关、切 Tab 状态不丢（两侧恒挂载）、
 * 宽度按 PRD 口径（大纲 304 / 阅读用拖定宽度）、单书镜头无大纲时退化成阅读抽屉。
 */

import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';

// 拖宽手柄经 panelWidthStore → bookService → pdfjs，在 jsdom 里加载不了（缺 DOMMatrix）；
// 本文件测的是 Tab 与宽度，手柄本身有自己的交互路径，这里打空桩。
vi.mock('@/components/ResizeHandle', () => ({ ResizeHandle: () => null }));

const {
  ResearchSidebar, OUTLINE_TAB_WIDTH, isReaderTabActive, researchSidebarWidth,
} = await import('../ResearchSidebar');
type ResearchSidebarTab = 'outline' | 'reader';

const READER_WIDTH = 460;

/** 有状态外壳：activeTab 由页面持有，这里复刻页面的接线以便验证切 Tab 行为。 */
function Harness({ showOutline = true, onCloseReader = vi.fn(), readerOpen = true }: {
  showOutline?: boolean;
  onCloseReader?: () => void;
  readerOpen?: boolean;
}) {
  const [tab, setTab] = useState<ResearchSidebarTab>('reader');
  return (
    <ResearchSidebar
      showOutline={showOutline}
      activeTab={tab}
      onTabChange={setTab}
      readerOpen={readerOpen}
      readerTitle="如何阅读一本书"
      reader={<input aria-label="阅读位置" defaultValue="" />}
      readerWidth={READER_WIDTH}
      resizing={false}
      onCloseReader={onCloseReader}
      onResize={vi.fn()}
      onCommit={vi.fn()}
      onReset={vi.fn()}
      onActiveChange={vi.fn()}
      clamp={w => w}
    />
  );
}

describe('ResearchSidebar · Tab 壳', () => {
  it('大纲是固定 Tab（无关闭按钮），阅读 Tab 带文档名与关闭入口', () => {
    render(<Harness />);
    expect(screen.getByText('大纲')).toBeTruthy();
    expect(screen.getByText('阅读 · 如何阅读一本书')).toBeTruthy();
    expect(screen.getAllByTitle('关闭阅读')).toHaveLength(1); // 只有阅读 Tab 可关
  });

  it('切 Tab 不丢状态：阅读内容恒挂载，来回切之后输入仍在', () => {
    render(<Harness />);
    const input = screen.getByLabelText('阅读位置') as HTMLInputElement;
    fireEvent.change(input, { target: { value: '第 3 章 第 12 页' } });

    fireEvent.click(screen.getByText('大纲'));
    expect(screen.getByLabelText('阅读位置')).toBe(input); // 没被卸载，只是收起可见性

    fireEvent.click(screen.getByText('阅读 · 如何阅读一本书'));
    expect((screen.getByLabelText('阅读位置') as HTMLInputElement).value).toBe('第 3 章 第 12 页');
  });

  it('宽度：大纲激活 304、阅读激活用拖定宽度', () => {
    const { container } = render(<Harness />);
    const shell = container.firstElementChild as HTMLElement;
    expect(shell.style.width).toBe(`${READER_WIDTH}px`);

    fireEvent.click(screen.getByText('大纲'));
    expect(shell.style.width).toBe(`${OUTLINE_TAB_WIDTH}px`);
  });

  it('关闭阅读 Tab 走回调（页面据此关阅读并回大纲）', () => {
    const onCloseReader = vi.fn();
    render(<Harness onCloseReader={onCloseReader} />);
    fireEvent.click(screen.getByTitle('关闭阅读'));
    expect(onCloseReader).toHaveBeenCalledTimes(1);
  });

  it('阅读没开时只剩大纲 Tab，侧栏收敛到大纲宽度', () => {
    const { container } = render(<Harness readerOpen={false} />);
    expect(screen.queryByText(/^阅读 · /)).toBeNull();
    expect((container.firstElementChild as HTMLElement).style.width).toBe(`${OUTLINE_TAB_WIDTH}px`);
  });

  it('单书镜头（无大纲）：不渲 Tab 栏，退化成今天的阅读抽屉', () => {
    const { container, rerender } = render(<Harness showOutline={false} />);
    expect(screen.queryByText('大纲')).toBeNull();
    expect((container.firstElementChild as HTMLElement).style.width).toBe(`${READER_WIDTH}px`);

    rerender(<Harness showOutline={false} readerOpen={false} />);
    expect((container.firstElementChild as HTMLElement).style.width).toBe('0px');
  });
});

describe('ResearchSidebar · 宽度口径（画布补偿共用）', () => {
  it('阅读激活判定：单书镜头开着阅读恒是阅读', () => {
    expect(isReaderTabActive(true, 'outline', true)).toBe(false);
    expect(isReaderTabActive(true, 'reader', true)).toBe(true);
    expect(isReaderTabActive(true, 'reader', false)).toBe(false);
    expect(isReaderTabActive(false, 'outline', true)).toBe(true);
  });

  it('侧栏宽度：阅读宽 / 大纲 304 / 无大纲且不读 = 0', () => {
    expect(researchSidebarWidth(true, true, 520)).toBe(520);
    expect(researchSidebarWidth(true, false, 520)).toBe(OUTLINE_TAB_WIDTH);
    expect(researchSidebarWidth(false, false, 520)).toBe(0);
  });
});
