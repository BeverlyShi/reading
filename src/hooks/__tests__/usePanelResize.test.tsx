import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render } from '@testing-library/react';
import { useState } from 'react';
import { clampPanelWidth, resolvePanelDrag, usePanelResize } from '../usePanelResize';

const SIDEBAR = { min: 200, max: 236, collapsedWidth: 80 };

describe('resolvePanelDrag：拖到哪儿是什么结果', () => {
  it('范围内跟手，存整数宽', () => {
    expect(resolvePanelDrag(215.4, SIDEBAR)).toEqual({ open: true, width: 215, visual: 215.4 });
  });

  it('越过最大宽只跟 18%，存的还是最大宽（侧栏最宽就是 236）', () => {
    const r = resolvePanelDrag(336, SIDEBAR);
    expect(r.open).toBe(true);
    expect(r.width).toBe(236);
    expect(r.visual).toBeCloseTo(236 + 100 * 0.18);
  });

  it('比最小宽窄、还没过中点：停在最小宽，有阻力', () => {
    const r = resolvePanelDrag(160, SIDEBAR);
    expect(r).toMatchObject({ open: true, width: 200 });
    expect(r.visual).toBeCloseTo(200 - 40 * 0.18);
  });

  it('过了最小宽与收起宽的中点（140）就吸附收起，不动存的宽度', () => {
    expect(resolvePanelDrag(139, SIDEBAR)).toEqual({ open: false, width: null, visual: 80 });
    expect(resolvePanelDrag(140, SIDEBAR).open).toBe(true);
  });

  it('文件树收起宽是 0，中点 110', () => {
    const tree = { min: 220, max: 400, collapsedWidth: 0 };
    expect(resolvePanelDrag(109, tree).open).toBe(false);
    expect(resolvePanelDrag(111, tree)).toMatchObject({ open: true, width: 220 });
  });

  it('窗口窄到最大宽小于最小宽时按最小宽算', () => {
    expect(resolvePanelDrag(260, { min: 220, max: 150, collapsedWidth: 0 }).width).toBe(220);
    expect(clampPanelWidth(500, 220, 150)).toBe(220);
  });
});

function Harness({ initialOpen = true, initialWidth = 236, onWidth = () => {} }: { initialOpen?: boolean; initialWidth?: number; onWidth?: (w: number) => void }) {
  const [open, setOpen] = useState(initialOpen);
  const [width, setWidth] = useState(initialWidth);
  const handle = usePanelResize({
    open, width, min: 200, max: 236, defaultWidth: 236, collapsedWidth: 80,
    onOpenChange: setOpen,
    onWidthChange: w => { setWidth(w); onWidth(w); },
    target: el => el.parentElement,
    apply: (el, px) => el.style.setProperty('--w', `${px}px`),
  });
  return (
    <div data-testid="panel" data-open={open} data-width={width}>
      <button type="button" data-testid="seam" {...handle} />
    </div>
  );
}

afterEach(() => vi.useRealTimers());

describe('usePanelResize：拖、点、双击', () => {
  it('往窄拖：跟手写宽度，松手交出宽度，不当成点击', () => {
    vi.useFakeTimers();
    const onWidth = vi.fn();
    const { getByTestId } = render(<Harness onWidth={onWidth} />);
    const seam = getByTestId('seam');
    const panel = getByTestId('panel');
    fireEvent.pointerDown(seam, { button: 0, clientX: 236 });
    fireEvent.pointerMove(seam, { clientX: 220 });
    expect(panel.hasAttribute('data-resizing')).toBe(true);
    expect(panel.style.getPropertyValue('--w')).toBe('220px');
    fireEvent.pointerUp(seam, { clientX: 220 });
    fireEvent.click(seam);
    act(() => { vi.advanceTimersByTime(300); });
    expect(onWidth).toHaveBeenCalledWith(220);
    expect(panel.dataset.open).toBe('true');
    expect(panel.hasAttribute('data-resizing')).toBe(false);
  });

  it('拖过吸附点收起，同一次拖回来又展开', () => {
    const { getByTestId } = render(<Harness />);
    const seam = getByTestId('seam');
    const panel = getByTestId('panel');
    fireEvent.pointerDown(seam, { button: 0, clientX: 236 });
    fireEvent.pointerMove(seam, { clientX: 120 });
    expect(panel.dataset.open).toBe('false');
    fireEvent.pointerMove(seam, { clientX: 230 });
    expect(panel.dataset.open).toBe('true');
    fireEvent.pointerUp(seam, { clientX: 230 });
    expect(panel.dataset.width).toBe('230');
  });

  it('从收起态往右拖出来展开', () => {
    const { getByTestId } = render(<Harness initialOpen={false} initialWidth={210} />);
    const seam = getByTestId('seam');
    fireEvent.pointerDown(seam, { button: 0, clientX: 80 });
    fireEvent.pointerMove(seam, { clientX: 300 });
    fireEvent.pointerUp(seam, { clientX: 300 });
    expect(getByTestId('panel').dataset.open).toBe('true');
    expect(getByTestId('panel').dataset.width).toBe('236');
  });

  it('点一下（延后 250ms）开合；双击回默认宽并展开', () => {
    vi.useFakeTimers();
    const { getByTestId } = render(<Harness initialWidth={205} />);
    const seam = getByTestId('seam');
    const panel = getByTestId('panel');
    fireEvent.click(seam);
    expect(panel.dataset.open).toBe('true');
    act(() => { vi.advanceTimersByTime(260); });
    expect(panel.dataset.open).toBe('false');

    fireEvent.click(seam);
    fireEvent.click(seam);
    act(() => { vi.advanceTimersByTime(260); });
    expect(panel.dataset.open).toBe('true');
    expect(panel.dataset.width).toBe('236');
  });
});
