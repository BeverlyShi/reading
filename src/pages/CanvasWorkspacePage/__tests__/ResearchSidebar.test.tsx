/**
 * ResearchSidebar.test.tsx — 研究侧栏（阅读抽屉）
 *
 * 验收：开着阅读 = 用拖定宽度并挂载阅读内容；没开 = 宽度 0、不占位；
 * 宽度口径两个纯函数与画布「面板改宽不晃」补偿共用，故单独把关。
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

// 拖宽手柄经 panelWidthStore → bookService → pdfjs，在 jsdom 里加载不了（缺 DOMMatrix）；
// 本文件测的是挂载与宽度，手柄本身有自己的交互路径，这里打空桩。
vi.mock('@/components/ResizeHandle', () => ({ ResizeHandle: () => null }));

const {
  ResearchSidebar, isReaderTabActive, researchSidebarWidth,
} = await import('../ResearchSidebar');

const READER_WIDTH = 460;

const FLOAT = { x: 120, y: 60, w: 520, h: 640 };

function Harness({ readerOpen = true, maximized = false, floating = false, snapping = false }: {
  readerOpen?: boolean; maximized?: boolean; floating?: boolean; snapping?: boolean;
}) {
  return (
    <ResearchSidebar
      readerOpen={readerOpen}
      maximized={maximized}
      floating={floating}
      float={FLOAT}
      dragging={false}
      snapping={snapping}
      onFloatResize={vi.fn()}
      onFloatCommit={vi.fn()}
      onFloatReset={vi.fn()}
      reader={<input aria-label="阅读位置" defaultValue="" />}
      readerWidth={READER_WIDTH}
      resizing={false}
      onResize={vi.fn()}
      onCommit={vi.fn()}
      onReset={vi.fn()}
      onActiveChange={vi.fn()}
      clamp={w => w}
    />
  );
}

describe('ResearchSidebar · 阅读抽屉', () => {
  it('开着阅读：侧栏用拖定宽度，阅读内容挂在里面', () => {
    const { container } = render(<Harness />);
    expect((container.firstElementChild as HTMLElement).style.width).toBe(`${READER_WIDTH}px`);
    expect(screen.getByLabelText('阅读位置')).toBeTruthy();
  });

  it('没开阅读：侧栏收成 0、完全不占位，也不挂阅读内容', () => {
    const { container } = render(<Harness readerOpen={false} />);
    expect((container.firstElementChild as HTMLElement).style.width).toBe('0px');
    expect(screen.queryByLabelText('阅读位置')).toBeNull();
  });

  it('放大态：侧栏不占流内宽度，阅读内容仍挂着（改由 inset-0 那层铺满主体）', () => {
    const { container } = render(<Harness maximized />);
    expect((container.firstElementChild as HTMLElement).style.width).toBe('0px');
    expect(screen.getByLabelText('阅读位置')).toBeTruthy();
  });

  it('浮窗态：侧栏不占流内宽度，阅读区按浮窗几何摆位', () => {
    const { container } = render(<Harness floating />);
    expect((container.firstElementChild as HTMLElement).style.width).toBe('0px');
    const pane = container.querySelector('[style*="width: 520px"]') as HTMLElement;
    expect(pane).toBeTruthy();
    expect(pane.style.left).toBe(`${FLOAT.x}px`);
    expect(pane.style.top).toBe(`${FLOAT.y}px`);
    expect(pane.style.height).toBe(`${FLOAT.h}px`);
  });

  it('拖窗进左边缘带：渲染吸附幽灵栏，且与贴回去之后那条同宽', () => {
    const { container } = render(<Harness floating snapping />);
    const ghost = screen.getByText('松手贴回左栏');
    expect(ghost).toBeTruthy();
    expect((ghost as HTMLElement).style.width).toBe(`${READER_WIDTH}px`);
    expect(container).toBeTruthy();
  });

  it('没在拖窗：不渲幽灵栏', () => {
    render(<Harness floating />);
    expect(screen.queryByText('松手贴回左栏')).toBeNull();
  });

  it('大纲已下线：不渲 Tab 栏', () => {
    render(<Harness />);
    expect(screen.queryByText('大纲')).toBeNull();
  });
});

describe('ResearchSidebar · 宽度口径（画布补偿共用）', () => {
  it('阅读激活判定：开着即激活', () => {
    expect(isReaderTabActive(true)).toBe(true);
    expect(isReaderTabActive(false)).toBe(false);
  });

  it('侧栏宽度：开着阅读 = 阅读宽度，否则 0', () => {
    expect(researchSidebarWidth(true, 520)).toBe(520);
    expect(researchSidebarWidth(false, 520)).toBe(0);
  });
});
