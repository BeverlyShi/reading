import { describe, expect, it } from 'vitest';
import { applyTreeOp, buildTopicTree, canDropInto, filterTopicTree, flattenTopicTree, reorderTreeLevel, type TopicTreeNode, type TreeOrder } from '../topicTreeModel';

const T = 'AI 记忆';
const entries = [
  { relPath: T, name: T, isDir: true },
  { relPath: `${T}/主题.md`, name: '主题.md', isDir: false },
  { relPath: `${T}/论文`, name: '论文', isDir: true },
  { relPath: `${T}/论文/MemGPT.pdf`, name: 'MemGPT.pdf', isDir: false },
  { relPath: `${T}/论文/MemGPT 摘录.md`, name: 'MemGPT 摘录.md', isDir: false },
  { relPath: `${T}/概念与实体`, name: '概念与实体', isDir: true },
  { relPath: `${T}/概念与实体/情景记忆.md`, name: '情景记忆.md', isDir: false },
  { relPath: `${T}/概念与实体/.gitkeep`, name: '.gitkeep', isDir: false },
  { relPath: `${T}/文章`, name: '文章', isDir: true },
  { relPath: `${T}/文章/一篇网页.md`, name: '一篇网页.md', isDir: false },
  { relPath: `${T}/京都相册`, name: '京都相册', isDir: true },
  { relPath: `${T}/京都相册/IMG_1.jpg`, name: 'IMG_1.jpg', isDir: false },
  { relPath: `${T}/研究笔记.md`, name: '研究笔记.md', isDir: false },
  { relPath: `${T}/工作记忆.md`, name: '工作记忆.md', isDir: false },
  { relPath: `${T}/OpenAI.md`, name: 'OpenAI.md', isDir: false },
  { relPath: '别的主题/主题.md', name: '主题.md', isDir: false },
];
const page = (rel: string, title: string, type: string) => [rel, { rel, title, type }] as const;
const index = {
  byRel: new Map<string, any>([
    page(`${T}/主题.md`, T, 'question'),
    page(`${T}/论文/MemGPT 摘录.md`, 'MemGPT 摘录', 'excerpt'),
    page(`${T}/概念与实体/情景记忆.md`, '情景记忆', 'concept'),
    page(`${T}/研究笔记.md`, '研究笔记', 'output'),
    page(`${T}/工作记忆.md`, '工作记忆', 'concept'),
    page(`${T}/OpenAI.md`, 'OpenAI', 'entity'),
  ]),
};
const books = [
  { id: 'b1', title: 'MemGPT', format: 'pdf' as const, relPath: `${T}/论文/MemGPT.pdf`, firstOpenedAt: 1 },
  { id: 'b2', title: '一篇网页', format: 'article' as const, relPath: `${T}/文章/一篇网页.md`, firstOpenedAt: null },
  { id: 'b3', title: '京都相册', format: 'photos' as const, relPath: `${T}/京都相册`, firstOpenedAt: 1 },
];

const names = (nodes: TopicTreeNode[]) => nodes.map(n => n.name);

describe('buildTopicTree', () => {
  const tree = buildTopicTree(T, entries, index, books);

  it('没手排过：文件夹和文件混在一起按名字排；主题文件不进树', () => {
    expect(names(tree)).toEqual(['概念与实体', '工作记忆', '京都相册', '论文', '文章', '研究笔记', 'OpenAI']);
  });

  it('原文按书出，网页快照算原文不算页面，照片集文件夹整个算一份原文', () => {
    const papers = tree.find(n => n.name === '论文') as Extract<TopicTreeNode, { kind: 'folder' }>;
    // 摘录页跟着原文走，不单列
    expect(papers.children.map(n => [n.kind, n.name])).toEqual([['book', 'MemGPT']]);
    const article = (tree.find(n => n.name === '文章') as any).children[0];
    expect(article).toMatchObject({ kind: 'book', bookId: 'b2', unseen: true });
    expect(tree.find(n => n.name === '京都相册')).toMatchObject({ kind: 'book', format: 'photos' });
  });

  it('老的概念与实体文件夹只是普通文件夹，.gitkeep 这类非页面文件不出', () => {
    const old = tree.find(n => n.name === '概念与实体') as any;
    expect(old).not.toHaveProperty('knowledge');
    expect(names(old.children)).toEqual(['情景记忆']);
  });

  it('搜索留命中项和它的上级文件夹，展开后能看到', () => {
    const hit = filterTopicTree(tree, 'memgpt');
    expect(names(hit)).toEqual(['论文']);
    const rows = flattenTopicTree(hit, new Set(), true);
    expect(rows.map(r => r.node.name)).toEqual(['论文', 'MemGPT']);
  });

  it('存放在本主题、别的主题有替身的原文标成 shared；替身行本身不标', () => {
    const withRefs = { ...index, sourceRefs: new Map([['别的主题/MemGPT 引用.md', 'b1'], [`${T}/京都相册 引用.md`, 'b3']]) };
    const shared = buildTopicTree(T, entries, withRefs, books);
    const papers = shared.find(n => n.name === '论文') as Extract<TopicTreeNode, { kind: 'folder' }>;
    expect(papers.children[0]).toMatchObject({ bookId: 'b1', shared: true });
    // 本主题自己的替身不算「别的主题在用」
    expect(shared.find(n => n.name === '京都相册')).not.toHaveProperty('shared');
  });

  it('平铺只展开 expanded 里的文件夹', () => {
    const rows = flattenTopicTree(tree, new Set([`${T}/论文`]));
    expect(rows.map(r => [r.node.name, r.depth])).toContainEqual(['MemGPT', 1]);
    expect(rows.map(r => r.node.name)).not.toContain('情景记忆');
  });
});

describe('canDropInto', () => {
  const tree = buildTopicTree(T, entries, index, books);
  const find = (name: string): TopicTreeNode => flattenTopicTree(tree, new Set([`${T}/论文`, `${T}/概念与实体`, `${T}/文章`])).find(r => r.node.name === name)!.node;

  it('概念、实体、总结都能在文件夹之间随便挪', () => {
    expect(canDropInto(find('情景记忆'), `${T}/论文`)).toBe(true);
    expect(canDropInto(find('工作记忆'), `${T}/论文`)).toBe(true);
    expect(canDropInto(find('研究笔记'), `${T}/概念与实体`)).toBe(true);
    expect(canDropInto(find('概念与实体'), `${T}/论文`)).toBe(true);
  });

  it('原位置、自己和自己的子文件夹不能拖', () => {
    expect(canDropInto(find('MemGPT'), `${T}/论文`)).toBe(false);
    expect(canDropInto(find('论文'), `${T}/论文`)).toBe(false);
    expect(canDropInto(find('论文'), T)).toBe(false);
    expect(canDropInto(find('论文'), `${T}/论文/子`)).toBe(false);
  });
});

describe('buildTopicTree：二进制原文与替身', () => {
  // 真实的 listTree 只列文件夹和 .md，PDF、图片不在 entries 里
  const realEntries = [
    { relPath: T, name: T, isDir: true },
    { relPath: `${T}/论文`, name: '论文', isDir: true },
    { relPath: `${T}/市场调研 引用.md`, name: '市场调研 引用.md', isDir: false },
    { relPath: `${T}/失效 引用.md`, name: '失效 引用.md', isDir: false },
  ];
  const library = [
    { id: 'p1', title: 'MemGPT', format: 'pdf' as const, relPath: `${T}/论文/MemGPT.pdf`, firstOpenedAt: 1 },
    { id: 'i1', title: 'IMG_1.jpg', format: 'image' as const, relPath: `${T}/IMG_1.jpg`, firstOpenedAt: null },
    { id: 'o1', title: '市场调研.pdf', format: 'pdf' as const, relPath: '别的主题/市场调研.pdf', firstOpenedAt: 1 },
    { id: 'g1', title: '丢了文件夹.pdf', format: 'pdf' as const, relPath: `${T}/已删文件夹/丢了文件夹.pdf`, firstOpenedAt: 1 },
  ];
  const withRefs = {
    byRel: new Map<string, any>(),
    sourceRefs: new Map([[`${T}/市场调研 引用.md`, 'o1'], [`${T}/失效 引用.md`, 'gone']]),
  };
  const tree = buildTopicTree(T, realEntries, withRefs, library);

  it('不在 entries 里的 PDF、图片也出现在左栏', () => {
    const papers = tree.find(n => n.name === '论文') as Extract<TopicTreeNode, { kind: 'folder' }>;
    expect(papers.children.map(n => n.name)).toEqual(['MemGPT']);
    expect(tree.find(n => n.name === 'IMG_1.jpg')).toMatchObject({ kind: 'book', format: 'image', unseen: true });
  });

  it('所在文件夹不在树里的原文挂在根下，不会消失', () => {
    expect(tree.find(n => n.name === '丢了文件夹.pdf')).toBeTruthy();
  });

  it('替身显示成它引用的那本书，带 reference 和真文件位置', () => {
    expect(tree.find(n => n.name === '市场调研.pdf')).toMatchObject({
      kind: 'book', bookId: 'o1', reference: true, rel: `${T}/市场调研 引用.md`, fileRel: '别的主题/市场调研.pdf',
    });
  });

  it('书已经不在的替身不出', () => {
    expect(tree.find(n => n.name.includes('失效'))).toBeUndefined();
  });

  it('别的主题里的书不混进来', () => {
    expect(tree.filter(n => n.kind === 'book' && !n.reference && n.bookId === 'o1')).toEqual([]);
  });
});

describe('混排与手排', () => {
  const S = '学习路线';
  const mixed = [
    { relPath: S, name: S, isDir: true },
    { relPath: `${S}/10 b`, name: '10 b', isDir: true },
    { relPath: `${S}/学习指南.md`, name: '学习指南.md', isDir: false },
    { relPath: `${S}/01 a`, name: '01 a', isDir: true },
    { relPath: `${S}/01 a/甲.md`, name: '甲.md', isDir: false },
    { relPath: `${S}/01 a/乙.md`, name: '乙.md', isDir: false },
    { relPath: `${S}/02 c.md`, name: '02 c.md', isDir: false },
  ];
  const pages = {
    byRel: new Map<string, any>([
      page(`${S}/学习指南.md`, '学习指南', 'output'),
      page(`${S}/02 c.md`, '02 c', 'output'),
      page(`${S}/01 a/甲.md`, '甲', 'output'),
      page(`${S}/01 a/乙.md`, '乙', 'output'),
    ]),
  };

  it('没手排过：文件夹和页面不分先后，按名字自然排序（02 在 10 前面）', () => {
    expect(names(buildTopicTree(S, mixed, pages, []))).toEqual(['01 a', '02 c', '10 b', '学习指南']);
  });

  it('按顺序记录排；记录外的按名字排在后面，记录里已经没有的名字跳过', () => {
    const order: TreeOrder = new Map([
      [S, ['学习指南.md', '已删掉.md', '10 b']],
      [`${S}/01 a`, ['乙.md', '甲.md']],
    ]);
    const tree = buildTopicTree(S, mixed, pages, [], order);
    expect(names(tree)).toEqual(['学习指南', '10 b', '01 a', '02 c']);
    const inner = (tree.find(node => node.name === '01 a') as Extract<TopicTreeNode, { kind: 'folder' }>).children;
    expect(names(inner)).toEqual(['乙', '甲']);
  });

  it('拖到两项之间：这一层的新顺序（一组保持相对顺序，跨层来的用落盘后的名字）', () => {
    const level = buildTopicTree(S, mixed, pages, []);
    // 「学习指南」插到「01 a」前面
    expect(reorderTreeLevel(level, [{ rel: `${S}/学习指南.md`, name: '学习指南.md' }], `${S}/01 a`)).toEqual(['学习指南.md', '01 a', '02 c.md', '10 b']);
    // 两项一起放到最后，外面挪进来的那项叫「甲 2.md」
    expect(reorderTreeLevel(level, [{ rel: `${S}/01 a`, name: '01 a' }, { rel: `${S}/x/甲.md`, name: '甲 2.md' }], null))
      .toEqual(['02 c.md', '10 b', '学习指南.md', '01 a', '甲 2.md']);
  });

  it('松手先变样：挪进来的按顺序记录落位，改名原地换名字', () => {
    const order: TreeOrder = new Map([[S, ['学习指南.md', '甲.md', '01 a', '02 c.md', '10 b']]]);
    const tree = buildTopicTree(S, mixed, pages, [], order);
    const jia = (tree.find(node => node.name === '01 a') as Extract<TopicTreeNode, { kind: 'folder' }>).children.find(node => node.name === '甲')!;
    const moved = applyTreeOp(S, tree, { kind: 'move', targetDir: S, moves: [{ from: jia.rel, to: `${S}/甲.md` }], nodes: [jia] }, order);
    expect(names(moved)).toEqual(['学习指南', '甲', '01 a', '02 c', '10 b']);

    const guide = tree.find(node => node.name === '学习指南')!;
    const renamed = applyTreeOp(S, tree, { kind: 'rename', from: guide.rel, to: `${S}/总览.md`, name: '总览', node: guide }, order);
    expect(names(renamed)).toEqual(['总览', '01 a', '02 c', '10 b']);
  });
});
