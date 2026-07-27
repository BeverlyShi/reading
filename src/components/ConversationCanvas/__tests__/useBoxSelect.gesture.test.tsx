import { useCallback, useRef, useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { describe, expect, it, vi } from 'vitest';
import { useBoxSelect } from '../hooks/useBoxSelect';

function GestureHarness({ onPanStart, deferred = false }: { onPanStart: () => void; deferred?: boolean }) {
  const [mounted, setMounted] = useState(!deferred);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const [wrapperElement, setWrapperElement] = useState<HTMLDivElement | null>(null);
  const bindWrapperRef = useCallback((element: HTMLDivElement | null) => {
    wrapperRef.current = element;
    setWrapperElement(element);
  }, []);
  const boxSelect = useBoxSelect({
    wrapperElement,
    enabled: true,
    islandLayout: null,
    totalClusterCountByIsland: new Map(),
    cardCountByIsland: new Map(),
    setAutoEditIslandId: vi.fn(),
  });

  return (
    <>
      {!mounted && <button type="button" onClick={() => setMounted(true)}>加载画布</button>}
      {mounted && (
        <div ref={bindWrapperRef}>
          <button type="button" onClick={() => boxSelect.setArmed(true)}>框选</button>
          <div data-testid="pane" onMouseDown={onPanStart} />
        </div>
      )}
    </>
  );
}

describe('useBoxSelect · React Flow 手势裁决', () => {
  it.each([
    { name: '按钮武装', arm: true, shiftKey: false },
    { name: 'Shift 快捷键', arm: false, shiftKey: true },
  ])('$name 时阻断兼容 mousedown，避免画布平移', ({ arm, shiftKey }) => {
    const onPanStart = vi.fn();
    render(
      <ReactFlowProvider>
        <GestureHarness onPanStart={onPanStart} />
      </ReactFlowProvider>,
    );

    if (arm) fireEvent.click(screen.getByRole('button', { name: '框选' }));
    const pane = screen.getByTestId('pane');
    fireEvent.pointerDown(pane, { button: 0, clientX: 20, clientY: 20, shiftKey });
    fireEvent.mouseDown(pane, { button: 0, clientX: 20, clientY: 20, shiftKey });
    fireEvent.pointerUp(document, { button: 0, clientX: 40, clientY: 40, shiftKey });

    expect(onPanStart).not.toHaveBeenCalled();
  });

  it('普通拖拽仍交给画布平移', () => {
    const onPanStart = vi.fn();
    render(
      <ReactFlowProvider>
        <GestureHarness onPanStart={onPanStart} />
      </ReactFlowProvider>,
    );

    fireEvent.mouseDown(screen.getByTestId('pane'), { button: 0 });

    expect(onPanStart).toHaveBeenCalledOnce();
  });

  it('画布在 Hook 首次运行后才挂载，仍能绑定框选监听器', () => {
    const onPanStart = vi.fn();
    render(
      <ReactFlowProvider>
        <GestureHarness onPanStart={onPanStart} deferred />
      </ReactFlowProvider>,
    );

    fireEvent.click(screen.getByRole('button', { name: '加载画布' }));
    fireEvent.click(screen.getByRole('button', { name: '框选' }));
    const pane = screen.getByTestId('pane');
    fireEvent.pointerDown(pane, { button: 0, clientX: 20, clientY: 20 });
    fireEvent.mouseDown(pane, { button: 0, clientX: 20, clientY: 20 });
    fireEvent.pointerUp(document, { button: 0, clientX: 40, clientY: 40 });

    expect(onPanStart).not.toHaveBeenCalled();
  });
});
