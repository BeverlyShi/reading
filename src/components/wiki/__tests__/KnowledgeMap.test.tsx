import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Profiler, useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildRelationMap } from '@/services/wiki/relationMap';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import type { GraphPositions, RelationMap } from '@/services/wiki/relationMapTypes';
import { satellitePositions } from '@/services/wiki/satellites';
import { topicRegionRect } from '@/services/wiki/topicRegions';
const layout = vi.hoisted(() => ({ positions: {} as Record<string, { x: number; y: number }>, busy: false, error: null, move: vi.fn(), moveMany: vi.fn(), save: vi.fn(), retry: vi.fn() }));
const layoutHook = vi.hoisted(() => vi.fn());
const fileRead = vi.hoisted(() => vi.fn());
vi.mock('../useKnowledgeMapLayout', async importOriginal => ({ ...(await importOriginal<typeof import('../useKnowledgeMapLayout')>()), useKnowledgeMapLayout: layoutHook }));
import { layoutInputOf } from '../useKnowledgeMapLayout';
vi.mock('@/services/wiki/wikiService', async importOriginal => ({ ...await importOriginal<typeof import('@/services/wiki/wikiService')>(), readFile: fileRead }));
import { fitKnowledgeView, KnowledgeMap, knowledgeNeighborhood, visibleKnowledgeNodes, type OutputMapContext } from '../KnowledgeMap';
import { GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH } from '../GraphNodeGlyph';

let graph: RelationMap;
const source = 'page:excerpts/来源.md';
const concept = 'page:concepts/重名.md';
const entity = 'page:entities/重名.md';

/**
 * requestAnimationFrame 换成可手动冲掉的队列（不冲也会照常 16ms 后跑）：地图一帧最多整张重画一次，
 * 测试里连着两次跨档缩放要先把上一帧冲掉，才和真实里隔了几帧的操作一样
 */
const frames = new Map<number, { cb: FrameRequestCallback; timer: ReturnType<typeof setTimeout> }>();
let nextFrame = 1;
function flushFrames() {
  const pending = [...frames.values()];
  frames.clear();
  act(() => { for (const { cb, timer } of pending) { clearTimeout(timer); cb(performance.now()); } });
}

beforeEach(async () => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, { cb, timer: setTimeout(() => { frames.delete(id); cb(performance.now()); }, 16) });
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => { clearTimeout(frames.get(id)?.timer); frames.delete(id); });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('PointerEvent', MouseEvent);
  Element.prototype.setPointerCapture = vi.fn();
  Element.prototype.releasePointerCapture = vi.fn();
  Element.prototype.hasPointerCapture = vi.fn(() => false);
  const files: Record<string, string> = {
    'excerpts/来源.md': '---\nbook_id: gone\n---\n来源摘要',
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
    graph.edges.push({ id: `${a}-${b}`, source: a, target: b, relations: [{ source: a, target: b, kind: 'link' }] });
  }
  layout.positions = Object.fromEntries(graph.nodes.map((n, i) => [n.id, { x: 50 + i * 150, y: 80 }]));
  layout.move.mockClear(); layout.moveMany.mockClear(); layout.save.mockClear();
  layoutHook.mockReset().mockImplementation(() => layout);
  fileRead.mockReset().mockResolvedValue('');
});
afterEach(() => { frames.clear(); vi.unstubAllGlobals(); });

function mount() {
  const callbacks = { onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn() };
  render(<KnowledgeMap root="/wiki" graph={graph} centerId={concept} canPrune {...callbacks} />);
  return callbacks;
}

const topic = 'page:questions/投资.md';
const article = 'page:输出/文章.md';

/** 主题「投资」收录了 gone 这本书，文章挂在它下面：成员 = 书、书的摘录、文章、文章链接的概念 */
function addTopic() {
  const base = graph.nodes.find(n => n.id === concept)!.page!;
  graph.nodes.push({ id: topic, type: 'question', title: '投资', summary: '', page: { ...base, rel: 'questions/投资.md', type: 'question', title: '投资' }, available: true, outputCitations: 0 });
  graph.edges.push(
    { id: 'q-book', source: topic, target: 'book:gone', relations: [{ source: topic, target: 'book:gone', kind: 'includes' }] },
    { id: 'q-out', source: topic, target: article, relations: [{ source: topic, target: article, kind: 'includes' }] },
  );
  layout.positions[topic] = { x: 400, y: 300 };
}

function regionRect(id: string) {
  const rect = document.querySelector(`[data-topic-region="${id}"]`)!;
  const [x, y, width, height] = ['x', 'y', 'width', 'height'].map(name => Number(rect.getAttribute(name)));
  return { x, y, width, height };
}

/** 画面上的坐标：布局坐标 + 卫星（摘录）贴原文的派生坐标 */
const placed = () => ({ ...layout.positions, ...satellitePositions(graph, layout.positions) });

function currentView() {
  const value = screen.getByTestId('knowledge-map-svg').firstElementChild!.getAttribute('transform')!;
  const [, x, y, scale] = value.match(/translate\(([^,]+),([^)]+)\) scale\(([^)]+)\)/)!;
  return { x: Number(x), y: Number(y), scale: Number(scale) };
}

const typeTrigger = () => screen.getByRole('button', { name: /^类型/ });
const topicTrigger = () => screen.getByRole('button', { name: /^主题:/ });

/** 打开类型下拉（已开着就直接用），返回菜单 */
async function typeMenu() {
  const opened = screen.queryAllByRole('menu').find(menu => within(menu).queryAllByRole('menuitemcheckbox').length);
  if (opened) return opened;
  fireEvent.click(typeTrigger());
  return waitFor(() => screen.getAllByRole('menu').find(menu => within(menu).queryAllByRole('menuitemcheckbox').length)!);
}

/** 在类型下拉里勾 / 取消一类 */
async function toggleType(...labels: string[]) {
  const menu = await typeMenu();
  for (const label of labels) fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: label }));
}

const ALL_LABELS = ['原文', '总结', '概念', '实体', '摘录', '主题'];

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
    expect(within(region).getByRole('button', { name: /^类型/ })).toHaveTextContent('类型:全部');
    expect(within(region).getByRole('button', { name: /^主题:/ })).toHaveTextContent('主题:全部');
    expect(within(region).queryByLabelText('节点详情')).toBeNull();
    expect(document.querySelector('[data-focused="true"]')).toBeNull();
    fireEvent.click(within(region).getByRole('button', { name: '摘录：来源' }));
    fireEvent.click(within(region).getByRole('button', { name: '打开' }));
    expect(callbacks.onOpenPage).toHaveBeenCalledWith('excerpts/来源.md');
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
    const tiny = fitKnowledgeView(placed(), all, 900, 40);
    expect(tiny).toBeNull();

    resize({ width: 900, height: 650 });
    const fit = fitKnowledgeView(placed(), all, 900, 650)!;
    expect(currentView()).toEqual(fit);

    resize({ width: 1200, height: 650 });
    const wider = fitKnowledgeView(placed(), all, 1200, 650)!;
    expect(currentView()).toEqual(wider);

    const svg = screen.getByTestId('knowledge-map-svg');
    fireEvent.pointerDown(svg, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(svg, { clientX: 80, clientY: 30 });
    fireEvent.pointerUp(svg, { clientX: 80, clientY: 30 });
    const panned = currentView();
    expect(panned).not.toEqual(wider);

    resize({ width: 800, height: 500 });
    const afterResize = currentView();
    expect(afterResize).not.toEqual(fitKnowledgeView(placed(), all, 800, 500));
    expect(afterResize.scale).toBe(panned.scale);
    rect.mockRestore();
    slot.remove();
  });

  it('取景给了最低倍率：装得下照装（不超过 1），装不下夹到最低倍率', () => {
    const near = { a: { x: 0, y: 0 }, b: { x: 100, y: 40 } };
    const fits = fitKnowledgeView(near, new Set(['a', 'b']), 360, 460, near.a, 0.75)!;
    expect(fits.scale).toBeLessThanOrEqual(1);
    expect(fits.scale).toBeGreaterThanOrEqual(0.75);
    expect(fits).toEqual(fitKnowledgeView(near, new Set(['a', 'b']), 360, 460, near.a));
    const far = { a: { x: 0, y: 0 }, b: { x: 3000, y: 2000 } };
    expect(fitKnowledgeView(far, new Set(['a', 'b']), 360, 460, far.a)!.scale).toBeLessThan(0.2);
    const clamped = fitKnowledgeView(far, new Set(['a', 'b']), 360, 460, far.a, 0.75)!;
    expect(clamped.scale).toBe(0.75);
    // 本篇仍在正中
    expect(clamped.x).toBe(180);
    expect(clamped.y).toBe(230);
  });

  it('强调范围：画整张图，范围外的节点、区域与线淡成背景，仍可点', () => {
    addTopic();
    const slot = document.createElement('div');
    document.body.append(slot);
    render(<KnowledgeMap root="/wiki" graph={graph} centerId={entity} canPrune embedded bare container={slot} emphasis={knowledgeNeighborhood(graph, entity)} onClose={vi.fn()} onOpenPage={vi.fn()} onOpenBook={vi.fn()} />);
    // 范围外的节点照样画出来，外面包一层淡化
    const far = document.querySelector(`[data-node="${article}"]`)!;
    expect(far).toBeInTheDocument();
    expect(far.parentElement).toHaveAttribute('data-background');
    expect(far.parentElement).toHaveAttribute('opacity', '0.28');
    expect(document.querySelector(`[data-node="${concept}"]`)!.parentElement).not.toHaveAttribute('data-background');
    expect(document.querySelector(`[data-topic-region="${topic}"]`)).toHaveAttribute('opacity', '0.28');
    expect(document.querySelector(`[data-topic-label="${topic}"]`)).toHaveAttribute('opacity', '0.28');
    const lines = [...document.querySelectorAll('line:not([data-stem])')];
    const backgroundLine = lines.find(line => line.textContent?.includes('文章'))!;
    expect(backgroundLine).toHaveAttribute('data-background', 'true');
    const nearLine = lines.find(line => !line.hasAttribute('data-background'));
    expect(nearLine).toBeTruthy();
    // 背景节点仍可点出详情
    fireEvent.click(far);
    expect(screen.getByLabelText('节点详情')).toHaveTextContent('文章');
    slot.remove();
  });

  it('局部图：屏外邻居出指引签，点签把它平移到中心并聚焦、不弹卡片', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
    const rect = vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: 360, height: 460, x: 0, y: 0, top: 0, left: 0, bottom: 460, right: 360, toJSON() {} }));
    layout.positions = Object.fromEntries(graph.nodes.map(n => [n.id, { x: 0, y: 0 }]));
    layout.positions[concept] = { x: 0, y: 0 };
    layout.positions[entity] = { x: 4000, y: 0 };
    layout.positions[article] = { x: 60, y: 60 };
    const slot = document.createElement('div');
    document.body.append(slot);
    render(<KnowledgeMap root="/wiki" graph={graph} centerId={concept} canPrune embedded bare container={slot} emphasis={knowledgeNeighborhood(graph, concept)} onClose={vi.fn()} onOpenPage={vi.fn()} onOpenBook={vi.fn()} />);
    expect(currentView().scale).toBe(0.75);
    // 实体远在右边：签贴在右边；文章就在旁边，不出签
    const pin = screen.getByRole('button', { name: '定位到：重名' });
    expect(pin).toHaveAttribute('data-edge', 'right');
    expect(pin).toHaveTextContent('实体');
    expect(pin).not.toHaveTextContent(/\d/);
    expect(screen.queryByRole('button', { name: '定位到：文章' })).toBeNull();
    fireEvent.click(pin);
    const view = currentView();
    expect(view.scale).toBe(0.75);
    expect(4000 * view.scale + view.x).toBeCloseTo(180);
    expect(document.querySelector(`[data-node="${entity}"]`)).toHaveAttribute('data-focused', 'true');
    expect(screen.queryByLabelText('节点详情')).toBeNull();
    // 平移走之后本篇出屏，签换成「本篇」
    expect(screen.getByRole('button', { name: '定位到：重名' })).toHaveTextContent('本篇');
    rect.mockRestore();
    slot.remove();
  });

  it('可见节点只按类型筛选', () => {
    const allTypes = new Set(graph.nodes.map(n => n.type));
    expect(visibleKnowledgeNodes(graph, allTypes).size).toBe(graph.nodes.length);
    expect([...visibleKnowledgeNodes(graph, new Set(['concept']))]).toEqual([concept]);
  });

  it('类型筛选为空时保持原视口', async () => {
    mount();
    const group = screen.getByTestId('knowledge-map-svg').firstElementChild!;
    const previous = group.getAttribute('transform');
    await toggleType(...ALL_LABELS);
    expect(group).toHaveAttribute('transform', previous);
    expect(screen.getByText('当前类型筛选下没有结果')).toBeVisible();
    expect(fitKnowledgeView({}, new Set(), 800, 400)).toBeNull();
  });

  it('搜索重名候选带路径，定位被隐藏的页面时恢复类型', async () => {
    mount();
    await toggleType('概念');
    expect(typeTrigger()).toHaveTextContent('类型:部分');
    const search = screen.getByRole('combobox');
    fireEvent.change(search, { target: { value: '重名' } });
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(screen.getByText('concepts/重名.md')).toBeVisible();
    fireEvent.keyDown(search, { key: 'Enter' });
    expect(typeTrigger()).toHaveTextContent('类型:全部');
    expect(document.querySelector(`[data-node="${concept}"]`)).toHaveAttribute('data-focused', 'true');
  });

  it('类型下拉六项默认全勾、按钮写「全部」；关掉「总结」藏起主题总结、按钮写「部分」，再勾回来都回来；「全部显示」全勾回来', async () => {
    mount();
    expect(typeTrigger()).toHaveTextContent('类型:全部');
    const menu = await typeMenu();
    expect(within(menu).getAllByRole('menuitemcheckbox').map(item => item.textContent)).toEqual(ALL_LABELS);
    for (const label of ALL_LABELS) expect(within(menu).getByRole('menuitemcheckbox', { name: label })).toHaveAttribute('aria-checked', 'true');
    const summaries = ['page:输出/文章.md'];
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: '总结' }));
    expect(within(menu).getByRole('menuitemcheckbox', { name: '总结' })).toHaveAttribute('aria-checked', 'false');
    expect(typeTrigger()).toHaveTextContent('类型:部分');
    for (const id of summaries) expect(document.querySelector(`[data-node="${id}"]`)).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: '总结' }));
    for (const id of summaries) expect(document.querySelector(`[data-node="${id}"]`)).toBeTruthy();
    expect(typeTrigger()).toHaveTextContent('类型:全部');
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: '概念' }));
    fireEvent.click(within(menu).getByRole('menuitemcheckbox', { name: '实体' }));
    expect(document.querySelector(`[data-node="${concept}"]`)).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitem', { name: '全部显示' }));
    expect(typeTrigger()).toHaveTextContent('类型:全部');
    expect(document.querySelector(`[data-node="${concept}"]`)).toBeTruthy();
  });

  it('详情卡贴着节点：首行写分类与挂在哪，按钮只有打开与查看关系；点空白收起', () => {
    graph.nodes.push({ id: 'page:questions/投资.md', type: 'question', title: '投资', summary: '', available: true, outputCitations: 0 });
    graph.edges.push({ id: 'q-out', source: 'page:questions/投资.md', target: 'page:输出/文章.md', relations: [{ source: 'page:questions/投资.md', target: 'page:输出/文章.md', kind: 'includes' }] });
    layout.positions['page:questions/投资.md'] = { x: 900, y: 80 };
    mount();
    // 打开时默认聚焦本页，但卡片要用户点了节点才出
    expect(document.querySelector(`[data-node="${concept}"]`)).toHaveAttribute('data-focused', 'true');
    expect(screen.queryByLabelText('节点详情')).toBeNull();
    fireEvent.click(document.querySelector(`[data-node="${concept}"]`)!);
    expect(within(screen.getByLabelText('节点详情')).getByText('概念')).toBeInTheDocument();
    expect(screen.getByLabelText('节点详情')).not.toHaveTextContent('·');
    fireEvent.click(screen.getByRole('button', { name: '总结：文章' }));
    expect(within(screen.getByLabelText('节点详情')).getByText('总结 · 投资')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '摘录：来源' }));
    const detail = within(screen.getByLabelText('节点详情'));
    expect(detail.getByText('摘录 · 原书已不可用（gone）')).toBeInTheDocument();
    expect(detail.getAllByRole('button').map(b => b.textContent)).toEqual(['打开', '查看关系']);
    expect(detail.queryByText('全部关联')).toBeNull();
    expect(screen.getByLabelText('节点详情').style.left).toMatch(/px$/);
    fireEvent.click(screen.getByTestId('knowledge-map-svg'));
    expect(screen.queryByLabelText('节点详情')).toBeNull();
  });

  it('放大缩小按钮以画布中心缩放，比例夹在 0.15–3', () => {
    mount();
    const start = currentView().scale;
    fireEvent.click(screen.getByRole('button', { name: '放大' }));
    expect(currentView().scale).toBeCloseTo(start * 1.25);
    fireEvent.click(screen.getByRole('button', { name: '缩小' }));
    fireEvent.click(screen.getByRole('button', { name: '缩小' }));
    expect(currentView().scale).toBeCloseTo(start / 1.25);
    for (let i = 0; i < 30; i += 1) fireEvent.click(screen.getByRole('button', { name: '放大' }));
    expect(currentView().scale).toBe(3);
    for (let i = 0; i < 40; i += 1) fireEvent.click(screen.getByRole('button', { name: '缩小' }));
    expect(currentView().scale).toBe(0.15);
  });

  it('单击只聚焦；详情打开、双击均导航；灰态书保留详情且不能打开', () => {
    const callbacks = mount();
    fireEvent.click(screen.getByRole('button', { name: '摘录：来源' }));
    expect(callbacks.onOpenPage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '打开' }));
    expect(callbacks.onClose).not.toHaveBeenCalled();
    expect(callbacks.onOpenPage).toHaveBeenCalledWith('excerpts/来源.md');
    fireEvent.doubleClick(screen.getByRole('button', { name: '实体：重名' }));
    expect(callbacks.onOpenPage).toHaveBeenLastCalledWith('entities/重名.md');
    fireEvent.click(screen.getByRole('button', { name: /原文：原书已不可用/ }));
    expect(screen.getByRole('button', { name: '打开' })).toBeDisabled();
    fireEvent.doubleClick(screen.getByRole('button', { name: /原文：原书已不可用/ }));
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

  it('定位恢复详情栏后以实际画布中心居中', async () => {
    const rect = vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: screen.queryByLabelText('节点详情') ? 560 : 800, height: 400, x: 0, y: 0, top: 0, left: 0, bottom: 400, right: 800, toJSON() {} }));
    mount();
    await toggleType('概念');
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
    // 未归类框只有一行高，横着拖才不会被夹回框里
    fireEvent.pointerDown(glyph, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(svg, { clientX: 140, clientY: 100 });
    fireEvent.pointerUp(svg, { clientX: 140, clientY: 100 });
    expect(layout.move).toHaveBeenCalledWith(entity, layout.positions[entity].x + 40 / initialScale, layout.positions[entity].y);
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

  it('把主题成员拖到远处：夹在其他成员撑出的主题框里，框不被拖大', () => {
    addTopic();
    mount();
    const svg = screen.getByTestId('knowledge-map-svg');
    const others = [layout.positions['book:gone']];
    const before = topicRegionRect(others, layout.positions[topic]);
    fireEvent.pointerDown(screen.getByRole('button', { name: '总结：文章' }), { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(svg, { clientX: 3000, clientY: 2000 });
    fireEvent.pointerUp(svg, { clientX: 3000, clientY: 2000 });
    const [id, x, y] = layout.move.mock.lastCall!;
    expect(id).toBe(article);
    expect(x - GRAPH_NODE_WIDTH / 2).toBeGreaterThanOrEqual(before.x);
    expect(x + GRAPH_NODE_WIDTH / 2).toBeLessThanOrEqual(before.x + before.width);
    expect(y - GRAPH_NODE_HEIGHT / 2).toBeGreaterThanOrEqual(before.y);
    expect(y + GRAPH_NODE_HEIGHT / 2).toBeLessThanOrEqual(before.y + before.height);
    // 只剩一个其他成员时框是最小框、以成员为中心，会挪一点，但不会变大
    const after = topicRegionRect([...others, { x, y }], layout.positions[topic]);
    expect([after.width, after.height]).toEqual([before.width, before.height]);
    expect(layout.save).toHaveBeenCalledTimes(1);
  });

  it('平移缩放、搜索选中其他页后回到入口本页，居中并容纳关联原书，不改坐标', () => {
    graph.edges.push({ id: 'concept-source', source: concept, target: source, relations: [{ source: concept, target: source, kind: 'link' }] });
    layout.positions[concept] = { x: 200, y: 80 };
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
    fireEvent.pointerEnter(screen.getByRole('button', { name: '总结：文章' }));
    fireEvent.click(screen.getByRole('button', { name: '回到本页' }));
    // 回到本页不弹卡片，画布不让出卡片的位置：按整宽 800 取景；倍率不缩到 0.75 以下，装不下的原书留在屏外出指引签
    expect(screen.queryByLabelText('节点详情')).toBeNull();
    const fit = fitKnowledgeView(placed(), new Set(graph.nodes.map(n => n.id)), 800, 400, layout.positions[concept], 0.75)!;
    expect(fit.scale).toBe(0.75);
    expect(svg.firstElementChild).toHaveAttribute('transform', `translate(${fit.x},${fit.y}) scale(${fit.scale})`);
    expect(layout.positions[concept].x * fit.scale + fit.x).toBeCloseTo(400);
    expect(layout.positions[concept].y * fit.scale + fit.y).toBeCloseTo(200);
    expect((layout.positions['book:gone'].x + GRAPH_NODE_WIDTH / 2) * fit.scale + fit.x).toBeGreaterThan(800);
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

  it('回到本页恢复全部类型，入口页面不随搜索改变；本页不存在时禁用', async () => {
    mount();
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '来源' } });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    expect(document.querySelector(`[data-node="${source}"]`)).toHaveAttribute('data-focused', 'true');
    await toggleType(...ALL_LABELS);
    expect(typeTrigger()).toHaveTextContent('类型:部分');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '重名' } });
    fireEvent.click(screen.getByRole('button', { name: '回到本页' }));
    expect(typeTrigger()).toHaveTextContent('类型:全部');
    for (const label of ALL_LABELS) expect(within(await typeMenu()).getByRole('menuitemcheckbox', { name: label })).toHaveAttribute('aria-checked', 'true');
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

  it('嵌入图默认不弹卡片，hover仅预览，单击才出卡片，查看关系才移动；打开文章由父级导航', () => {
    const slot = document.createElement('div');
    document.body.append(slot);
    const callbacks = { onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn(), onExpand: vi.fn() };
    render(<KnowledgeMap root="/wiki" graph={graph} centerId={concept} canPrune embedded container={slot} {...callbacks} />);
    const before = currentView();
    fireEvent.pointerEnter(screen.getByRole('button', { name: '摘录：来源' }));
    expect(screen.queryByTestId('knowledge-map-hover')).toBeNull();
    expect(screen.queryByLabelText('节点详情')).toBeNull();
    expect(currentView()).toEqual(before);
    fireEvent.click(screen.getByRole('button', { name: '摘录：来源' }));
    expect(currentView()).toEqual(before);
    expect(screen.getByLabelText('节点详情')).toHaveTextContent('来源');
    expect(callbacks.onOpenPage).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '查看关系' }));
    const related = currentView();
    expect(related.x + placed()[source].x * related.scale).toBeCloseTo(400);
    expect(related.y + placed()[source].y * related.scale).toBeCloseTo(240);
    expect(document.querySelectorAll('[data-node]')).toHaveLength(graph.nodes.length);
    fireEvent.click(screen.getByRole('button', { name: '打开' }));
    expect(callbacks.onOpenPage).toHaveBeenCalledWith('excerpts/来源.md');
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
    fireEvent.click(screen.getByRole('button', { name: '实体：重名' }));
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
    expect(document.querySelector(`[data-node="${entity}"]`)).toHaveAttribute('data-focused', 'true');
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
    fireEvent.click(document.querySelector(`[data-node="${concept}"]`)!);
    fireEvent.click(screen.getByRole('button', { name: '打开' }));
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
    expect(layoutHook).toHaveBeenLastCalledWith('/wiki', expect.anything(), true, true);
    const svg = screen.getByTestId('knowledge-map-svg');
    const shellClass = screen.getByRole('region').className;
    expect(svg).not.toBeVisible();
    expect(screen.getByTestId('output-map-empty')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '浏览知识库' }));
    expect(output.onBrowse).toHaveBeenCalledOnce();
    rendered.rerender(<KnowledgeMap {...props} output={{ ...output, citedRels: new Set(['concepts/重名.md']) }} />);
    expect(layoutHook).toHaveBeenLastCalledWith('/wiki', expect.anything(), true, false);
    expect(screen.getByTestId('knowledge-map-svg')).toBe(svg);
    expect(svg).toBeVisible();
    expect(screen.getByRole('region').className).toBe(shellClass);
    const first = currentView();
    expect(first.x + layout.positions[outputId].x * first.scale).toBeCloseTo(400);
    expect(first.y + layout.positions[outputId].y * first.scale).toBeCloseTo(240);
    fireEvent.click(screen.getByRole('button', { name: '实体：重名' }));
    fireEvent.wheel(svg, { deltaY: -100, clientX: 100, clientY: 100 });
    const explored = currentView();
    rendered.rerender(<KnowledgeMap {...props} output={{ ...output, citedRels: new Set(['concepts/重名.md', 'excerpts/来源.md']) }} />);
    expect(currentView()).toEqual(explored);
    expect(document.querySelector(`[data-node="${entity}"]`)).toHaveAttribute('data-focused', 'true');
    rendered.rerender(<KnowledgeMap {...props} output={output} />);
    expect(layoutHook).toHaveBeenLastCalledWith('/wiki', expect.anything(), true, true);
    expect(svg).not.toBeVisible();
    expect(screen.getByTestId('output-map-empty')).toBeVisible();
    expect(layout.move).not.toHaveBeenCalled();
    expect(layout.save).not.toHaveBeenCalled();
    slot.remove();
  });

  it('输出引用状态只看本篇，已引用也可重复插入，书和本输出无引用操作', () => {
    graph.nodes.find(n => n.id === concept)!.outputCitations = 99;
    const output: OutputMapContext = { citedRels: new Set(['excerpts/来源.md']), citedBlocks: new Map(), onCite: vi.fn(), onBrowse: vi.fn() };
    const props = { root: '/wiki', graph, centerId: 'page:输出/文章.md', canPrune: true, onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn() };
    const rendered = render(<KnowledgeMap {...props} output={output} />);
    fireEvent.click(screen.getByRole('button', { name: '概念：重名' }));
    expect(screen.getByText('本篇未引用')).toBeVisible();
    expect(document.querySelector(`[data-node="${concept}"]`)).toHaveAttribute('data-cited', 'false');
    const cite = screen.getByRole('button', { name: '引用进正文' });
    expect(fireEvent.mouseDown(cite)).toBe(false);
    fireEvent.click(cite); fireEvent.click(cite);
    expect(output.onCite).toHaveBeenCalledTimes(2);
    expect(output.onCite).toHaveBeenLastCalledWith(graph.nodes.find(n => n.id === concept)!.page);
    rendered.rerender(<KnowledgeMap {...props} output={{ ...output, citedRels: new Set(['excerpts/来源.md', 'concepts/重名.md']) }} />);
    expect(screen.getByText('本篇已引用')).toBeVisible();
    expect(screen.getByRole('button', { name: '引用进正文' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '引用进正文' }));
    expect(output.onCite).toHaveBeenCalledTimes(3);
    expect(document.querySelector(`[data-node="${concept}"]`)).toHaveAttribute('data-cited', 'true');
    fireEvent.click(screen.getByRole('button', { name: /原文：原书已不可用/ }));
    expect(screen.queryByRole('button', { name: '引用进正文' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '总结：文章' }));
    expect(screen.queryByRole('button', { name: '引用进正文' })).toBeNull();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('仅读取焦点已引用页的首block，切根和mtime更新时不接受迟到原文', async () => {
    const pending: Array<(text: string) => void> = [];
    fileRead.mockImplementation(() => new Promise<string>(resolve => pending.push(resolve)));
    const output: OutputMapContext = { citedRels: new Set(['concepts/重名.md', 'excerpts/来源.md']), citedBlocks: new Map([['concepts/重名.md', ['aaaa', 'bbbb']], ['excerpts/来源.md', ['cccc']]]), onCite: vi.fn(), onBrowse: vi.fn() };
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
    fireEvent.click(screen.getByRole('button', { name: '摘录：来源' }));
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

  it('主题不画节点也不画它的连线，画成包住成员的区域；单击主题名选中、双击或回车打开主题页', () => {
    addTopic();
    layout.positions[entity] = { x: -500, y: 80 };
    const callbacks = mount();
    expect(document.querySelector(`[data-node="${topic}"]`)).toBeNull();
    expect(document.querySelectorAll('[data-node]')).toHaveLength(graph.nodes.length - 1);
    expect([...document.querySelectorAll('line')].some(line => line.textContent?.includes('投资'))).toBe(false);
    expect(document.querySelectorAll('line').length).toBeGreaterThan(0);
    expect(document.querySelector('mask')!.children).toHaveLength(graph.nodes.length);
    const rect = regionRect(topic);
    for (const id of ['book:gone', source, article, concept]) {
      const p = layout.positions[id];
      expect(p.x).toBeGreaterThan(rect.x);
      expect(p.x).toBeLessThan(rect.x + rect.width);
    }
    expect(layout.positions[entity].x).toBeLessThan(rect.x);
    const label = screen.getByRole('button', { name: '主题：投资' });
    fireEvent.click(label);
    expect(callbacks.onOpenPage).not.toHaveBeenCalled();
    expect(document.querySelector(`[data-topic-region="${topic}"]`)).toHaveAttribute('data-focused', 'true');
    fireEvent.doubleClick(label);
    expect(callbacks.onOpenPage).toHaveBeenCalledWith('questions/投资.md');
    fireEvent.keyDown(label, { key: 'Enter' });
    expect(callbacks.onOpenPage).toHaveBeenCalledTimes(2);
    // 拖主题名 = 整块框平移：框里画着的成员（不含卫星）和主题落点一起走；只是连着成员的概念、实体在未归类里不跟着，画布不动，松手保存
    const before = currentView();
    const scale = before.scale;
    const startPositions = structuredClone(layout.positions);
    fireEvent.pointerDown(label, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(screen.getByTestId('knowledge-map-svg'), { clientX: 80, clientY: 60 });
    fireEvent.pointerUp(screen.getByTestId('knowledge-map-svg'), { clientX: 80, clientY: 60 });
    expect(currentView()).toEqual(before);
    expect(layout.move).not.toHaveBeenCalled();
    const moved = layout.moveMany.mock.lastCall![0] as Record<string, { x: number; y: number }>;
    expect(Object.keys(moved).sort()).toEqual([topic, 'book:gone', article].sort());
    for (const id of Object.keys(moved)) {
      expect(moved[id].x).toBeCloseTo(startPositions[id].x + 70 / scale);
      expect(moved[id].y).toBeCloseTo(startPositions[id].y + 50 / scale);
    }
    expect(layout.save).toHaveBeenCalled();
  });

  it('区域外接框不把卫星算进去：排在原文胶囊下方的摘录不会把框底撑低', () => {
    addTopic();
    mount();
    // 书的摘录卫星排在书下方 18px 处；框只按整格成员（书、文章、概念）算，把卫星算进去框底会更低
    const members = ['book:gone', article, concept].map(id => layout.positions[id]);
    const expected = topicRegionRect(members, layout.positions[topic]);
    expect(placed()[source].y).toBeGreaterThan(layout.positions['book:gone'].y);
    expect(regionRect(topic)).toEqual({ x: expected.x, y: expected.y, width: expected.width, height: expected.height });
    const withSatellite = topicRegionRect([...members, placed()[source]], layout.positions[topic]);
    expect(withSatellite.y + withSatellite.height).toBeGreaterThan(expected.y + expected.height);
  });

  it('未归类框像主题框一样：单击选中（面包屑「未归类」、框外淡成背景）、拖动整块只带框里的节点', () => {
    addTopic();
    const lone = 'page:输出/孤.md';
    graph.nodes.push({ ...graph.nodes.find(n => n.id === article)!, id: lone, title: '孤' });
    layout.positions[lone] = { x: 900, y: 600 };
    mount();
    const zone = document.querySelector('[data-orphan-zone]')!;
    fireEvent.click(zone);
    expect(zone).toHaveAttribute('data-focused', 'true');
    expect(screen.getByRole('navigation', { name: '地图位置' })).toHaveTextContent('未归类');
    expect(document.querySelector(`[data-node="${article}"]`)!.parentElement).toHaveAttribute('data-background');
    // 只是链到主题成员的概念也在未归类里，不再贴在主题框旁
    expect(document.querySelector(`[data-node="${concept}"]`)!.parentElement).not.toHaveAttribute('data-background');
    expect(document.querySelector(`[data-node="${lone}"]`)!.parentElement).not.toHaveAttribute('data-background');
    fireEvent.pointerDown(zone, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(screen.getByTestId('knowledge-map-svg'), { clientX: 80, clientY: 60 });
    fireEvent.pointerUp(screen.getByTestId('knowledge-map-svg'), { clientX: 80, clientY: 60 });
    expect(Object.keys(layout.moveMany.mock.lastCall![0]).sort()).toEqual([concept, entity, lone].sort());
    expect(layout.save).toHaveBeenCalled();
  });

  it('类型下拉关掉「主题」区域消失，勾回来', async () => {
    addTopic();
    mount();
    await toggleType('主题');
    expect(document.querySelector('[data-topic-region]')).toBeNull();
    expect(screen.queryByRole('button', { name: '主题：投资' })).toBeNull();
    await toggleType('主题');
    expect(document.querySelector(`[data-topic-region="${topic}"]`)).toBeTruthy();
  });

  it('没有成员的空主题也画最小区域；搜索定位到主题 = 选中它：区域加描边、卡片首行只写「主题」、成员之外淡成背景且不再叠一层淡化', () => {
    addTopic();
    graph.nodes.push({ id: 'page:questions/空.md', type: 'question', title: '空', summary: '', available: true, outputCitations: 0 });
    layout.positions['page:questions/空.md'] = { x: 2000, y: 2000 };
    mount();
    expect(regionRect('page:questions/空.md')).toEqual({ x: 1900, y: 1930, width: 200, height: 120 });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '投资' } });
    expect(screen.getByRole('option')).toHaveTextContent('主题 · 投资');
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    expect(document.querySelector(`[data-topic-region="${topic}"]`)).toHaveAttribute('data-focused', 'true');
    expect(document.querySelector('[data-topic-region="page:questions/空.md"]')).not.toHaveAttribute('data-focused');
    const card = screen.getByLabelText('节点详情');
    expect(card.firstElementChild).toHaveTextContent(/^主题$/);
    expect(within(card).getAllByRole('button').map(b => b.textContent)).toEqual(['打开', '查看关系']);
    expect(document.querySelector(`[data-node="${article}"]`)!.parentElement).not.toHaveAttribute('data-background');
    expect(document.querySelector(`[data-node="${article}"]`)).toHaveAttribute('opacity', '1');
    // 只是连着这个主题成员的概念、实体不在框里，不跟主题一起亮
    expect(document.querySelector(`[data-node="${entity}"]`)!.parentElement).toHaveAttribute('data-background', 'true');
    expect(document.querySelector(`[data-node="${concept}"]`)!.parentElement).toHaveAttribute('data-background', 'true');
    expect(document.querySelector('[data-topic-region="page:questions/空.md"]')).toHaveAttribute('data-background', 'true');
    expect(topicTrigger()).toHaveTextContent('主题:投资');
  });

  it('局部图以主题为中心：不出中心节点，区域聚焦但不弹卡片，回到本页可用', () => {
    addTopic();
    const slot = document.createElement('div');
    document.body.append(slot);
    const callbacks = { onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn() };
    render(<KnowledgeMap root="/wiki" graph={graph} centerId={topic} canPrune embedded bare container={slot} emphasis={knowledgeNeighborhood(graph, topic)} {...callbacks} />);
    expect(document.querySelector(`[data-node="${topic}"]`)).toBeNull();
    expect(document.querySelector(`[data-topic-region="${topic}"]`)).toHaveAttribute('data-focused', 'true');
    // 本页是主题：区域描边表示聚焦，卡片不自己弹出
    expect(screen.queryByLabelText('节点详情')).toBeNull();
    const home = screen.getByRole('button', { name: '回到本页' });
    expect(home).toBeEnabled();
    fireEvent.click(home);
    expect(document.querySelector(`[data-topic-region="${topic}"]`)).toHaveAttribute('data-focused', 'true');
    fireEvent.click(screen.getByRole('button', { name: '主题：投资' }));
    expect(callbacks.onOpenPage).toHaveBeenCalledWith('questions/投资.md');
    slot.remove();
  });

  it('范围只含部分成员时区域只包这些成员', () => {
    addTopic();
    // 概念属于主题：页头 parent（主题 → 概念）
    graph.edges.push({ id: 'q-concept', source: topic, target: concept, relations: [{ source: topic, target: concept, kind: 'includes' }] });
    layout.positions[article] = { x: 0, y: 0 };
    layout.positions[concept] = { x: 200, y: 100 };
    layout.positions[source] = { x: 1000, y: 800 };
    layout.positions['book:gone'] = { x: -900, y: -700 };
    const slot = document.createElement('div');
    document.body.append(slot);
    render(<KnowledgeMap root="/wiki" graph={graph} centerId={article} canPrune embedded bare container={slot} scope={new Set([topic, article, concept])} onClose={vi.fn()} onOpenPage={vi.fn()} onOpenBook={vi.fn()} />);
    const rect = regionRect(topic);
    expect(rect).toEqual({ x: -GRAPH_NODE_WIDTH / 2 - 20, y: -GRAPH_NODE_HEIGHT / 2 - 40, width: 200 + GRAPH_NODE_WIDTH + 40, height: 100 + GRAPH_NODE_HEIGHT + 60 });
    for (const id of [source, 'book:gone']) {
      const p = layout.positions[id];
      expect(p.x > rect.x && p.x < rect.x + rect.width && p.y > rect.y && p.y < rect.y + rect.height).toBe(false);
    }
    slot.remove();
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

const excerpt = 'page:excerpts/摘.md';

/** 文章引用了一条出自 gone 这本书的摘录 */
function addExcerpt() {
  const base = graph.nodes.find(n => n.id === concept)!.page!;
  graph.nodes.push({ id: excerpt, type: 'excerpt', title: '摘', summary: '', page: { ...base, rel: 'excerpts/摘.md', type: 'excerpt', title: '摘' }, available: true, outputCitations: 0 });
  graph.edges.push(
    { id: 'ex-book', source: excerpt, target: 'book:gone', relations: [{ source: excerpt, target: 'book:gone', kind: 'book' }] },
    { id: 'ex-out', source: article, target: excerpt, relations: [{ source: article, target: excerpt, kind: 'link' }] },
  );
}

function glyphAt(id: string) {
  const [, x, y] = document.querySelector(`[data-node="${id}"]`)!.getAttribute('transform')!.match(/translate\(([^ ]+) ([^)]+)\)/)!;
  return { x: Number(x), y: Number(y) };
}

const labelOf = (id: string) => document.querySelector(`[data-node="${id}"] text`);

function zoomTo(scale: number) {
  flushFrames();
  fireEvent.wheel(screen.getByTestId('knowledge-map-svg'), { deltaY: -Math.log(scale / currentView().scale) / 0.002, clientX: 100, clientY: 100 });
  expect(currentView().scale).toBeCloseTo(scale);
}

describe('KnowledgeMap 拖动缩放不重画整张图', () => {
  it('拖动途中只挪画面（详情卡片跟着走）、不重渲染，松手提交一次；同一档位里滚轮缩放停手后才提交', () => {
    const commits = vi.fn();
    const callbacks = { onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn() };
    render(<Profiler id="map" onRender={commits}><KnowledgeMap root="/wiki" graph={graph} centerId={concept} canPrune {...callbacks} /></Profiler>);
    fireEvent.click(document.querySelector(`[data-node="${entity}"]`)!);
    const card = screen.getByLabelText('节点详情');
    const svg = screen.getByTestId('knowledge-map-svg');
    const before = currentView();
    const cardLeft = parseFloat(card.style.left);
    commits.mockClear();

    // 往左上拖：节点离开右边缘，卡片不翻边，跟着平移
    fireEvent.pointerDown(svg, { button: 0, pointerId: 1, clientX: 60, clientY: 40 });
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 30, clientY: 20 });
    fireEvent.pointerMove(svg, { pointerId: 1, clientX: 10, clientY: 10 });
    expect(currentView().x).toBeCloseTo(before.x - 50);
    expect(currentView().y).toBeCloseTo(before.y - 30);
    expect(parseFloat(card.style.left)).toBeCloseTo(cardLeft - 50);
    expect(commits).not.toHaveBeenCalled();
    fireEvent.pointerUp(svg, { pointerId: 1, clientX: 10, clientY: 10 });
    expect(commits).toHaveBeenCalledTimes(1);
    expect(currentView().x).toBeCloseTo(before.x - 50);

    vi.useFakeTimers();
    try {
      commits.mockClear();
      // 取景约 0.75：放大一点仍在近看、出字分层也不变，不跨档
      fireEvent.wheel(svg, { deltaY: -30, clientX: 100, clientY: 100 });
      fireEvent.wheel(svg, { deltaY: -30, clientX: 100, clientY: 100 });
      expect(currentView().scale).toBeCloseTo(before.scale * Math.exp(0.12));
      expect(commits).not.toHaveBeenCalled();
      act(() => { vi.advanceTimersByTime(150); });
      expect(commits).toHaveBeenCalledTimes(1);
      expect(currentView().scale).toBeCloseTo(before.scale * Math.exp(0.12));
      // 缩回 0.75 以下跨进中看：立刻重渲染
      commits.mockClear();
      fireEvent.wheel(svg, { deltaY: 100, clientX: 100, clientY: 100 });
      expect(commits).toHaveBeenCalledTimes(1);
      expect(document.querySelector('[data-knowledge-map]')).toHaveAttribute('data-map-mode', 'mid');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('KnowledgeMap 卫星：摘录贴在原文身上', () => {
  it('卫星排在原文胶囊下方 18px 一行、用短柄连着原文，不画它到原文的长线；柄不进遮罩', () => {
    addExcerpt();
    mount();
    const book = glyphAt('book:gone');
    for (const id of [source, excerpt]) {
      const p = glyphAt(id);
      expect(p.y - book.y).toBeCloseTo(18);
      expect(Math.abs(p.x - book.x)).toBeLessThanOrEqual(9);
      const stem = document.querySelector(`[data-stem="${id}"]`)!;
      expect([stem.getAttribute('x1'), stem.getAttribute('y1'), stem.getAttribute('x2'), stem.getAttribute('y2')].map(Number)).toEqual([book.x, book.y - 8, p.x, p.y - 8]);
      expect(stem.closest('[mask]')).toBeNull();
    }
    expect(document.querySelector(`[data-node="${source}"] rect[data-focus]`)).toHaveAttribute('width', '20');
    expect([...document.querySelectorAll('line')].some(line => line.textContent?.includes('原文书籍'))).toBe(false);
  });

  it('布局 hook 收到完整图，由它自己剔掉卫星节点，碰到卫星的边折算到原文上', () => {
    addExcerpt();
    mount();
    const input = layoutInputOf(layoutHook.mock.lastCall![1] as RelationMap);
    expect(input.nodes.map(n => n.id).sort()).toEqual(['book:gone', concept, entity, article].sort());
    expect(input.ids).toEqual(expect.arrayContaining(['book:gone', concept, entity, article]));
    expect(input.ids).not.toContain(source);
    expect(input.edges.some(e => [source, excerpt].includes(e.source) || [source, excerpt].includes(e.target))).toBe(false);
    expect(input.edges.length).toBeGreaterThan(0);
  });

  it('引用摘录的线画到卫星位置', () => {
    addExcerpt();
    mount();
    const line = [...document.querySelectorAll('line')].find(l => l.textContent === '「文章」在正文中链接「摘」')!;
    const p = glyphAt(excerpt), a = glyphAt(article);
    expect([line.getAttribute('x1'), line.getAttribute('y1'), line.getAttribute('x2'), line.getAttribute('y2')].map(Number)).toEqual([a.x, a.y - 8, p.x, p.y - 8]);
  });

  it('拖卫星不动节点也不平移画布，仍可单击聚焦', () => {
    mount();
    const satellite = screen.getByRole('button', { name: '摘录：来源' });
    const svg = screen.getByTestId('knowledge-map-svg');
    const before = currentView();
    fireEvent.pointerDown(satellite, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(svg, { clientX: 160, clientY: 130 });
    fireEvent.pointerUp(svg, { clientX: 160, clientY: 130 });
    expect(layout.move).not.toHaveBeenCalled();
    expect(layout.save).not.toHaveBeenCalled();
    expect(currentView()).toEqual(before);
    fireEvent.click(satellite);
    expect(satellite).toHaveAttribute('data-focused', 'true');
  });

  it('拖原文时卫星跟着走，布局只收到原文的移动', () => {
    addExcerpt();
    layoutHook.mockImplementation(() => {
      const [positions, setPositions] = useState<GraphPositions>(layout.positions);
      return { ...layout, positions, move: (id: string, x: number, y: number) => { layout.move(id, x, y); setPositions(current => ({ ...current, [id]: { x, y } })); } };
    });
    mount();
    const offset = (id: string) => { const p = glyphAt(id), b = glyphAt('book:gone'); return { x: p.x - b.x, y: p.y - b.y }; };
    const before = { book: glyphAt('book:gone'), source: offset(source), excerpt: offset(excerpt) };
    const svg = screen.getByTestId('knowledge-map-svg');
    fireEvent.pointerDown(screen.getByRole('button', { name: /原文：原书已不可用/ }), { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(svg, { clientX: 140, clientY: 110 });
    fireEvent.pointerUp(svg, { clientX: 140, clientY: 110 });
    expect(glyphAt('book:gone').x).not.toBeCloseTo(before.book.x);
    expect(offset(source).x).toBeCloseTo(before.source.x);
    expect(offset(source).y).toBeCloseTo(before.source.y);
    expect(offset(excerpt).x).toBeCloseTo(before.excerpt.x);
    expect(document.querySelector(`[data-stem="${source}"]`)).toHaveAttribute('x1', String(glyphAt('book:gone').x));
    expect(layout.move.mock.calls.every(([id]) => id === 'book:gone')).toBe(true);
    expect(layout.save).toHaveBeenCalledTimes(1);
  });

  it('关掉「原文」卫星和柄一起消失，打开回来；范围不含原文时卫星也不画', async () => {
    addExcerpt();
    const rendered = render(<KnowledgeMap root="/wiki" graph={graph} centerId={concept} canPrune onClose={vi.fn()} onOpenPage={vi.fn()} onOpenBook={vi.fn()} />);
    await toggleType('原文');
    for (const id of [source, excerpt]) expect(document.querySelector(`[data-node="${id}"]`)).toBeNull();
    expect(document.querySelector('[data-stem]')).toBeNull();
    expect(screen.getByRole('button', { name: '总结：文章' })).toBeInTheDocument();
    await toggleType('原文');
    for (const id of [source, excerpt]) expect(document.querySelector(`[data-node="${id}"]`)).toBeTruthy();
    rendered.rerender(<KnowledgeMap root="/wiki" graph={graph} centerId={concept} canPrune scope={new Set([concept, source, excerpt, article])} onClose={vi.fn()} onOpenPage={vi.fn()} onOpenBook={vi.fn()} />);
    for (const id of [source, excerpt]) expect(document.querySelector(`[data-node="${id}"]`)).toBeNull();
  });

  it('语义缩放：0.3 远看只剩主题卡片不画节点；0.6 藏起卫星、原文和主题总结带字、概念实体不带字；1.5 近看全画（卫星只是小点、名字悬停看）、概念实体默认不出字悬停才出', () => {
    addTopic();
    // 实体收进主题：未归类里的节点名字始终显示，看不出分层
    graph.edges.push({ id: 'q-entity', source: topic, target: entity, relations: [{ source: topic, target: entity, kind: 'includes' }] });
    mount();
    // 入口本页默认选中，它的邻居实体跟着出字；点空白取消选中后按分层规则来
    expect(labelOf(entity)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('knowledge-map-svg'));
    expect(labelOf(source)).toBeNull();
    expect(labelOf(entity)).toBeNull();
    zoomTo(0.6);
    expect(document.querySelector('[data-knowledge-map]')).toHaveAttribute('data-map-mode', 'mid');
    expect(document.querySelector(`[data-node="${source}"]`)).toBeNull();
    expect(document.querySelector('[data-stem]')).toBeNull();
    expect(document.querySelector(`[data-node="${entity}"]`)).toBeTruthy();
    expect(labelOf(entity)).toBeNull();
    expect(labelOf('book:gone')).toBeInTheDocument();
    expect(labelOf(article)).toBeInTheDocument();
    zoomTo(1.5);
    expect(document.querySelector('[data-knowledge-map]')).toHaveAttribute('data-map-mode', 'near');
    expect(document.querySelector(`[data-node="${source}"]`)).toBeTruthy();
    expect(labelOf(source)).toBeNull();
    expect(labelOf(article)).toBeInTheDocument();
    expect(labelOf(entity)).toBeNull();
    fireEvent.pointerEnter(screen.getByRole('button', { name: /实体：重名/ }));
    expect(labelOf(entity)).toBeInTheDocument();
    // 悬停实体：它的邻居概念被点亮并出字
    expect(labelOf(concept)).toBeInTheDocument();
    expect(document.querySelector(`[data-node="${concept}"]`)).toHaveAttribute('data-lit', 'true');
    fireEvent.pointerLeave(screen.getByRole('button', { name: /实体：重名/ }));
    expect(labelOf(entity)).toBeNull();
    // 远看放最后：远看里往里滚会直接跳进节点视图，滚不回某个精确倍率
    zoomTo(0.3);
    expect(document.querySelector('[data-knowledge-map]')).toHaveAttribute('data-map-mode', 'far');
    expect(document.querySelector('[data-node]')).toBeNull();
    expect(document.querySelector(`[data-topic-card="${topic}"]`)).toBeTruthy();
    expect(document.querySelectorAll('[data-far-dot]').length).toBeGreaterThan(0);
  });

  it('搜索定位卫星：原文被关掉时一起打开，以卫星坐标居中，原文在高亮里', async () => {
    const rect = vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: 800, height: 400, x: 0, y: 0, top: 0, left: 0, bottom: 400, right: 800, toJSON() {} }));
    mount();
    await toggleType('原文');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '来源' } });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    expect(typeTrigger()).toHaveTextContent('类型:全部');
    expect(document.querySelector(`[data-node="${source}"]`)).toHaveAttribute('data-focused', 'true');
    const view = currentView(), p = placed()[source];
    expect(view.x + p.x * view.scale).toBeCloseTo(400);
    expect(view.y + p.y * view.scale).toBeCloseTo(200);
    expect(document.querySelector('[data-node="book:gone"]')).toHaveAttribute('opacity', '0.55');
    expect(document.querySelector(`[data-node="${entity}"]`)).toHaveAttribute('opacity', '0.25');
    rect.mockRestore();
  });
});

const linkEdge = (id: string, from: string, to: string) => ({ id, source: from, target: to, relations: [{ source: from, target: to, kind: 'link' as const }] });

describe('引用主题的线', () => {
  it('引用别的主题：从节点画到区域边框上离它最近的点，样式与普通引用线一致', () => {
    addTopic();
    layout.positions[entity] = { x: -500, y: 80 };
    graph.edges.push(linkEdge('e-q', entity, topic));
    mount();
    const lines = document.querySelectorAll(`[data-topic-link="${topic}"]`);
    expect(lines).toHaveLength(1);
    const line = lines[0];
    const rect = regionRect(topic);
    expect(Number(line.getAttribute('x1'))).toBe(-500);
    expect(Number(line.getAttribute('y1'))).toBe(72);
    expect(Number(line.getAttribute('x2'))).toBe(rect.x);
    expect(Number(line.getAttribute('y2'))).toBe(72);
    expect(line).toHaveTextContent('「重名」在正文中链接「投资」');
    expect(line.closest('g[mask]')).toBeTruthy();
  });

  it('引用自己所在主题、主题收录的原文与挂在主题下的总结都是归属，不画线', () => {
    addTopic();
    graph.edges.push(linkEdge('c-q', concept, topic));
    mount();
    expect(document.querySelector('[data-topic-link]')).toBeNull();
  });

  it('节点落在区域里也不画线', () => {
    addTopic();
    layout.positions[entity] = { ...layout.positions[concept] };
    graph.edges.push(linkEdge('e-q', entity, topic));
    mount();
    expect(document.querySelector('[data-topic-link]')).toBeNull();
  });

  it('聚焦或悬停引用方：被引用的区域加深底色（照原型不描边），线加深；悬停区域里的其他节点不描', () => {
    addTopic();
    layout.positions[entity] = { x: -500, y: 80 };
    graph.edges.push(linkEdge('e-q', entity, topic));
    mount();
    const region = () => document.querySelector(`[data-topic-region="${topic}"]`)!;
    const line = () => document.querySelector(`[data-topic-link="${topic}"]`)!;
    // 入口本页是概念（主题成员），它没有引用主题的边：区域照原型只是一块灰、不描边，跨区域的引用线默认几乎不见
    expect((region() as SVGElement).style.stroke).toBe('transparent');
    expect(line()).toHaveAttribute('data-cross', 'true');
    expect(Number(line().getAttribute('opacity'))).toBeLessThan(0.2);
    fireEvent.click(document.querySelector(`[data-node="${entity}"]`)!);
    expect((region() as SVGElement).style.stroke).toBe('transparent');
    expect(region()).toHaveAttribute('stroke-width', '1');
    expect(region()).toHaveAttribute('data-linked', 'true');
    expect(region()).not.toHaveAttribute('data-focused');
    expect(line()).toHaveAttribute('stroke', '#262626');
    expect(line()).toHaveAttribute('opacity', '1');
    fireEvent.pointerEnter(document.querySelector(`[data-node="${source}"]`)!);
    expect((region() as SVGElement).style.stroke).toBe('transparent');
    fireEvent.pointerLeave(document.querySelector(`[data-node="${source}"]`)!);
    expect(region()).toHaveAttribute('data-linked', 'true');
  });

  it('新布局：原文存放在甲、乙放了替身，原文画进甲的框，乙画一根线连过来', async () => {
    const files: Record<string, string> = {
      '甲/主题.md': '---\nstatus: 未解答\n---\n',
      '乙/主题.md': '---\nstatus: 未解答\n---\n',
      '乙/调研 引用.md': '---\ntype: source-ref\nbook_id: b1\n---\n',
    };
    graph = buildRelationMap(await buildWikiIndex({
      listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
      readFile: async rel => files[rel],
    }, { bookLocations: new Map([['b1', '甲/调研.pdf']]) }), [{ id: 'b1', title: '调研' }]);
    const A = 'page:甲/主题.md', B = 'page:乙/主题.md';
    layout.positions = { [A]: { x: 0, y: 0 }, 'book:b1': { x: 0, y: 0 }, [B]: { x: 600, y: 0 } };
    render(<KnowledgeMap root="/wiki" graph={graph} canPrune onClose={vi.fn()} onOpenPage={vi.fn()} onOpenBook={vi.fn()} />);
    const inA = regionRect(A);
    expect(inA.x < 0 && inA.x + inA.width > 0 && inA.y < 0 && inA.y + inA.height > 0).toBe(true);
    // 乙的框只是空框（不包这本书），引用线从书画到乙框边上
    expect(regionRect(B)).toEqual({ x: 500, y: -70, width: 200, height: 120 });
    expect(document.querySelectorAll(`[data-topic-link="${B}"]`)).toHaveLength(1);
    expect(document.querySelector(`[data-topic-link="${A}"]`)).toBeNull();
  });

  it('强调范围外的一端让线一起淡成背景', () => {
    addTopic();
    layout.positions[entity] = { x: -500, y: 80 };
    graph.edges.push(linkEdge('e-q', entity, topic));
    const slot = document.createElement('div');
    document.body.append(slot);
    render(<KnowledgeMap root="/wiki" graph={graph} centerId={concept} canPrune embedded bare container={slot} emphasis={new Set([concept, entity])} onClose={vi.fn()} onOpenPage={vi.fn()} onOpenBook={vi.fn()} />);
    expect(document.querySelector(`[data-topic-link="${topic}"]`)).toHaveAttribute('data-background', 'true');
    slot.remove();
  });
});

describe('新连上的线闪一下', () => {
  it('同一中心的图多了与本篇相连的边：线带 data-flash，屏外那一端的签一起闪，1200ms 后收掉', () => {
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
    const rect = vi.spyOn(SVGSVGElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ width: 360, height: 460, x: 0, y: 0, top: 0, left: 0, bottom: 460, right: 360, toJSON() {} }));
    layout.positions = Object.fromEntries(graph.nodes.map(n => [n.id, { x: 0, y: 0 }]));
    layout.positions['book:gone'] = { x: 4000, y: 0 };
    const slot = document.createElement('div');
    document.body.append(slot);
    const props = { root: '/wiki', canPrune: true, embedded: true, bare: true, container: slot, onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn() };
    const rendered = render(<KnowledgeMap {...props} graph={graph} centerId={concept} />);
    expect(document.querySelector('[data-flash]')).toBeNull();
    vi.useFakeTimers();
    try {
      const next = { ...graph, edges: [...graph.edges, linkEdge('c-b', concept, 'book:gone')] };
      rendered.rerender(<KnowledgeMap {...props} graph={next} centerId={concept} />);
      const flashing = [...document.querySelectorAll('line[data-flash]')];
      expect(flashing).toHaveLength(1);
      expect(flashing[0]).toHaveClass('map-edge-flash');
      expect(flashing[0]).toHaveTextContent('gone');
      expect(document.querySelector('[data-map-pin="book:gone"]')).toHaveAttribute('data-flash', 'true');
      // 同一张图重渲染不会重新闪，也不打断正在闪的
      rendered.rerender(<KnowledgeMap {...props} graph={{ ...next }} centerId={concept} />);
      act(() => { vi.advanceTimersByTime(1199); });
      expect(document.querySelectorAll('[data-flash]')).toHaveLength(2);
      act(() => { vi.advanceTimersByTime(1); });
      expect(document.querySelector('[data-flash]')).toBeNull();
      expect(document.querySelector('[data-map-pin="book:gone"]')).not.toHaveClass('map-pin-flash');
    } finally {
      vi.useRealTimers();
      rect.mockRestore();
      slot.remove();
    }
  });

  it('换中心或刚挂载不算新连上，不闪', () => {
    const props = { root: '/wiki', canPrune: true, onClose: vi.fn(), onOpenPage: vi.fn(), onOpenBook: vi.fn() };
    const rendered = render(<KnowledgeMap {...props} graph={graph} centerId={concept} />);
    expect(document.querySelector('[data-flash]')).toBeNull();
    const next = { ...graph, edges: [...graph.edges, linkEdge('e-s', entity, source)] };
    rendered.rerender(<KnowledgeMap {...props} graph={next} centerId={entity} />);
    expect(document.querySelector('[data-flash]')).toBeNull();
    // 别的页之间多了边，与本篇无关，也不闪
    rendered.rerender(<KnowledgeMap {...props} graph={{ ...next, edges: [...next.edges, linkEdge('c-s', concept, source)] }} centerId={entity} />);
    expect(document.querySelector('[data-flash]')).toBeNull();
  });
});

const emptyTopic = 'page:questions/空.md';

/** 再加一个没有成员的主题「空」，落在右下远处 */
function addEmptyTopic() {
  graph.nodes.push({ id: emptyTopic, type: 'question', title: '空', summary: '', available: true, outputCitations: 0 });
  layout.positions[emptyTopic] = { x: 2000, y: 2000 };
}

const regionEl = (id: string) => document.querySelector(`[data-topic-region="${id}"]`)!;

describe('选中主题', () => {
  beforeEach(() => { vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true })); });

  it('主题下拉：列「全部」+ 按名排序的主题；选一个 = 选中并取景到它，其他区域淡成背景、出面包屑；选「全部」恢复', async () => {
    addTopic();
    addEmptyTopic();
    mount();
    expect(topicTrigger()).toHaveTextContent('主题:全部');
    fireEvent.click(topicTrigger());
    let menu = await screen.findByRole('menu');
    expect(within(menu).getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['全部', ...['投资', '空'].sort((a, b) => a.localeCompare(b))]);
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '投资' }));
    expect(regionEl(topic)).toHaveAttribute('data-focused', 'true');
    expect(regionEl(topic)).not.toHaveAttribute('data-background');
    expect(regionEl(emptyTopic)).toHaveAttribute('data-background', 'true');
    expect(screen.getByRole('navigation', { name: '地图位置' })).toHaveTextContent('知识库地图›投资');
    expect(topicTrigger()).toHaveTextContent('主题:投资');
    expect(screen.queryByLabelText('节点详情')).toBeNull();
    const rect = regionRect(topic), view = currentView();
    expect(view.scale).toBeGreaterThanOrEqual(0.75);
    expect((rect.x + rect.width / 2) * view.scale + view.x).toBeCloseTo(400);
    expect((rect.y + rect.height / 2) * view.scale + view.y).toBeCloseTo(240);
    fireEvent.click(topicTrigger());
    menu = await waitFor(() => screen.getByRole('menu'));
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '全部' }));
    // 回整库铺开：两块区域隔得远，倍率落进远看
    expect(currentView()).toEqual(fitKnowledgeView(placed(), new Set(graph.nodes.map(n => n.id)), 800, 480));
    expect(document.querySelector(`[data-topic-card="${topic}"]`)).not.toHaveAttribute('data-focused');
    expect(document.querySelector('[data-background]')).toBeNull();
    expect(screen.queryByRole('navigation', { name: '地图位置' })).toBeNull();
    expect(topicTrigger()).toHaveTextContent('主题:全部');
  });

  it('大主题装不下：选中后缩到整个框都在画面里；选中期间再怎么缩都画节点、不切卡片，名字收起、悬停才出且按原字号；点空白清选中回到卡片', async () => {
    addTopic();
    layout.positions[article] = { x: 3000, y: 900 };
    mount();
    fireEvent.click(topicTrigger());
    const menu = await screen.findByRole('menu');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '投资' }));
    const rect = regionRect(topic), view = currentView();
    expect(view.scale).toBeLessThan(0.5);
    expect(rect.x * view.scale + view.x).toBeGreaterThanOrEqual(0);
    expect((rect.x + rect.width) * view.scale + view.x).toBeLessThanOrEqual(800);
    expect(rect.y * view.scale + view.y).toBeGreaterThanOrEqual(0);
    expect((rect.y + rect.height) * view.scale + view.y).toBeLessThanOrEqual(480);
    const map = document.querySelector('[data-knowledge-map]');
    expect(map).toHaveAttribute('data-map-mode', 'mid');
    expect(document.querySelector(`[data-node="${article}"]`)).toBeTruthy();
    expect(labelOf(article)).toBeNull();
    expect(labelOf('book:gone')).toBeNull();
    fireEvent.pointerEnter(document.querySelector(`[data-node="${article}"]`)!);
    expect(labelOf(article)).toBeInTheDocument();
    expect(document.querySelector(`[data-node="${article}"] > g`)).toHaveAttribute('transform', `translate(0 -8) scale(${Math.round(20 / view.scale) / 20})`);
    fireEvent.pointerLeave(document.querySelector(`[data-node="${article}"]`)!);
    expect(labelOf(article)).toBeNull();
    zoomTo(0.16);
    expect(map).toHaveAttribute('data-map-mode', 'mid');
    expect(document.querySelector(`[data-node="${article}"]`)).toBeTruthy();
    // 点中框里的节点：仍算选中期间，不切卡片
    fireEvent.click(document.querySelector(`[data-node="${article}"]`)!);
    expect(map).toHaveAttribute('data-map-mode', 'mid');
    fireEvent.click(screen.getByTestId('knowledge-map-svg'));
    expect(map).toHaveAttribute('data-map-mode', 'far');
  });

  it('选中小主题后缩到 0.75 以下：成员名字收起、悬停才出；不选主题时照旧按分层出字', async () => {
    addTopic();
    mount();
    fireEvent.click(screen.getByTestId('knowledge-map-svg'));
    zoomTo(0.6);
    expect(labelOf('book:gone')).toBeInTheDocument();
    fireEvent.click(document.querySelector(`[data-topic-label="${topic}"]`)!);
    expect(regionEl(topic)).toHaveAttribute('data-focused', 'true');
    expect(labelOf('book:gone')).toBeNull();
    expect(labelOf(article)).toBeNull();
    fireEvent.pointerEnter(document.querySelector(`[data-node="${article}"]`)!);
    expect(labelOf(article)).toBeInTheDocument();
    zoomTo(1);
    expect(labelOf('book:gone')).toBeInTheDocument();
  });

  it('单击区域只选中、不弹详情卡、不动取景；双击区域或标题打开主题页；点空白清选中；Esc 先清选中再关地图', () => {
    addTopic();
    addEmptyTopic();
    const callbacks = mount();
    const before = currentView();
    fireEvent.click(regionEl(topic));
    expect(currentView()).toEqual(before);
    expect(regionEl(topic)).toHaveAttribute('data-focused', 'true');
    expect(regionEl(emptyTopic)).toHaveAttribute('data-background', 'true');
    expect(screen.getByRole('navigation', { name: '地图位置' })).toHaveTextContent('投资');
    // 单击只是查看：不弹详情卡
    expect(screen.queryByLabelText('节点详情')).toBeNull();
    expect(callbacks.onOpenPage).not.toHaveBeenCalled();
    fireEvent.doubleClick(regionEl(topic));
    expect(callbacks.onOpenPage).toHaveBeenLastCalledWith('questions/投资.md');
    fireEvent.doubleClick(screen.getByRole('button', { name: '主题：投资' }));
    expect(callbacks.onOpenPage).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByTestId('knowledge-map-svg'));
    expect(regionEl(topic)).not.toHaveAttribute('data-focused');
    expect(document.querySelector('[data-background]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '主题：投资' }));
    expect(regionEl(topic)).toHaveAttribute('data-focused', 'true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(regionEl(topic)).not.toHaveAttribute('data-focused');
    expect(document.querySelector('[data-background]')).toBeNull();
    expect(callbacks.onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(callbacks.onClose).toHaveBeenCalledTimes(1);
  });
});

describe('远看：固定尺寸的主题卡片网格', () => {
  beforeEach(() => { vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true })); });

  it('0.3 不画节点、每个可见主题一张卡（未归类另一张），卡片 184×84 不随缩放变，按阅读顺序横排、在画布里居中', () => {
    addTopic();
    addEmptyTopic();
    mount();
    zoomTo(0.3);
    expect(document.querySelector('[data-knowledge-map]')).toHaveAttribute('data-map-mode', 'far');
    expect(document.querySelector('[data-node]')).toBeNull();
    expect(document.querySelector('[data-topic-region]')).toBeNull();
    const cards = [...document.querySelectorAll('[data-topic-card]')];
    const orphanCards = document.querySelectorAll('[data-orphan-card]').length;
    expect(cards).toHaveLength(2 + orphanCards);
    expect(cards.slice(0, 2).map(card => card.getAttribute('data-topic-card'))).toEqual([topic, emptyTopic]);
    const box = () => document.querySelector(`[data-topic-card="${topic}"] rect`)!;
    expect(box()).toHaveAttribute('width', '184');
    expect(box()).toHaveAttribute('height', '84');
    expect(document.querySelector(`[data-topic-card="${topic}"] text`)).toHaveAttribute('font-size', '12');
    expect(document.querySelectorAll(`[data-topic-card="${topic}"] [data-far-dot]`).length).toBeGreaterThan(0);
    expect(document.querySelectorAll(`[data-topic-card="${emptyTopic}"] [data-far-dot]`)).toHaveLength(0);
    // 同一行：第二张在第一张右边 184 + 16 处；整张网格在 800 宽的画布里水平居中
    expect(cards[1]).toHaveAttribute('transform', 'translate(200 0)');
    const grid = document.querySelector('[data-far-grid]')!;
    const width = cards.length * 184 + (cards.length - 1) * 16;
    expect(grid).toHaveAttribute('transform', `translate(${(800 - width) / 2},${(480 - 84) / 2}) scale(1)`);
    zoomTo(0.2);
    expect(box()).toHaveAttribute('width', '184');
    expect(grid).toHaveAttribute('transform', `translate(${(800 - width) / 2},${(480 - 84) / 2}) scale(1)`);
    // 远看里不出详情卡
    expect(screen.queryByLabelText('节点详情')).toBeNull();
  });

  it('远看往里捏：指着主题卡片直接选中并取景这个主题，不用一路捏到切档；取景期间的后续捏合不打断它', () => {
    addTopic();
    addEmptyTopic();
    mount();
    zoomTo(0.3);
    flushFrames();
    fireEvent.wheel(document.querySelector(`[data-topic-card="${topic}"] rect`)!, { deltaY: -2, ctrlKey: true, clientX: 100, clientY: 100 });
    expect(document.querySelector('[data-knowledge-map]')).not.toHaveAttribute('data-map-mode', 'far');
    expect(screen.getByRole('navigation', { name: '地图位置' })).toHaveTextContent('投资');
    const framed = currentView();
    flushFrames();
    fireEvent.wheel(screen.getByTestId('knowledge-map-svg'), { deltaY: -5, ctrlKey: true, clientX: 100, clientY: 100 });
    expect(currentView()).toEqual(framed);
  });

  it('远看往里捏在空白处：整张图直接放到切出节点的倍率；往外缩仍留在远看', () => {
    addTopic();
    mount();
    zoomTo(0.3);
    flushFrames();
    const svg = screen.getByTestId('knowledge-map-svg');
    fireEvent.wheel(svg, { deltaY: 3, ctrlKey: true, clientX: 100, clientY: 100 });
    expect(document.querySelector('[data-knowledge-map]')).toHaveAttribute('data-map-mode', 'far');
    flushFrames();
    fireEvent.wheel(svg, { deltaY: -2, ctrlKey: true, clientX: 100, clientY: 100 });
    expect(document.querySelector('[data-knowledge-map]')).not.toHaveAttribute('data-map-mode', 'far');
    expect(currentView().scale).toBeGreaterThanOrEqual(0.5);
    expect(screen.queryByRole('navigation', { name: '地图位置' })).toBeNull();
  });

  it('触控板捏合（ctrlKey）比普通滚轮灵敏 5 倍，单次幅度有上限', () => {
    addTopic();
    mount();
    zoomTo(1);
    flushFrames();
    const svg = screen.getByTestId('knowledge-map-svg');
    fireEvent.wheel(svg, { deltaY: -10, ctrlKey: true, clientX: 100, clientY: 100 });
    expect(currentView().scale).toBeCloseTo(Math.exp(0.1));
    flushFrames();
    fireEvent.wheel(svg, { deltaY: -100, ctrlKey: true, clientX: 100, clientY: 100 });
    expect(currentView().scale).toBeCloseTo(Math.exp(0.35));
  });

  it('单击卡片：立即选中（其他卡淡成背景），随后取景进近看；双击打开主题页、不再取景', async () => {
    addTopic();
    addEmptyTopic();
    const callbacks = mount();
    zoomTo(0.3);
    fireEvent.doubleClick(document.querySelector(`[data-topic-card="${emptyTopic}"]`)!);
    expect(callbacks.onOpenPage).not.toHaveBeenCalled();
    fireEvent.click(document.querySelector(`[data-topic-card="${topic}"]`)!);
    fireEvent.doubleClick(document.querySelector(`[data-topic-card="${topic}"]`)!);
    expect(callbacks.onOpenPage).toHaveBeenCalledWith('questions/投资.md');
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(currentView().scale).toBeCloseTo(0.3);
    fireEvent.click(document.querySelector(`[data-topic-card="${topic}"]`)!);
    expect(document.querySelector(`[data-topic-card="${topic}"]`)).toHaveAttribute('data-focused', 'true');
    expect(document.querySelector(`[data-topic-card="${emptyTopic}"]`)).toHaveAttribute('data-background', 'true');
    expect(screen.getByRole('navigation', { name: '地图位置' })).toHaveTextContent('投资');
    await waitFor(() => expect(currentView().scale).toBeGreaterThanOrEqual(0.75));
    expect(document.querySelector('[data-knowledge-map]')).not.toHaveAttribute('data-map-mode', 'far');
    expect(regionEl(topic)).toHaveAttribute('data-focused', 'true');
  });

  it('搜索定位时倍率低于 0.75 先抬到 0.75 再居中', () => {
    mount();
    zoomTo(0.3);
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '来源' } });
    fireEvent.keyDown(screen.getByRole('combobox'), { key: 'Enter' });
    const view = currentView(), p = placed()[source];
    expect(view.scale).toBe(0.75);
    expect(view.x + p.x * view.scale).toBeCloseTo(400);
    expect(view.y + p.y * view.scale).toBeCloseTo(240);
  });
});
