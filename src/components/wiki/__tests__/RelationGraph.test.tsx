import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { RelationGraph } from '@/components/wiki/RelationGraph';
import { buildRelationMap } from '@/services/wiki/relationMap';
import { buildWikiIndex, type WikiIndex, type WikiIndexPorts } from '@/services/wiki/wikiIndex';

vi.mock('@/components/wiki/useRelationMap', () => ({
  useRelationMap: (index: WikiIndex) => ({
    graph: buildRelationMap(index, [{ id: 'book1', title: '原书标题' }]),
    loading: false,
    error: null,
  }),
}));

const CENTER = 'questions/问题.md';
const files = {
  [CENTER]: '[[来源]] [[概念]] [[输出文稿]]',
  'sources/来源.md': '---\nbook_id: book1\n---\n[[概念]]',
  'concepts/概念.md': '概念摘要',
  '输出/输出文稿.md': '[[问题]]',
};

async function mount(contents: Record<string, string> = files, rel = CENTER, openRels = new Set<string>()) {
  const ports: WikiIndexPorts = {
    listTree: async () => Object.keys(contents).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
    readFile: async path => contents[path],
  };
  const index = await buildWikiIndex(ports);
  const onOpenPage = vi.fn();
  const onOpenBook = vi.fn();
  const onOpenMap = vi.fn();
  const view = render(<RelationGraph page={index.byRel.get(rel)!} index={index} openRels={openRels} onOpenPage={onOpenPage} onOpenBook={onOpenBook} onOpenMap={onOpenMap} />);
  return { ...view, onOpenPage, onOpenBook, onOpenMap };
}

const node = (id: string) => document.querySelector(`[data-node="${id}"]`)!;

describe('RelationGraph', () => {
  it('问题页直接显示所有邻居类型与来源原书，没有视角切换', async () => {
    await mount();
    expect(screen.queryByText('素材')).toBeNull();
    expect(node('page:sources/来源.md')).toBeTruthy();
    expect(node('page:concepts/概念.md')).toBeTruthy();
    expect(node('page:输出/输出文稿.md')).toBeTruthy();
    expect(node('book:book1')).toBeTruthy();
    expect(document.querySelectorAll('[data-node]').length).toBe(5);
  });

  it('点击页面/原书分别使用原有导航，中心不会重复打开', async () => {
    const { onOpenPage, onOpenBook } = await mount();
    fireEvent.click(node('page:sources/来源.md'));
    fireEvent.click(node('book:book1'));
    fireEvent.click(node(`page:${CENTER}`));
    expect(onOpenPage).toHaveBeenCalledExactlyOnceWith('sources/来源.md');
    expect(onOpenBook).toHaveBeenCalledExactlyOnceWith('book1');
  });

  it('已不在书库的原书可见但不能打开', async () => {
    const { onOpenBook } = await mount({ [CENTER]: '[[来源]]', 'sources/来源.md': '---\nbook_id: gone\n---\n' });
    const missing = node('book:gone');
    expect(missing.textContent).toContain('原书已不可用');
    expect(missing.getAttribute('role')).toBeNull();
    fireEvent.click(missing);
    expect(onOpenBook).not.toHaveBeenCalled();
  });

  it('保留邻居间连线，边说明使用人话并用节点遮罩避开标签', async () => {
    await mount();
    const edges = screen.getByTestId('relation-graph-edges');
    expect(edges.textContent).toContain('来源');
    expect(edges.textContent).toContain('原文书籍');
    expect(document.querySelectorAll('[data-edge]').length).toBe(5);
    expect(edges.getAttribute('mask')).toContain('url(');
    expect(document.querySelectorAll('mask rect[fill="black"]').length).toBe(5);
  });

  it('悬停节点仅突出它的直接可见邻居，预览高亮单独保留', async () => {
    await mount(files, CENTER, new Set(['sources/来源.md']));
    const source = node('page:sources/来源.md');
    expect(source.getAttribute('data-previewed')).toBe('true');
    fireEvent.pointerEnter(node('book:book1'));
    expect(source.getAttribute('opacity')).toBe('1');
    expect(node('page:concepts/概念.md').getAttribute('opacity')).toBe('0.25');
    fireEvent.pointerLeave(node('book:book1'));
    expect(node('page:concepts/概念.md').getAttribute('opacity')).toBe('1');
  });

  it('地图按钮调用统一入口，不自行再创建放大浮层', async () => {
    const { onOpenMap } = await mount();
    fireEvent.click(screen.getByRole('button', { name: '打开知识库地图' }));
    expect(onOpenMap).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('无邻居时固定高度空态仍可进入全库地图', async () => {
    const { onOpenMap } = await mount({ [CENTER]: '未关联' });
    expect(screen.getByText('这一页还没接上任何页面')).toBeTruthy();
    fireEvent.click(screen.getByText('到地图里看'));
    expect(onOpenMap).toHaveBeenCalledOnce();
  });

  it('高连接页面按容量省略并显示地图入口，不回退为列表', async () => {
    const names = Array.from({ length: 30 }, (_, i) => `概念${i}`);
    const contents = { [CENTER]: names.map(name => `[[${name}]]`).join(' '), ...Object.fromEntries(names.map(name => [`concepts/${name}.md`, ''])) };
    const { onOpenMap } = await mount(contents);
    const visible = document.querySelectorAll('[data-node]').length - 1;
    expect(visible).toBeLessThanOrEqual(20);
    expect(visible).toBeGreaterThan(0);
    const overflow = screen.getByText(`还有 ${30 - visible} 个 · 到地图里看`);
    fireEvent.click(overflow);
    expect(onOpenMap).toHaveBeenCalledOnce();
  });
});
