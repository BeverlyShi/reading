import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRelationMap } from '@/services/wiki/relationMap';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import type { RelationMap } from '@/services/wiki/relationMapTypes';
const layout = vi.hoisted(() => ({ positions: {} as Record<string, { x: number; y: number }>, busy: false, error: null, move: vi.fn(), save: vi.fn(), retry: vi.fn() }));
const layoutHook = vi.hoisted(() => vi.fn());
const fileRead = vi.hoisted(() => vi.fn());
vi.mock('../useKnowledgeMapLayout', () => ({ useKnowledgeMapLayout: layoutHook }));
vi.mock('@/services/wiki/wikiService', async importOriginal => ({ ...await importOriginal<typeof import('@/services/wiki/wikiService')>(), readFile: fileRead }));
import { fitKnowledgeView, KnowledgeMap, visibleKnowledgeNodes, type OutputMapContext } from '../KnowledgeMap';

let graph: RelationMap;
const source = 'page:sources/来源.md';
const concept = 'page:concepts/重名.md';
const entity = 'page:entities/重名.md';

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('PointerEvent', MouseEvent);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  const files: Record<string, string> = {
    'sources/来源.md': '---\nbook_id: gone\n---\n来源摘要',
    'concepts/重名.md': '概念摘要 [[entities/重名]]',
    'entities/重名.md': '实体摘要',
    '输出/文章.md': '[[concepts/重名]]',
  };
  graph = buildRelationMap(await buildWikiIndex({
    listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
    readFile: async rel => files[rel],
  }), []);
  graph.edges = graph.edges.filter(e => e.relations.some(r => r.kind === 'book'));
  for (const [a, b] of [[concept, entity], ['page:输出/文章.md', concept]]) {
    graph.edges.push({ id: `${a}-${b}`, source: a, target: b, conflict: false, relations: [{ source: a, target: b, kind: 'link' }] });
  }
  layout.positions = Object.fromEntries(graph.nodes.map((n, i) => [n.id, { x: 50 + i * 150, y: 80 }]));
  layout.move.mockClear(); layout.save.mockClear();
  layoutHook.mockReset().mockImplementation(() => layout);
  fileRead.mockReset().mockResolvedValue('');
});
afterEach(() => vi.unstubAllGlobals());

function mount() {
  const callbacks = { onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn() };
  render(<KnowledgeMap root="/wiki" graph={graph} centerId={concept} canPrune {...callbacks} />);
  return callbacks;
}

function currentView() {
  const value = screen.getByTestId('knowledge-map-svg').firstElementChild!.getAttribute('transform')!;
  const [, x, y, scale] = value.match(/translate\(([^,]+),([^)]+)\) scale\(([^)]+)\)/)!;
  return { x: Number(x), y: Number(y), scale: Number(scale) };
}

describe('KnowledgeMap', () => {
  it('不传中心 = 整库地图：就地嵌入也带搜索与类型筛选，不聚焦节点，底部按钮铺开全部', () => {
    const slot = document.createElement('div');
    document.body.append(slot);
    const callbacks = { onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn() };
    render(<KnowledgeMap root="/wiki" graph={graph} canPrune embedded container={slot} {...callbacks} />);
    const region = within(slot).getByRole('region', { name: '知识库地图' });
    expect(within(region).queryByText('局部关系图')).toBeNull();
    expect(within(region).queryByRole('button', { name: '放大知识库地图' })).toBeNull();
    expect(within(region).getByRole('combobox')).toBeInTheDocument();
    expect(within(region).getByRole('checkbox', { name: '概念' })).toBeChecked();
    expect(within(region).queryByLabelText('节点详情')).toBeNull();
    expect(document.querySelector('[data-focused="true"]')).toBeNull();
    fireEvent.click(within(region).getByRole('button', { name: '内容总结：来源' }));
    fireEvent.click(within(region).getByRole('button', { name: '打开文章' }));
    expect(callbacks.onOpenPage).toHaveBeenCalledWith('sources/来源.md');
    expect(within(region).getByRole('button', { name: '显示全部' })).toBeEnabled();
    fireEvent.click(within(region).getByRole('button', { name: '显示全部' }));
    expect(within(region).queryByLabelText('节点详情')).toBeNull();
    slot.remove();
  });

  it('整库嵌入填满容器高度，带中心的局部图保持定高', () => {
    const slot = document.createElement('div');
    document.body.append(slot);
    const props = { root: '/wiki', graph, canPrune: true, onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn(), embedded: true, container: slot };
    const rendered = render(<KnowledgeMap {...props} />);
    const wrapper = slot.querySelector('[data-knowledge-map="embedded"]')!;
    expect(wrapper).toHaveClass('h-full', 'w-full');
    expect(within(slot).getByRole('region', { name: '知识库地图' })).toHaveClass('flex', 'h-full', 'flex-col');
    expect(screen.getByTestId('knowledge-map-svg').closest('.flex-1.min-h-0')).toHaveClass('flex', 'min-h-0', 'flex-1');
    rendered.rerender(<KnowledgeMap {...props} centerId={concept} />);
    const compactWrapper = slot.querySelector('[data-knowledge-map="embedded"]')!;
    expect(compactWrapper).toHaveClass('w-full');
    expect(compactWrapper).not.toHaveClass('h-full');
    expect(within(slot).getByRole('region', { name: '知识库地图' })).toHaveClass('h-[460px]');
    slot.remove();
  });

  it('整库嵌入：交互前画布尺寸变化重新显示全部，拖动或缩放后不再自动适配', () => {
    const observers: Array<() => void> = [];
    vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { observers.push(callback); } observe() {} disconnect() {} });
    let box = { width: 900, height: 40 };
    const rect = vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ ...box, x: 0, y: 0, top: 0, left: 0, bottom: box.height, right: box.width, toJSON() {} }));
    const resize = (next: typeof box) => { box = next; act(() => { for (const callback of observers) callback(); }); };
    const all = new Set(graph.nodes.map(n => n.id));
    const slot = document.createElement('div');
    document.body.append(slot);
    render(<KnowledgeMap root="/wiki" graph={graph} canPrune embedded container={slot} onClose={vi.fn()} onOpenPage={vi.fn()} onOpenBook={vi.fn()} />);
    const tiny = fitKnowledgeView(layout.positions, all, 900, 40);
    expect(tiny).toBeNull();

    resize({ width: 900, height: 650 });
    const fit = fitKnowledgeView(layout.positions, all, 900, 650)!;
    expect(currentView()).toEqual(fit);

    resize({ width: 1200, height: 650 });
    const wider = fitKnowledgeView(layout.positions, all, 1200, 650)!;
    expect(currentView()).toEqual(wider);

    const svg = screen.getByTestId('knowledge-map-svg');
    fireEvent.pointerDown(svg, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(svg, { clientX: 80, clientY: 30 });
    fireEvent.pointerUp(svg, { clientX: 80, clientY: 30 });
    const panned = currentView();
    expect(panned).not.toEqual(wider);

    resize({ width: 800, height: 500 });
    const afterResize = currentView();
    expect(afterResize).not.toEqual(fitKnowledgeView(layout.positions, all, 800, 500));
    expect(afterResize.scale).toBe(panned.scale);
    rect.mockRestore();
    slot.remove();
  });

  it('未接入基于全库：仅有原书归属的来源入选并带上灰书，隐藏邻居不改变判定', () => {
    const allTypes = new Set(graph.nodes.map(n => n.type));
    expect([...visibleKnowledgeNodes(graph, allTypes, true)].sort()).toEqual(['book:gone', source].sort());
    expect([...visibleKnowledgeNodes(graph, new Set(['concept']), true)]).toEqual([]);
  });

  it('开启未接入后在详情栏消失的实际画布内展示远处结果，不改节点坐标', () => {
    layout.positions[source] = { x: 6000, y: 4000 };
    layout.positions['book:gone'] = { x: 6600, y: 4500 };
    const original = structuredClone(layout.positions);
    const rect = vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: screen.queryByLabelText('节点详情') ? 560 : 800, height: 400, x: 0, y: 0, top: 0, left: 0, bottom: 400, right: 800, toJSON() {} }));
    mount();
    fireEvent.click(screen.getByRole('checkbox', { name: '只看未接入' }));
    expect(screen.queryByLabelText('节点详情')).toBeNull();
    const visible = new Set([source, 'book:gone']);
    const fit = fitKnowledgeView(layout.positions, visible, 800, 400)!;
    expect(screen.getByTestId('knowledge-map-svg').firstElementChild).toHaveAttribute('transform', `translate(${fit.x},${fit.y}) scale(${fit.scale})`);
    for (const id of visible) {
      const point = layout.positions[id];
      expect((point.x - 48) * fit.scale + fit.x).toBeGreaterThanOrEqual(24);
      expect((point.x + 48) * fit.scale + fit.x).toBeLessThanOrEqual(776);
      expect((point.y - 20) * fit.scale + fit.y).toBeGreaterThanOrEqual(24);
      expect((point.y + 20) * fit.scale + fit.y).toBeLessThanOrEqual(376);
    }
    expect(layout.positions).toEqual(original);
    expect(layout.move).not.toHaveBeenCalled();
    expect(layout.save).not.toHaveBeenCalled();
    rect.mockRestore();
  });

  it('未接入与类型取交集为空时保持原视口', () => {
    mount();
    fireEvent.click(screen.getByRole('checkbox', { name: '内容总结' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '书' }));
    const group = screen.getByTestId('knowledge-map-svg').firstElementChild!;
    const previous = group.getAttribute('transform');
    fireEvent.click(screen.getByRole('checkbox', { name: '只看未接入' }));
    expect(group).toHaveAttribute('transform', previous);
    expect(screen.getByText('当前类型筛选下没有结果')).toBeVisible();
    expect(fitKnowledgeView({}, new Set(), 800, 400)).toBeNull();
  });

  it('搜索重名候选带路径，定位被隐藏的页面时恢复类型并关闭未接入筛选', () => {
    mount();
    fireEvent.click(screen.getByRole('checkbox', { name: '概念' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '只看未接入' }));
    const search = screen.getByRole('combobox');
    fireEvent.change(search, { target: { value: '重名' } });
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(screen.getByText('concepts/重名.md')).toBeVisible();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(screen.getByRole('checkbox', { name: '概念' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '只看未接入' })).not.toBeChecked();
    expect(document.querySelector(`[data-node="${concept}"]`)).toHaveAttribute('data-focused', 'true');
  });

  it('单击只聚焦；详情打开、双击均导航；灰态书保留详情且不能打开', () => {
    const callbacks = mount();
    fireEvent.click(screen.getByRole('button', { name: '内容总结：来源' }));
    expect(callbacks.onOpenPage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '打开文章' }));
    expect(callbacks.onClose).not.toHaveBeenCalled();
    expect(callbacks.onOpenPage).toHaveBeenCalledWith('sources/来源.md');
    fireEvent.doubleClick(screen.getByRole('button', { name: '实体：重名' }));
    expect(callbacks.onOpenPage).toHaveBeenLastCalledWith('entities/重名.md');
    fireEvent.click(screen.getByRole('button', { name: /书：原书已不可用/ }));
    expect(screen.getByRole('button', { name: '阅读原书' })).toBeDisabled();
    expect(within(screen.getByLabelText('节点详情')).queryByText(/篇主题页直接引用/)).toBeNull();
    fireEvent.doubleClick(screen.getByRole('button', { name: /书：原书已不可用/ }));
    expect(callbacks.onOpenBook).not.toHaveBeenCalled();
    expect(callbacks.onClose).not.toHaveBeenCalled();
  });

  it('Esc 先收候选，再关闭地图，事件不传给底层窗口监听', () => {
    const callbacks = mount();
    const underlying = vi.fn();
    window.addEventListener('keydown', underlying);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '重名' } });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();
    expect(callbacks.onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(callbacks.onClose).toHaveBeenCalledTimes(1);
    expect(underlying).not.toHaveBeenCalled();
    window.removeEventListener('keydown', underlying);
  });

  it('定位恢复详情栏后以实际画布中心居中', () => {
    const rect = vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: screen.queryByLabelText('节点详情') ? 560 : 800, height: 400, x: 0, y: 0, top: 0, left: 0, bottom: 400, right: 800, toJSON() {} }));
    mount();
    fireEvent.click(screen.getByRole('checkbox', { name: '概念' }));
    expect(screen.queryByLabelText('节点详情')).toBeNull();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '重名' } });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    const view = currentView();
    expect(view.x + layout.positions[concept].x * view.scale).toBeCloseTo(280);
    expect(view.y + layout.positions[concept].y * view.scale).toBeCloseTo(200);
    rect.mockRestore();
  });

  it('聚焦搜索、Tab 留在浮层，关闭恢复原入口焦点', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const callbacks = { onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn() };
    const rendered = render(<KnowledgeMap root="/wiki" graph={graph} centerId={concept} canPrune {...callbacks} />);
    expect(screen.getByRole('combobox')).toHaveFocus();
    const dialog = screen.getByRole('dialog');
    const controls = dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex="0"]');
    controls[controls.length - 1].focus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(controls[0]).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(controls[controls.length - 1]).toHaveFocus();
    rendered.unmount();
    expect(opener).toHaveFocus();
    opener.remove();
  });

  it('拖节点保存位置而不触发聚焦/打开；平移和缩放不保存节点', () => {
    const callbacks = mount();
    const glyph = screen.getByRole('button', { name: '实体：重名' });
    const svg = screen.getByTestId('knowledge-map-svg');
    const initialScale = currentView().scale;
    fireEvent.pointerDown(glyph, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(svg, { clientX: 140, clientY: 110 });
    fireEvent.pointerUp(svg, { clientX: 140, clientY: 110 });
    expect(layout.move).toHaveBeenCalledWith(entity, layout.positions[entity].x + 40 / initialScale, layout.positions[entity].y + 10 / initialScale);
    expect(layout.save).toHaveBeenCalledTimes(1);
    fireEvent.click(glyph);
    fireEvent.doubleClick(glyph);
    expect(glyph).not.toHaveAttribute('data-focused');
    expect(callbacks.onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(svg, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(svg, { clientX: 60, clientY: 10 });
    fireEvent.pointerUp(svg, { clientX: 60, clientY: 10 });
    fireEvent.wheel(svg, { deltaY: 100, clientX: 50, clientY: 50 });
    expect(layout.save).toHaveBeenCalledTimes(1);
    expect(currentView().scale).toBeCloseTo(initialScale * Math.exp(-0.2));
  });

  it('平移缩放、搜索选中其他页后回到入口本页，居中并容纳关联原书，不改坐标', () => {
    graph.edges.push({ id: 'concept-source', source: concept, target: source, conflict: false, relations: [{ source: concept, target: source, kind: 'link' }] });
    layout.positions[concept] = { x: 200, y: 80 };
    layout.positions[source] = { x: 900, y: 400 };
    layout.positions['book:gone'] = { x: 1600, y: 700 };
    const original = structuredClone(layout.positions);
    const rect = vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: screen.queryByLabelText('节点详情') ? 560 : 800, height: 400, x: 0, y: 0, top: 0, left: 0, bottom: 400, right: 800, toJSON() {} }));
    const callbacks = mount();
    const svg = screen.getByTestId('knowledge-map-svg');
    fireEvent.wheel(svg, { deltaY: -300, clientX: 150, clientY: 200 });
    fireEvent.pointerDown(svg, { button: 0, clientX: 50, clientY: 50 });
    fireEvent.pointerMove(svg, { clientX: 200, clientY: 200 });
    fireEvent.pointerUp(svg, { clientX: 200, clientY: 200 });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '重名' } });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    expect(document.querySelector(`[data-node="${entity}"]`)).toHaveAttribute('data-focused', 'true');
    fireEvent.pointerEnter(screen.getByRole('button', { name: '内容总结：来源' }));
    fireEvent.click(screen.getByRole('button', { name: '回到本页' }));
    const fit = fitKnowledgeView(layout.positions, new Set(graph.nodes.map(n => n.id)), 560, 400, layout.positions[concept])!;
    expect(svg.firstElementChild).toHaveAttribute('transform', `translate(${fit.x},${fit.y}) scale(${fit.scale})`);
    expect(layout.positions[concept].x * fit.scale + fit.x).toBeCloseTo(280);
    expect(layout.positions[concept].y * fit.scale + fit.y).toBeCloseTo(200);
    expect((layout.positions['book:gone'].x + 48) * fit.scale + fit.x).toBeLessThanOrEqual(536);
    expect((layout.positions['book:gone'].y + 20) * fit.scale + fit.y).toBeLessThanOrEqual(376);
    expect(document.querySelector(`[data-node="${concept}"]`)).toHaveAttribute('data-focused', 'true');
    expect(document.querySelector('[data-node="book:gone"]')).toHaveAttribute('opacity', '0.25');
    expect(screen.getByRole('combobox')).toHaveValue('');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(layout.positions).toEqual(original);
    expect(layout.move).not.toHaveBeenCalled();
    expect(layout.save).not.toHaveBeenCalled();
    expect(callbacks.onClose).not.toHaveBeenCalled();
    expect(callbacks.onOpenPage).not.toHaveBeenCalled();
    rect.mockRestore();
  });

  it('回到本页恢复全部类型并退出未接入，入口页面不随搜索改变；本页不存在时禁用', () => {
    mount();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '来源' } });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    expect(document.querySelector(`[data-node="${source}"]`)).toHaveAttribute('data-focused', 'true');
    for (const label of ['学习主题', '内容总结', '概念', '实体', '主题页', '书']) fireEvent.click(screen.getByRole('checkbox', { name: label }));
    fireEvent.click(screen.getByRole('checkbox', { name: '只看未接入' }));
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '重名' } });
    fireEvent.click(screen.getByRole('button', { name: '回到本页' }));
    for (const label of ['学习主题', '内容总结', '概念', '实体', '主题页', '书']) expect(screen.getByRole('checkbox', { name: label })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '只看未接入' })).not.toBeChecked();
    expect(screen.getByRole('combobox')).toHaveValue('');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect(document.querySelectorAll('[data-node]')).toHaveLength(graph.nodes.length);
    expect(document.querySelector(`[data-node="${concept}"]`)).toHaveAttribute('data-focused', 'true');
    expect(layout.move).not.toHaveBeenCalled();
    expect(layout.save).not.toHaveBeenCalled();
  });

  it('入口本页已不存在时禁用回到本页', () => {
    graph = { ...graph, nodes: graph.nodes.filter(n => n.id !== concept), edges: [] };
    mount();
    expect(screen.getByRole('button', { name: '回到本页' })).toBeDisabled();
  });

  it('嵌入图hover仅预览，单击固定卡片，查看关系才移动；打开文章由父级导航', () => {
    const slot = document.createElement('div');
    document.body.append(slot);
    const callbacks = { onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn(), onExpand: vi.fn() };
    render(<KnowledgeMap root="/wiki" graph={graph} centerId={concept} canPrune embedded container={slot} {...callbacks} />);
    const before = currentView();
    fireEvent.pointerEnter(screen.getByRole('button', { name: '内容总结：来源' }));
    expect(screen.getByTestId('knowledge-map-hover')).toHaveTextContent('来源摘要');
    expect(currentView()).toEqual(before);
    fireEvent.click(screen.getByRole('button', { name: '内容总结：来源' }));
    expect(currentView()).toEqual(before);
    expect(screen.getByLabelText('节点详情')).toHaveTextContent('来源');
    expect(callbacks.onOpenPage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '查看关系' }));
    const related = currentView();
    expect(related.x + layout.positions[source].x * related.scale).toBeCloseTo(400);
    expect(related.y + layout.positions[source].y * related.scale).toBeCloseTo(240);
    expect(screen.queryByTestId('knowledge-map-hover')).toBeNull();
    expect(document.querySelectorAll('[data-node]')).toHaveLength(graph.nodes.length);
    fireEvent.click(screen.getByRole('button', { name: '打开文章' }));
    expect(callbacks.onOpenPage).toHaveBeenCalledWith('sources/来源.md');
    expect(callbacks.onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '放大知识库地图' }));
    expect(callbacks.onExpand).toHaveBeenCalledOnce();
    expect(layout.move).not.toHaveBeenCalled();
    expect(layout.save).not.toHaveBeenCalled();
    slot.remove();
  });

  it('同实例在小图、大图、暂缺容器之间保留探索位置与缩放，homeRequest才回本页', () => {
    const slot = document.createElement('div');
    document.body.append(slot);
    const rect = vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: SVGSVGElement) {
      const embedded = !!this.closest('[data-knowledge-map="embedded"]');
      return { width: embedded ? 380 : 900, height: embedded ? 330 : 500, x: 0, y: 0, top: 0, left: 0, bottom: 500, right: 900, toJSON() {} };
    });
    const props = { root: '/wiki', graph, centerId: concept, canPrune: true, onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn(), homeRequest: 0 };
    const rendered = render(<KnowledgeMap {...props} embedded container={slot} />);
    fireEvent.click(screen.getByRole('button', { name: '内容总结：来源' }));
    fireEvent.click(screen.getByRole('button', { name: '查看关系' }));
    let svg = screen.getByTestId('knowledge-map-svg');
    fireEvent.wheel(svg, { deltaY: -200, clientX: 100, clientY: 100 });
    fireEvent.pointerDown(svg, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(svg, { clientX: 100, clientY: 40 });
    fireEvent.pointerUp(svg, { clientX: 100, clientY: 40 });
    const small = currentView();
    const world = { x: (190 - small.x) / small.scale, y: (165 - small.y) / small.scale };
    rendered.rerender(<KnowledgeMap {...props} embedded={false} container={slot} />);
    const expanded = currentView();
    expect(expanded.scale).toBe(small.scale);
    expect((450 - expanded.x) / expanded.scale).toBeCloseTo(world.x);
    expect((250 - expanded.y) / expanded.scale).toBeCloseTo(world.y);
    expect(document.querySelector(`[data-node="${source}"]`)).toHaveAttribute('data-focused', 'true');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '重名' } });
    rendered.rerender(<KnowledgeMap {...props} embedded container={null} />);
    expect(screen.queryByTestId('knowledge-map-svg')).toBeNull();
    rendered.rerender(<KnowledgeMap {...props} embedded container={slot} />);
    expect(currentView().scale).toBe(small.scale);
    expect((190 - currentView().x) / currentView().scale).toBeCloseTo(world.x);
    expect((165 - currentView().y) / currentView().scale).toBeCloseTo(world.y);
    svg = screen.getByTestId('knowledge-map-svg');
    fireEvent.wheel(svg, { deltaY: -100, clientX: 100, clientY: 100 });
    expect(currentView().scale).toBeGreaterThan(small.scale);
    rendered.rerender(<KnowledgeMap {...props} embedded={false} container={slot} />);
    expect(screen.getByRole('combobox')).toHaveValue('重名');
    rendered.rerender(<KnowledgeMap {...props} homeRequest={1} embedded container={slot} />);
    const home = currentView();
    expect(home.x + layout.positions[concept].x * home.scale).toBeCloseTo(190);
    expect(home.y + layout.positions[concept].y * home.scale).toBeCloseTo(165);
    expect(document.querySelector(`[data-node="${concept}"]`)).toHaveAttribute('data-focused', 'true');
    expect(layout.move).not.toHaveBeenCalled();
    expect(layout.save).not.toHaveBeenCalled();
    rect.mockRestore();
    slot.remove();
  });

  it('嵌入图不抢输入焦点、不拦截Tab或Esc，缺少容器时也不渲染modal', () => {
    const editor = document.createElement('input');
    const slot = document.createElement('div');
    document.body.append(editor, slot);
    editor.focus();
    const props = { root: '/wiki', graph, centerId: concept, canPrune: true, onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn() };
    const rendered = render(<KnowledgeMap {...props} embedded container={null} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(editor).toHaveFocus();
    rendered.rerender(<KnowledgeMap {...props} embedded container={slot} />);
    expect(editor).toHaveFocus();
    const tab = new KeyboardEvent('keydown', { key: 'Tab', cancelable: true });
    window.dispatchEvent(tab);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(tab.defaultPrevented).toBe(false);
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(document.querySelector('[data-knowledge-map="true"]')).toBeNull();
    editor.remove(); slot.remove();
  });

  it('本小图放大后收回，焦点回到重新挂载的放大按钮', () => {
    const slot = document.createElement('div');
    document.body.append(slot);
    const props = { root: '/wiki', graph, centerId: concept, canPrune: true, onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn(), onExpand: vi.fn() };
    const rendered = render(<KnowledgeMap {...props} embedded container={slot} />);
    const original = screen.getByRole('button', { name: '放大知识库地图' });
    original.focus();
    fireEvent.click(original);
    rendered.rerender(<KnowledgeMap {...props} embedded={false} container={slot} />);
    expect(original.isConnected).toBe(false);
    expect(screen.getByRole('combobox')).toHaveFocus();
    rendered.rerender(<KnowledgeMap {...props} embedded container={slot} />);
    expect(screen.getByRole('button', { name: '放大知识库地图' })).toHaveFocus();
    slot.remove();
  });

  it('收回时容器暂空，等小图重新挂载才恢复焦点；文章导航不抢回焦点', () => {
    const editor = document.createElement('input');
    const slot = document.createElement('div');
    document.body.append(editor, slot);
    const props = { root: '/wiki', graph, centerId: concept, canPrune: true, onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn(), onExpand: vi.fn() };
    editor.focus();
    const rendered = render(<KnowledgeMap {...props} embedded container={slot} />);
    expect(editor).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '放大知识库地图' }));
    rendered.rerender(<KnowledgeMap {...props} embedded={false} container={slot} />);
    rendered.rerender(<KnowledgeMap {...props} embedded container={null} />);
    editor.focus();
    expect(screen.queryByRole('button', { name: '放大知识库地图' })).toBeNull();
    rendered.rerender(<KnowledgeMap {...props} embedded container={slot} />);
    expect(screen.getByRole('button', { name: '放大知识库地图' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '放大知识库地图' }));
    rendered.rerender(<KnowledgeMap {...props} embedded={false} container={slot} />);
    fireEvent.click(screen.getByRole('button', { name: '打开文章' }));
    editor.focus();
    rendered.rerender(<KnowledgeMap {...props} embedded container={slot} />);
    expect(editor).toHaveFocus();
    editor.remove(); slot.remove();
  });

  it('输出无引用保留同高空态与实例；首次引用fit，后续引用保留视野，删完回空态', () => {
    const slot = document.createElement('div');
    document.body.append(slot);
    const outputId = 'page:输出/文章.md';
    const output: OutputMapContext = { citedRels: new Set(), citedBlocks: new Map(), onCite: vi.fn(), onBrowse: vi.fn() };
    const props = { root: '/wiki', graph, centerId: outputId, canPrune: true, onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn(), embedded: true, container: slot };
    const rendered = render(<KnowledgeMap {...props} output={output} />);
    expect(layoutHook).toHaveBeenLastCalledWith('/wiki', graph, true, true);
    const svg = screen.getByTestId('knowledge-map-svg');
    const shellClass = screen.getByRole('region').className;
    expect(svg).not.toBeVisible();
    expect(screen.getByTestId('output-map-empty')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '浏览知识库' }));
    expect(output.onBrowse).toHaveBeenCalledOnce();
    rendered.rerender(<KnowledgeMap {...props} output={{ ...output, citedRels: new Set(['concepts/重名.md']) }} />);
    expect(layoutHook).toHaveBeenLastCalledWith('/wiki', graph, true, false);
    expect(screen.getByTestId('knowledge-map-svg')).toBe(svg);
    expect(svg).toBeVisible();
    expect(screen.getByRole('region').className).toBe(shellClass);
    const first = currentView();
    expect(first.x + layout.positions[outputId].x * first.scale).toBeCloseTo(400);
    expect(first.y + layout.positions[outputId].y * first.scale).toBeCloseTo(240);
    fireEvent.click(screen.getByRole('button', { name: '实体：重名' }));
    fireEvent.wheel(svg, { deltaY: -100, clientX: 100, clientY: 100 });
    const explored = currentView();
    rendered.rerender(<KnowledgeMap {...props} output={{ ...output, citedRels: new Set(['concepts/重名.md', 'sources/来源.md']) }} />);
    expect(currentView()).toEqual(explored);
    expect(document.querySelector(`[data-node="${entity}"]`)).toHaveAttribute('data-focused', 'true');
    rendered.rerender(<KnowledgeMap {...props} output={output} />);
    expect(layoutHook).toHaveBeenLastCalledWith('/wiki', graph, true, true);
    expect(svg).not.toBeVisible();
    expect(screen.getByTestId('output-map-empty')).toBeVisible();
    expect(layout.move).not.toHaveBeenCalled();
    expect(layout.save).not.toHaveBeenCalled();
    slot.remove();
  });

  it('输出引用状态只看本篇，已引用也可重复插入，书和本输出无引用操作', () => {
    graph.nodes.find(n => n.id === concept)!.outputCitations = 99;
    const output: OutputMapContext = { citedRels: new Set(['sources/来源.md']), citedBlocks: new Map(), onCite: vi.fn(), onBrowse: vi.fn() };
    const props = { root: '/wiki', graph, centerId: 'page:输出/文章.md', canPrune: true, onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn() };
    const rendered = render(<KnowledgeMap {...props} output={output} />);
    fireEvent.click(screen.getByRole('button', { name: '概念：重名' }));
    expect(screen.getByText('本篇未引用')).toBeVisible();
    expect(screen.queryByText(/99 篇主题页/)).toBeNull();
    expect(document.querySelector(`[data-node="${concept}"]`)).toHaveAttribute('data-cited', 'false');
    const cite = screen.getByRole('button', { name: '引用进正文' });
    expect(fireEvent.mouseDown(cite)).toBe(false);
    fireEvent.click(cite); fireEvent.click(cite);
    expect(output.onCite).toHaveBeenCalledTimes(2);
    expect(output.onCite).toHaveBeenLastCalledWith(graph.nodes.find(n => n.id === concept)!.page);
    rendered.rerender(<KnowledgeMap {...props} output={{ ...output, citedRels: new Set(['sources/来源.md', 'concepts/重名.md']) }} />);
    expect(screen.getByText('本篇已引用')).toBeVisible();
    expect(screen.getByRole('button', { name: '引用进正文' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '引用进正文' }));
    expect(output.onCite).toHaveBeenCalledTimes(3);
    expect(document.querySelector(`[data-node="${concept}"]`)).toHaveAttribute('data-cited', 'true');
    fireEvent.click(screen.getByRole('button', { name: /书：原书已不可用/ }));
    expect(screen.queryByRole('button', { name: '引用进正文' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '主题页：文章' }));
    expect(screen.queryByRole('button', { name: '引用进正文' })).toBeNull();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('仅读取焦点已引用页的首block，切根和mtime更新时不接受迟到原文', async () => {
    const pending: Array<(text: string) => void> = [];
    fileRead.mockImplementation(() => new Promise<string>(resolve => pending.push(resolve)));
    const output: OutputMapContext = { citedRels: new Set(['concepts/重名.md', 'sources/来源.md']), citedBlocks: new Map([['concepts/重名.md', ['aaaa', 'bbbb']], ['sources/来源.md', ['cccc']]]), onCite: vi.fn(), onBrowse: vi.fn() };
    const props = { root: '/wiki', graph, centerId: 'page:输出/文章.md', canPrune: true, onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn(), output };
    const rendered = render(<KnowledgeMap {...props} />);
    expect(fileRead).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '概念：重名' }));
    expect(fileRead).toHaveBeenCalledWith('/wiki', 'concepts/重名.md');
    await act(async () => pending[0]('第一段原文 ^aaaa\n\n第二段原文 ^bbbb'));
    expect(screen.getByLabelText('已引用原文片段')).toHaveTextContent('第一段原文');
    expect(screen.getByLabelText('已引用原文片段')).not.toHaveTextContent('第二段原文');
    fireEvent.click(screen.getByRole('button', { name: '实体：重名' }));
    expect(screen.queryByLabelText('已引用原文片段')).toBeNull();
    expect(fileRead).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '内容总结：来源' }));
    rendered.rerender(<KnowledgeMap {...props} root="/other" />);
    fireEvent.click(screen.getByRole('button', { name: '概念：重名' }));
    expect(fileRead).toHaveBeenLastCalledWith('/other', 'concepts/重名.md');
    await act(async () => pending[1]('旧根迟到原文 ^cccc'));
    expect(screen.queryByLabelText('已引用原文片段')).toBeNull();
    await act(async () => pending[2]('新根正确原文 ^aaaa'));
    expect(screen.getByLabelText('已引用原文片段')).toHaveTextContent('新根正确原文');
    const refreshed = { ...graph, nodes: graph.nodes.map(n => n.id === concept ? { ...n, page: { ...n.page!, mtimeMs: 500 } } : n) };
    rendered.rerender(<KnowledgeMap {...props} graph={refreshed} root="/other" />);
    expect(screen.queryByLabelText('已引用原文片段')).toBeNull();
    await waitFor(() => expect(pending).toHaveLength(4));
    await act(async () => pending[3]('新版原文 ^aaaa'));
    expect(screen.getByLabelText('已引用原文片段')).toHaveTextContent('新版原文');
  });

  it('大图点引用交父级收回后插入，不把焦点拉回放大按钮', () => {
    const editor = document.createElement('input');
    const slot = document.createElement('div');
    document.body.append(editor, slot);
    const output: OutputMapContext = { citedRels: new Set(['concepts/重名.md']), citedBlocks: new Map(), onCite: vi.fn(), onBrowse: vi.fn() };
    const props = { root: '/wiki', graph, centerId: 'page:输出/文章.md', canPrune: true, onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn(), onExpand: vi.fn(), output };
    const rendered = render(<KnowledgeMap {...props} embedded container={slot} />);
    fireEvent.click(screen.getByRole('button', { name: '放大知识库地图' }));
    rendered.rerender(<KnowledgeMap {...props} embedded={false} container={slot} />);
    fireEvent.click(screen.getByRole('button', { name: '概念：重名' }));
    fireEvent.click(screen.getByRole('button', { name: '引用进正文' }));
    expect(output.onCite).toHaveBeenCalledOnce();
    rendered.rerender(<KnowledgeMap {...props} embedded container={slot} />);
    editor.focus();
    expect(editor).toHaveFocus();
    expect(screen.getByRole('button', { name: '放大知识库地图' })).not.toHaveFocus();
    editor.remove(); slot.remove();
  });

  it('空输出大图的Tab循环不进入保留但隐藏的地图控件', () => {
    const output: OutputMapContext = { citedRels: new Set(), citedBlocks: new Map(), onCite: vi.fn(), onBrowse: vi.fn() };
    render(<KnowledgeMap root="/wiki" graph={graph} centerId="page:输出/文章.md" canPrune output={output} onClose={vi.fn()} onOpenPage={vi.fn()} onOpenBook={vi.fn()} />);
    const close = screen.getByRole('button', { name: '关闭知识库地图' });
    const browse = screen.getByRole('button', { name: '浏览知识库' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Tab', shiftKey: true });
    expect(browse).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Tab' });
    expect(close).toHaveFocus();
    expect(screen.getByTestId('knowledge-map-svg')).not.toBeVisible();
  });
});
