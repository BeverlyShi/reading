/**
 * useReaderReconcile 的滚轮拦截：阅读区里的滚轮吞掉（分页 EPUB 不许原生滚动翻页）；
 * 保活藏起来的原文标签（inert）不拦——它和当前标签叠在同一块区域，拦了当前的总结页就滚不动。
 */
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useReaderReconcile } from '../useReaderReconcile';

function readerArea(inert: boolean) {
  const wrapper = document.createElement('div');
  if (inert) wrapper.setAttribute('inert', '');
  const area = document.createElement('div');
  area.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {} });
  wrapper.append(area);
  document.body.append(wrapper);
  return area;
}

function wheelAt(x: number, y: number) {
  const event = new WheelEvent('wheel', { clientX: x, clientY: y, deltaY: 40, bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event;
}

afterEach(() => { document.body.innerHTML = ''; });

describe('useReaderReconcile 滚轮拦截', () => {
  it('阅读区里的滚轮吞掉，区域外放行', () => {
    const area = readerArea(false);
    renderHook(() => useReaderReconcile({ ready: true, format: 'epub', containerRef: { current: null }, readerAreaRef: { current: area }, reflowNow: () => {} }));
    expect(wheelAt(100, 100).defaultPrevented).toBe(true);
    expect(wheelAt(900, 100).defaultPrevented).toBe(false);
  });

  it('保活藏起来的原文标签（inert）不拦，当前标签照常滚动', () => {
    const area = readerArea(true);
    renderHook(() => useReaderReconcile({ ready: true, format: 'epub', containerRef: { current: null }, readerAreaRef: { current: area }, reflowNow: () => {} }));
    expect(wheelAt(100, 100).defaultPrevented).toBe(false);
  });
});
