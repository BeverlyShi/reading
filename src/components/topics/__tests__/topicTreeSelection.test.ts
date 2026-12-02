import { describe, expect, it } from 'vitest';
import { NO_SELECTION, selectAll, selectOne, selectRange, stepRange, toggleOne, topLevelNodes } from '../topicTreeSelection';
import { applyTreeOp, canDropAllInto, findTreeNode, mergeTreeImports, planTreeMoves, type TopicTreeNode, type TreeImportRow } from '../topicTreeModel';

const ORDER = ['t/a', 't/b', 't/c', 't/d', 't/e'];
const list = (state: { rels: ReadonlySet<string> }) => [...state.rels].sort();

describe('文件树多选', () => {
  it('普通单击只留这一行，不算多选', () => {
    expect(selectOne('t/b')).toMatchObject({ anchor: 't/b', multi: false });
    expect(list(selectOne('t/b'))).toEqual(['t/b']);
  });

  it('Cmd 加选和取消，起点跟着走', () => {
    const added = toggleOne(selectOne('t/a'), 't/c');
    expect(list(added)).toEqual(['t/a', 't/c']);
    expect(added).toMatchObject({ anchor: 't/c', multi: true });
    expect(list(toggleOne(added, 't/a'))).toEqual(['t/c']);
  });

  it('Shift 从起点连成一段，之前 Cmd 选的保留；再按 Shift 换范围，不累加', () => {
    const base = toggleOne(selectOne('t/a'), 't/c');
    const first = selectRange(base, 't/e', ORDER);
    expect(list(first)).toEqual(['t/a', 't/c', 't/d', 't/e']);
    expect(list(selectRange(first, 't/d', ORDER))).toEqual(['t/a', 't/c', 't/d']);
  });

  it('Shift+方向键一行一行扩，到头停住', () => {
    const one = stepRange(selectOne('t/d'), 1, ORDER);
    expect(list(one)).toEqual(['t/d', 't/e']);
    expect(list(stepRange(one, 1, ORDER))).toEqual(['t/d', 't/e']);
    expect(list(stepRange(one, -1, ORDER))).toEqual(['t/d']);
    expect(stepRange(NO_SELECTION, 1, ORDER)).toBe(NO_SELECTION);
  });

  it('全选只选给的这些行', () => {
    expect(list(selectAll(ORDER))).toEqual(ORDER);
  });
});

const page = (rel: string, name = rel): TopicTreeNode => ({ kind: 'page', rel, name, pageType: 'output' });
const folder = (rel: string, children: TopicTreeNode[] = []): TopicTreeNode => ({ kind: 'folder', rel, name: rel.split('/').pop()!, children });

describe('整组拖动规则', () => {
  it('文件夹和里面的东西同时选中，只算文件夹', () => {
    const nodes = [folder('t/报告'), page('t/报告/甲'), page('t/乙')];
    expect(topLevelNodes(nodes).map(node => node.rel)).toEqual(['t/报告', 't/乙']);
  });

  it('有一项拖进自己里面，整组放不下', () => {
    expect(canDropAllInto([folder('t/报告'), page('t/乙')], 't/报告/子')).toBe(false);
    expect(canDropAllInto([folder('t/报告'), page('t/乙')], 't/报告')).toBe(false);
  });

  it('全都已经在目标里不算落点，有一项不在就可以', () => {
    expect(canDropAllInto([page('t/甲'), page('t/乙')], 't')).toBe(false);
    expect(canDropAllInto([page('t/甲'), page('t/x/乙')], 't')).toBe(true);
  });
});

describe('导入占位行', () => {
  const row = (over: Partial<TreeImportRow>): TreeImportRow => ({ id: '1', dir: 't', name: '乙', format: 'pdf', size: 1, status: 'queued', ...over });
  const names = (level: TopicTreeNode[]) => level.map(node => node.name);

  it('占位行排在落点那一层的最后，原有的行不动', () => {
    const merged = mergeTreeImports('t', [folder('t/报告'), page('t/甲', '甲'), page('t/丙', '丙')], [row({})]);
    expect(names(merged)).toEqual(['报告', '甲', '丙', '乙']);
    expect(merged.find(node => node.name === '乙')).toMatchObject({ kind: 'book', pending: { id: '1' } });
  });

  it('子文件夹还不存在就先搭出来，别的主题的项不进来', () => {
    const merged = mergeTreeImports('t', [], [row({ dir: 't/研报/一季度' }), row({ id: '2', dir: 'u' })]);
    expect(names(merged)).toEqual(['研报']);
    const inner = (merged[0] as Extract<TopicTreeNode, { kind: 'folder' }>).children;
    expect(names(inner)).toEqual(['一季度']);
    expect(names((inner[0] as Extract<TopicTreeNode, { kind: 'folder' }>).children)).toEqual(['乙']);
  });

  it('导入完、真文件已经进树就不再出占位；还没刷出来时占位留着', () => {
    const book: TopicTreeNode = { kind: 'book', rel: 't/乙.pdf', name: '乙', bookId: 'b', format: 'pdf', unseen: true, fileRel: 't/乙.pdf' };
    expect(mergeTreeImports('t', [book], [row({ status: 'done', rel: 't/乙.pdf' })])).toHaveLength(1);
    expect(mergeTreeImports('t', [], [row({ status: 'done', rel: 't/乙.pdf' })])).toHaveLength(1);
  });

  it('没有相关导入时原样返回同一棵树', () => {
    const nodes = [page('t/甲')];
    expect(mergeTreeImports('t', nodes, [])).toBe(nodes);
  });
});

describe('松手先变样（后台再落盘）', () => {
  const tree = () => [folder('t/报告', [page('t/报告/乙.md', '乙')]), page('t/甲.md', '甲'), page('t/乙.md', '乙')];

  it('预估位置和落盘同一套撞名规则', () => {
    const [, first, second] = tree();
    expect(planTreeMoves('t', tree(), [first, second], 't/报告')).toEqual([
      { from: 't/甲.md', to: 't/报告/甲.md' },
      { from: 't/乙.md', to: 't/报告/乙 2.md' },
    ]);
  });

  it('移动：行离开原处、进目标文件夹并排好序', () => {
    const next = applyTreeOp('t', tree(), { kind: 'move', targetDir: 't/报告', moves: [{ from: 't/甲.md', to: 't/报告/甲.md' }], nodes: [page('t/甲.md', '甲')] });
    expect(next.map(node => node.name)).toEqual(['报告', '乙']);
    const inner = (next[0] as Extract<TopicTreeNode, { kind: 'folder' }>).children;
    expect(inner.map(node => node.rel)).toEqual(['t/报告/甲.md', 't/报告/乙.md']);
  });

  it('文件夹连里面的内容一起换路径', () => {
    const nodes = [folder('t/a', [page('t/a/x.md', 'x')]), folder('t/b')];
    const next = applyTreeOp('t', nodes, { kind: 'move', targetDir: 't/b', moves: [{ from: 't/a', to: 't/b/a' }], nodes: [nodes[0]] });
    const moved = (next[0] as Extract<TopicTreeNode, { kind: 'folder' }>).children[0] as Extract<TopicTreeNode, { kind: 'folder' }>;
    expect(moved.children[0].rel).toBe('t/b/a/x.md');
  });

  it('删除：行直接没了', () => {
    expect(applyTreeOp('t', tree(), { kind: 'delete', rels: ['t/甲.md', 't/报告'] }).map(node => node.name)).toEqual(['乙']);
  });

  it('真结果已经进树后，这一步不再起作用', () => {
    const real = [folder('t/报告', [page('t/报告/甲.md', '甲')])];
    expect(applyTreeOp('t', real, { kind: 'move', targetDir: 't/报告', moves: [{ from: 't/甲.md', to: 't/报告/甲.md' }], nodes: [page('t/甲.md', '甲')] })).toBe(real);
  });

  it('刷新到一半两头都找不到（文件列表先到、索引还没到）：用松手时那一行在新位置顶着', () => {
    const half = [folder('t/报告')];
    const next = applyTreeOp('t', half, { kind: 'move', targetDir: 't/报告', moves: [{ from: 't/甲.md', to: 't/报告/甲.md' }], nodes: [page('t/甲.md', '甲')] });
    expect((next[0] as Extract<TopicTreeNode, { kind: 'folder' }>).children.map(node => node.rel)).toEqual(['t/报告/甲.md']);
  });

  it('前端推算的目标文件夹不存在时不动', () => {
    const nodes = tree();
    expect(applyTreeOp('t', nodes, { kind: 'move', targetDir: 't/无', moves: [{ from: 't/甲.md', to: 't/无/甲.md' }], nodes: [nodes[1]] })).toBe(nodes);
  });

  it('改名：同一层换成新路径和新名字，文件夹里的也认得', () => {
    const op = { kind: 'rename' as const, from: 't/甲.md', to: 't/丙.md', name: '丙', node: page('t/甲.md', '甲') };
    const next = applyTreeOp('t', tree(), op);
    expect(next.map(node => node.rel)).not.toContain('t/甲.md');
    expect(findTreeNode(next, 't/丙.md')).toMatchObject({ kind: 'page', name: '丙' });

    const nested = [folder('t/报告', [page('t/报告/甲.md', '甲')])];
    const inner = applyTreeOp('t', nested, { ...op, from: 't/报告/甲.md', to: 't/报告/丙.md' });
    expect(findTreeNode(inner, 't/报告/丙.md')).toMatchObject({ name: '丙' });
    expect(findTreeNode(inner, 't/报告/甲.md')).toBeNull();
  });

  it('改名：新名字已经进树就不再起作用；刷新到一半两头都没有，用改名那一行顶着', () => {
    const op = { kind: 'rename' as const, from: 't/甲.md', to: 't/丙.md', name: '丙', node: page('t/甲.md', '甲') };
    const real = [page('t/丙.md', '丙')];
    expect(applyTreeOp('t', real, op)).toBe(real);
    expect(applyTreeOp('t', [], op)).toEqual([{ ...page('t/丙.md', '丙') }]);
  });

  it('文件夹改名：里面的行跟着换路径', () => {
    const nodes = [folder('t/a', [page('t/a/x.md', 'x')])];
    const next = applyTreeOp('t', nodes, { kind: 'rename', from: 't/a', to: 't/b', name: 'b', node: nodes[0] });
    expect(next[0]).toMatchObject({ rel: 't/b', name: 'b' });
    expect(findTreeNode(next, 't/b/x.md')).not.toBeNull();
  });
});
