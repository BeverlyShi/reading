// @vitest-environment node
/**
 * 主题即文件夹（批 1）：新布局下的类型 / 标题 / 归属 / 原文，链接本主题优先；老布局结果不变。
 */
import { describe, expect, it } from 'vitest';
import {
  buildWikiIndex, isSourceSnapshotRel, linkSignature, moveWikiIndexPage, pageLinkSignature, pageTypeOf, rebindBookLocations,
  updateWikiIndexPage, type WikiIndexPorts,
} from '../wikiIndex';
import { buildNameIndex, resolveName } from '../pageView';
import { parsePage, setQuestionStatus } from '../frontmatter';
import {
  applyRelMoves, isFolderTopicRel, isTopicRel, pageTitleOfRel, topicDirOf, topicDirsOfTree, topicRelOf,
} from '../wikiLayout';
import { serializeNativeTopic } from '../nativeTopic';
import { migrateTopicMarkdown } from '../topicDocument';
import type { WikiEntry } from '../wikiService';

function memoryPorts(files: Record<string, string>): WikiIndexPorts {
  const dirs = new Set<string>();
  for (const rel of Object.keys(files)) {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  const tree: WikiEntry[] = [
    ...[...dirs].map(d => ({ relPath: d, name: d.split('/').pop()!, isDir: true })),
    ...Object.keys(files).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false })),
  ];
  return { listTree: async () => tree, readFile: async rel => files[rel] ?? '' };
}

const page = (front: string, body = '') => `---\n${front}\n---\n\n${body}\n`;
const topic = (front = 'status: 未解答', body = '') => serializeNativeTopic(migrateTopicMarkdown(page(front, body)));

describe('wikiLayout', () => {
  it('主题 rel、标题、主题目录', () => {
    expect(topicRelOf('AI 记忆')).toBe('AI 记忆/主题.md');
    expect(isFolderTopicRel('AI 记忆/主题.md')).toBe(true);
    expect(isFolderTopicRel('questions/主题.md')).toBe(false);
    expect(isFolderTopicRel('待整理/主题.md')).toBe(false);
    expect(isFolderTopicRel('a/b/主题.md')).toBe(false);
    expect(isTopicRel('questions/x.md')).toBe(true);
    expect(isTopicRel('X/主题.md')).toBe(true);
    expect(isTopicRel('X/笔记.md')).toBe(false);
    expect(pageTitleOfRel('AI 记忆/主题.md')).toBe('AI 记忆');
    expect(pageTitleOfRel('AI 记忆/论文/x 摘录.md')).toBe('x 摘录');
    expect(pageTitleOfRel('questions/题.md')).toBe('题');
    expect(topicDirOf('X/论文/a.md')).toBe('X');
    expect(topicDirOf('concepts/a.md')).toBeNull();
    expect(topicDirOf('待整理/a.md')).toBeNull();
    expect(topicDirOf('CLAUDE.md')).toBeNull();
    expect(topicDirOf('Y/a.md', new Set(['X']))).toBeNull();
    expect([...topicDirsOfTree([{ relPath: 'X/主题.md', isDir: false }, { relPath: 'Y', isDir: true }])]).toEqual(['X']);
  });

  it('按前缀套挪动：文件夹自己与里面的都换，名字相近的不算', () => {
    const moves = [{ from: 'X', to: 'Y' }];
    expect(applyRelMoves('X', moves)).toBe('Y');
    expect(applyRelMoves('X/a/b.md', moves)).toBe('Y/a/b.md');
    expect(applyRelMoves('XZ/a.md', moves)).toBeNull();
  });
});

describe('pageTypeOf · 双模式', () => {
  it('老目录规则原样；新布局主题页只看 rel 就能定', () => {
    expect(pageTypeOf('questions/a.md')).toBe('question');
    expect(pageTypeOf('输出/a.md')).toBe('output');
    expect(pageTypeOf('输出/子/a.md')).toBeNull();
    expect(pageTypeOf('X/主题.md')).toBe('question');
    expect(pageTypeOf('X/笔记.md')).toBeNull(); // 不给页头判不出来
    expect(pageTypeOf('analyses/a.md')).toBeNull();
  });

  it('主题文件夹 / 待整理里按页头 type 判，放在哪个文件夹都一样；老的 concept / entity 按普通页面算', () => {
    const topicDirs = new Set(['X']);
    expect(pageTypeOf('X/a.md', { topicDirs, meta: { type: 'concept' } })).toBe('output');
    expect(pageTypeOf('X/论文/a.md', { topicDirs, meta: { type: 'entity' } })).toBe('output');
    // 老的「概念与实体」文件夹只是普通文件夹：挪进去的总结还是总结
    expect(pageTypeOf('X/概念与实体/a.md', { topicDirs, meta: {} })).toBe('output');
    expect(pageTypeOf('X/概念与实体/a.md', { topicDirs, meta: { type: 'entity' } })).toBe('output');
    expect(pageTypeOf('X/论文/书 摘录.md', { topicDirs, meta: { bookId: 'b1' } })).toBe('excerpt');
    expect(pageTypeOf('X/论文/书 摘录.md', { topicDirs, meta: {} })).toBe('output');
    expect(pageTypeOf('X/a.md', { topicDirs, meta: { type: 'excerpt' } })).toBe('excerpt');
    expect(pageTypeOf('X/a.md', { topicDirs, meta: { type: 'source' } })).toBeNull();
    expect(pageTypeOf('X/a.md', { topicDirs, meta: {} })).toBe('output');
    expect(pageTypeOf('Y/a.md', { topicDirs, meta: {} })).toBeNull();
    expect(pageTypeOf('待整理/a.md', { topicDirs, meta: {} })).toBe('output');
    expect(pageTypeOf('待整理/a.md', { topicDirs, meta: { type: 'entity' } })).toBe('output');
  });
});

describe('frontmatter · type 字段', () => {
  it('读出页头 type，没写就没有这个键；定点回写保留它', () => {
    expect(parsePage(page('type: entity')).meta.type).toBe('entity');
    expect('type' in parsePage(page('status: 未解答')).meta).toBe(false);
    const next = setQuestionStatus(page('type: concept\nstatus: 未解答'), '已回答');
    expect(parsePage(next).meta.type).toBe('concept');
    expect(parsePage(next).meta.status).toBe('已回答');
  });
});

describe('替身文件', () => {
  const files = {
    '甲/主题.md': topic('status: 未解答'),
    '乙/主题.md': topic('status: 未解答'),
    '乙/子/调研 引用.md': page('type: source-ref\nbook_id: b1', '调研 is stored elsewhere'),
    '乙/失效 引用.md': page('type: source-ref\nbook_id: 已删的书', ''),
  };
  const locations = new Map([['b1', '甲/调研.pdf']]);

  it('不成页，记进 sourceRefs；替身所在的主题也算有这本书', async () => {
    const index = await buildWikiIndex(memoryPorts(files), { bookLocations: locations });
    expect(index.byRel.has('乙/子/调研 引用.md')).toBe(false);
    expect(index.sourceRefs?.get('乙/子/调研 引用.md')).toBe('b1');
    expect(index.byRel.get('甲/主题.md')!.bookIds).toEqual(['b1']);
    expect(index.byRel.get('乙/主题.md')!.bookIds).toEqual(['b1']);
  });

  it('书已经不在了的替身不算这个主题的资料', async () => {
    const index = await buildWikiIndex(memoryPorts(files), { bookLocations: locations });
    expect(index.byRel.get('乙/主题.md')!.bookIds).not.toContain('已删的书');
  });

  it('换一份原文位置、改别的页，替身都还在', async () => {
    const index = await buildWikiIndex(memoryPorts(files), { bookLocations: locations });
    const rebound = rebindBookLocations(index, new Map([['b1', '丙/调研.pdf']]));
    expect(rebound.sourceRefs?.get('乙/子/调研 引用.md')).toBe('b1');
    expect(rebound.byRel.get('甲/主题.md')!.bookIds).toEqual([]);
    expect(rebound.byRel.get('乙/主题.md')!.bookIds).toEqual(['b1']);
    const edited = updateWikiIndexPage(rebound, '乙/新页.md', page('', '正文'), null);
    expect(edited.sourceRefs?.get('乙/子/调研 引用.md')).toBe('b1');
  });
});

describe('buildWikiIndex · 新布局', () => {
  const files = {
    'AI 记忆/主题.md': topic('status: 部分回答\nbook_ids:\n  - 页头里的书'),
    'AI 记忆/研究笔记.md': page('topic: 别的主题', '见 [[情景记忆]]'),
    'AI 记忆/概念与实体/情景记忆.md': page('type: concept'),
    'AI 记忆/概念与实体/MemGPT.md': page('type: entity'),
    'AI 记忆/论文/MemGPT 摘录.md': page('book_id: b1', '一段 ^k3f9a2'),
    'AI 记忆/文章/网页.md': page('type: source\nbook_id: b2', '正文'),
    '待整理/零散.md': page('', '[[情景记忆]]'),
    '没有主题文件/x.md': page(''),
    'questions/老主题.md': topic('status: 未解答\nbook_ids:\n  - b9'),
  };
  const locations = new Map([
    ['b1', 'AI 记忆/论文/MemGPT.pdf'],
    ['b2', 'AI 记忆/文章/网页.md'],
    ['b3', '待整理/c.pdf'],
    ['b4', 'AI 记忆乙/d.pdf'],
  ]);

  it('类型、标题、归属、原文', async () => {
    const index = await buildWikiIndex(memoryPorts(files), { bookLocations: locations });
    const topicPage = index.byRel.get('AI 记忆/主题.md')!;
    expect(topicPage.type).toBe('question');
    expect(topicPage.title).toBe('AI 记忆');
    expect(topicPage.status).toBe('部分回答');
    expect(topicPage.bookIds).toEqual(['b1', 'b2']); // 由位置推出，页头 book_ids 不算
    expect(topicPage.topic).toBeNull();

    expect(index.byRel.get('AI 记忆/研究笔记.md')).toMatchObject({ type: 'output', topic: 'AI 记忆' });
    expect(index.byRel.get('AI 记忆/概念与实体/情景记忆.md')).toMatchObject({ type: 'output', retiredType: true, topic: 'AI 记忆' });
    expect(index.byRel.get('AI 记忆/概念与实体/MemGPT.md')).toMatchObject({ type: 'output', retiredType: true, topic: 'AI 记忆' });
    expect(index.byRel.get('AI 记忆/论文/MemGPT 摘录.md')).toMatchObject({ type: 'excerpt', bookId: 'b1' });
    expect(index.bookIdToExcerpts.get('b1')).toEqual(['AI 记忆/论文/MemGPT 摘录.md']);
    expect(index.byRel.get('待整理/零散.md')).toMatchObject({ type: 'output', topic: null });
    expect(index.byRel.has('没有主题文件/x.md')).toBe(false);

    // 原文快照不进索引，但单独记着
    expect(index.byRel.has('AI 记忆/文章/网页.md')).toBe(false);
    expect(isSourceSnapshotRel(index, 'AI 记忆/文章/网页.md')).toBe(true);
    expect(index.sourceSnapshots?.get('AI 记忆/文章/网页.md')).toBe('b2');

    // 老布局主题页照旧读页头
    expect(index.byRel.get('questions/老主题.md')).toMatchObject({ type: 'question', title: '老主题', bookIds: ['b9'] });
    expect([...index.topicDirs!]).toEqual(['AI 记忆']);
  });

  it('书库位置变了：不读盘换一份位置重新装配，结果同全量', async () => {
    const before = await buildWikiIndex(memoryPorts(files), { bookLocations: locations });
    const moved = new Map(locations);
    moved.set('b3', 'AI 记忆/c.pdf');
    const rebound = rebindBookLocations(before, moved);
    expect(rebound.byRel.get('AI 记忆/主题.md')!.bookIds).toEqual(['b1', 'b2', 'b3']);
    expect(rebound).toEqual(await buildWikiIndex(memoryPorts(files), { bookLocations: moved }));
    expect(rebindBookLocations(rebound, new Map(moved))).toBe(rebound);
  });

  it('单页增量与全量重建结果一致（含类型变化与变成快照）', async () => {
    const full = await buildWikiIndex(memoryPorts(files), { bookLocations: locations });
    const editedText = page('type: excerpt\nbook_id: b1', '改了 [[MemGPT]]');
    const edited = updateWikiIndexPage(full, 'AI 记忆/研究笔记.md', editedText, null);
    const rebuilt = await buildWikiIndex(memoryPorts({ ...files, 'AI 记忆/研究笔记.md': editedText }), { bookLocations: locations });
    for (const p of rebuilt.byRel.values()) p.mtimeMs = null;
    for (const p of edited.byRel.values()) p.mtimeMs = null;
    expect(edited).toEqual(rebuilt);
    expect(edited.byRel.get('AI 记忆/研究笔记.md')?.type).toBe('excerpt');

    const snap = updateWikiIndexPage(full, 'AI 记忆/研究笔记.md', page('type: source'), null);
    expect(snap.byRel.has('AI 记忆/研究笔记.md')).toBe(false);
    expect(isSourceSnapshotRel(snap, 'AI 记忆/研究笔记.md')).toBe(true);
  });

  it('改名增量（挪路径 + 改写反链页）与全量重建结果一致', async () => {
    const full = await buildWikiIndex(memoryPorts(files), { bookLocations: locations });
    const { ['AI 记忆/概念与实体/情景记忆.md']: concept, ...rest } = files;
    const linking = page('topic: 别的主题', '见 [[情节记忆]]');
    const renamed = {
      ...rest,
      'AI 记忆/研究笔记.md': linking,
      'AI 记忆/概念与实体/情节记忆.md': concept,
    };
    let next = moveWikiIndexPage(full, 'AI 记忆/概念与实体/情景记忆.md', 'AI 记忆/概念与实体/情节记忆.md', concept, null);
    next = updateWikiIndexPage(next, 'AI 记忆/研究笔记.md', linking, null);
    const rebuilt = await buildWikiIndex(memoryPorts(renamed), { bookLocations: locations });
    for (const p of rebuilt.byRel.values()) p.mtimeMs = null;
    for (const p of next.byRel.values()) p.mtimeMs = null;
    expect(next.byRel.has('AI 记忆/概念与实体/情景记忆.md')).toBe(false);
    expect(next.byRel.get('AI 记忆/概念与实体/情节记忆.md')).toMatchObject({ type: 'output', title: '情节记忆' });
    expect(next.byRel).toEqual(rebuilt.byRel);
    expect(next.backlinks).toEqual(rebuilt.backlinks);
  });

  it('草稿签名与索引里那一页对得上（新布局主题页的原文不进签名）', async () => {
    const index = await buildWikiIndex(memoryPorts(files), { bookLocations: locations });
    for (const rel of ['AI 记忆/主题.md', 'AI 记忆/研究笔记.md', 'AI 记忆/概念与实体/情景记忆.md']) {
      expect(linkSignature(rel, files[rel as keyof typeof files])).toBe(pageLinkSignature(index.byRel.get(rel)!));
    }
  });
});

describe('链接 · 本主题优先', () => {
  const files = {
    '甲/主题.md': topic(),
    '甲/笔记.md': page('', '见 [[记忆]]'),
    '甲/概念与实体/记忆.md': page('type: concept'),
    '乙/主题.md': topic(),
    '乙/笔记 乙.md': page('', '见 [[记忆]]'),
    '乙/概念与实体/记忆.md': page('type: concept'),
    '丙/主题.md': topic(),
    '丙/笔记 丙.md': page('', '见 [[记忆]]'),
  };

  it('同名候选先选本主题的，跨主题重名不报警告', async () => {
    const index = await buildWikiIndex(memoryPorts(files));
    expect(index.byRel.get('甲/笔记.md')!.outLinks).toEqual(['甲/概念与实体/记忆.md']);
    expect(index.byRel.get('乙/笔记 乙.md')!.outLinks).toEqual(['乙/概念与实体/记忆.md']);
    // 本主题没有：按老规则取第一个
    expect(index.byRel.get('丙/笔记 丙.md')!.outLinks).toEqual(['乙/概念与实体/记忆.md']);
    expect(index.warnings.filter(w => w.includes('重名'))).toEqual([]);
  });

  it('视图层 resolveName 带当前页 rel 同样本主题优先，不带就是老规则', async () => {
    const index = await buildWikiIndex(memoryPorts(files));
    const names = buildNameIndex(index);
    expect(resolveName(names, '记忆', 'output', '甲/笔记.md')?.rel).toBe('甲/概念与实体/记忆.md');
    expect(resolveName(names, '记忆', 'output', '乙/笔记 乙.md')?.rel).toBe('乙/概念与实体/记忆.md');
    expect(resolveName(names, '记忆', 'output')?.rel).toBe('乙/概念与实体/记忆.md');
  });

  it('老布局跨目录重名照旧报警告', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'concepts/记忆.md': page(''),
      'entities/记忆.md': page(''),
      '输出/稿.md': page('', '[[记忆]]'),
    }));
    expect(index.byRel.get('输出/稿.md')!.outLinks).toEqual(['concepts/记忆.md']);
    expect(index.warnings.some(w => w.includes('跨目录重名'))).toBe(true);
  });
});
