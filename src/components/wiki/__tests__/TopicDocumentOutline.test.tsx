import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StrictMode, useState } from 'react';
import { CollapsibleOutline, TopicDocumentOutline } from '../TopicDocumentOutline';

function scrollContainer(body: HTMLElement) {
  const container = document.createElement('div');
  container.append(body);
  container.scrollTo = vi.fn();
  Object.defineProperties(container, {
    scrollHeight: { value: 1600, configurable: true },
    clientHeight: { value: 400, configurable: true },
  });
  container.getBoundingClientRect = () => ({ top: 100 } as DOMRect);
  return { current: container };
}

/** 目录的重查与当前章节都按帧合批：等一帧 */
const nextFrame = () => act(() => new Promise<void>(resolve => { requestAnimationFrame(() => resolve()); }));

function position(heading: Element, top: number, container: HTMLElement) {
  heading.getBoundingClientRect = () => ({ top: 100 + top - container.scrollTop } as DOMRect);
}

describe('TopicDocumentOutline', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('空正文显示提示，新增、改名和移除标题会同步目录', async () => {
    const body = document.createElement('div');
    render(<TopicDocumentOutline body={body} scrollRef={scrollContainer(body)} />);
    expect(screen.getByText('添加正文标题后会显示在这里。')).toBeInTheDocument();

    const heading = document.createElement('h2');
    await act(async () => { heading.textContent = '学习目标'; body.append(heading); });
    await nextFrame();
    expect(screen.getByRole('button', { name: '学习目标' })).toBeInTheDocument();
    await act(async () => { heading.firstChild!.textContent = '学习计划'; });
    await nextFrame();
    expect(screen.queryByRole('button', { name: '学习目标' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '学习计划' })).toBeInTheDocument();
    await act(async () => { heading.remove(); });
    await nextFrame();
    expect(screen.getByText('添加正文标题后会显示在这里。')).toBeInTheDocument();
  });

  it('重名标题按滚动容器坐标分别定位，StrictMode 不重复绑定，且不改写正文和 URL', () => {
    const body = document.createElement('div');
    body.innerHTML = '<h2>关键问题</h2><p>内容</p><h3>关键问题</h3>';
    const headings = body.querySelectorAll('h2, h3');
    const scrollRef = scrollContainer(body);
    position(headings[0], 240, scrollRef.current);
    position(headings[1], 800, scrollRef.current);
    const original = body.innerHTML;
    const url = window.location.href;
    const { rerender, unmount } = render(<StrictMode><TopicDocumentOutline body={body} scrollRef={scrollRef} /></StrictMode>);
    rerender(<StrictMode><TopicDocumentOutline body={body} scrollRef={scrollRef} /></StrictMode>);

    const links = screen.getAllByRole('button', { name: '关键问题' });
    fireEvent.click(links[0]);
    expect(scrollRef.current.scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 176, left: 0, behavior: 'smooth' });
    fireEvent.click(links[1]);
    expect(scrollRef.current.scrollTo).toHaveBeenCalledTimes(2);
    expect(scrollRef.current.scrollTo).toHaveBeenLastCalledWith({ top: 736, left: 0, behavior: 'smooth' });
    expect(links[1]).toHaveAttribute('aria-current', 'location');
    expect(body.innerHTML).toBe(original);
    expect(window.location.href).toBe(url);
    unmount();
    fireEvent.click(links[1]);
    expect(scrollRef.current.scrollTo).toHaveBeenCalledTimes(2);
  });

  it('正文滚动只激活一个章节，向上滚动恢复前章，底部激活末章', () => {
    const body = document.createElement('div');
    body.innerHTML = '<h2>第一章</h2><h2>第二章</h2><h2>第三章</h2>';
    const scrollRef = scrollContainer(body);
    body.querySelectorAll('h2').forEach((heading, i) => position(heading, 200 + i * 600, scrollRef.current));
    // 导航自身的 ScrollArea 不应被误认为正文的滚动容器。
    const { container } = render(<TopicDocumentOutline body={body} scrollRef={scrollRef} />);
    scrollRef.current.append(container);
    document.body.append(scrollRef.current);
    const links = screen.getAllByRole('button');
    const scroll = (top: number, active: number) => {
      scrollRef.current.scrollTop = top;
      fireEvent.scroll(scrollRef.current);
      expect(links[active]).toHaveAttribute('data-active', 'true');
      expect(links.filter(link => link.hasAttribute('data-active'))).toHaveLength(1);
    };
    scroll(0, 0);
    scroll(750, 1);
    scroll(250, 0);
    scroll(1200, 2);
    scrollRef.current.remove();
  });

  it('正文列宽变化导致重排时，不滚动也会刷新当前章节', () => {
    const callbacks: (() => void)[] = [];
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { callbacks.push(callback); }
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const body = document.createElement('div');
    body.innerHTML = '<h2>第一章</h2><h2>第二章</h2>';
    const scrollRef = scrollContainer(body);
    const headings = body.querySelectorAll('h2');
    position(headings[0], 100, scrollRef.current);
    position(headings[1], 500, scrollRef.current);
    scrollRef.current.scrollTop = 600;
    render(<TopicDocumentOutline body={body} scrollRef={scrollRef} />);
    act(() => callbacks.forEach(callback => callback()));
    expect(screen.getByRole('button', { name: '第二章' })).toHaveAttribute('data-active', 'true');
    position(headings[1], 800, scrollRef.current);
    act(() => callbacks.forEach(callback => callback()));
    expect(screen.getByRole('button', { name: '第一章' })).toHaveAttribute('data-active', 'true');
    expect(screen.getByRole('button', { name: '第二章' })).not.toHaveAttribute('data-active');
  });

  it('切换正文后只观察新正文，移除正文后清空目录', async () => {
    const oldBody = document.createElement('div');
    oldBody.innerHTML = '<h2>旧文档</h2>';
    const newBody = document.createElement('div');
    newBody.innerHTML = '<h2>新文档</h2>';
    const { rerender } = render(<TopicDocumentOutline body={oldBody} scrollRef={scrollContainer(oldBody)} />);
    rerender(<TopicDocumentOutline body={newBody} scrollRef={scrollContainer(newBody)} />);
    expect(screen.queryByRole('button', { name: '旧文档' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '新文档' })).toBeInTheDocument();

    await act(async () => { oldBody.innerHTML = '<h2>旧文档的后续编辑</h2>'; });
    await nextFrame();
    expect(screen.queryByRole('button', { name: '旧文档的后续编辑' })).not.toBeInTheDocument();
    await act(async () => { newBody.innerHTML = '<h2>新文档的后续编辑</h2>'; });
    await nextFrame();
    expect(screen.getByRole('button', { name: '新文档的后续编辑' })).toBeInTheDocument();
    rerender(<TopicDocumentOutline body={null} scrollRef={{ current: null }} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('添加正文标题后会显示在这里。')).toBeInTheDocument();
  });
});

describe('CollapsibleOutline', () => {
  function Harness({ body, scrollRef, initial }: { body: HTMLElement; scrollRef: { current: HTMLDivElement }; initial: boolean }) {
    const [open, setOpen] = useState(initial);
    return <CollapsibleOutline body={body} scrollRef={scrollRef} open={open} onToggle={() => setOpen(value => !value)} />;
  }
  const dashes = () => [...document.querySelectorAll('[data-outline-dash]')].map(dash => dash.getAttribute('data-outline-dash'));

  it('展开时是完整目录，标题行带「收起目录」；收起后一节一根小横线，点它展开回来', () => {
    const body = document.createElement('div');
    body.innerHTML = '<h2>一、是什么</h2><p>内容</p><h3>小节</h3><h2>二、怎么用</h2>';
    const scrollRef = scrollContainer(body) as { current: HTMLDivElement };
    body.querySelectorAll('h2, h3').forEach((heading, index) => position(heading, 240 + index * 400, scrollRef.current));
    render(<Harness body={body} scrollRef={scrollRef} initial />);
    expect(screen.getByRole('navigation', { name: '文档目录' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '收起目录' }));
    expect(screen.queryByRole('navigation', { name: '文档目录' })).not.toBeInTheDocument();
    expect(dashes()).toEqual(['active', '', '']);
    fireEvent.click(screen.getByRole('button', { name: '展开目录' }));
    expect(screen.getByRole('button', { name: '二、怎么用' })).toBeInTheDocument();
  });

  it('收起时那根加长的横线跟着滚动走到读到的那一节', async () => {
    const body = document.createElement('div');
    body.innerHTML = '<h2>第一章</h2><p>内容</p><h2>第二章</h2>';
    const headings = body.querySelectorAll('h2');
    const scrollRef = scrollContainer(body) as { current: HTMLDivElement };
    position(headings[0], 240, scrollRef.current);
    position(headings[1], 800, scrollRef.current);
    render(<Harness body={body} scrollRef={scrollRef} initial={false} />);
    await nextFrame();
    expect(dashes()).toEqual(['active', '']);
    act(() => {
      scrollRef.current.scrollTop = 750;
      scrollRef.current.dispatchEvent(new Event('scroll'));
    });
    await nextFrame();
    expect(dashes()).toEqual(['', 'active']);
  });

  it('正文没有标题：收起条只有一个目录图标，照样能展开', () => {
    const body = document.createElement('div');
    render(<Harness body={body} scrollRef={scrollContainer(body) as { current: HTMLDivElement }} initial={false} />);
    expect(dashes()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: '展开目录' }));
    expect(screen.getByText('添加正文标题后会显示在这里。')).toBeInTheDocument();
  });
});
