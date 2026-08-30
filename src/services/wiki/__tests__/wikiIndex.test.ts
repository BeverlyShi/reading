import { describe, it, expect } from 'vitest';
import { buildWikiIndex, pageTypeOf, type WikiIndexPorts } from '../wikiIndex';
import type { WikiEntry } from '../wikiService';

/** 内存 ports：喂一张 rel → 文件内容的表，不碰 Tauri */
function memoryPorts(files: Record<string, string>, opts: { unreadable?: string[] } = {}): WikiIndexPorts {
  const dirs = new Set<string>();
  for (const rel of Object.keys(files)) {
    const parts = rel.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  const tree: WikiEntry[] = [
    ...[...dirs].map(d => ({ relPath: d, name: d.split('/').pop()!, isDir: true })),
    ...Object.keys(files).map(rel => ({ relPath: rel, name: rel.split('/').pop()!, isDir: false })),
  ];
  return {
    listTree: async () => tree,
    readFile: async (rel: string) => {
      if (opts.unreadable?.includes(rel)) throw new Error('读取失败');
      return files[rel] ?? '';
    },
  };
}

const page = (front: string, body = '') => `---\n${front}\n---\n\n${body}\n`;

describe('pageTypeOf', () => {
  it('四目录按目录定类型，子目录也算', () => {
    expect(pageTypeOf('questions/a.md')).toBe('question');
    expect(pageTypeOf('sources/2026/b.md')).toBe('source');
    expect(pageTypeOf('concepts/c.md')).toBe('concept');
    expect(pageTypeOf('entities/d.md')).toBe('entity');
  });

  it('固定页与目录外的一切忽略（含残留 log.md）', () => {
    expect(pageTypeOf('log.md')).toBeNull();
    expect(pageTypeOf('CLAUDE.md')).toBeNull();
    expect(pageTypeOf('analyses/旧口径.md')).toBeNull();
    expect(pageTypeOf('questions/图.png')).toBeNull();
  });
});

describe('buildWikiIndex', () => {
  it('按目录归类、忽略非四目录文件', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'questions/问题A.md': page('status: 已回答'),
      'questions/问题B.md': page('status: 未解答'),
      'sources/某本书.md': page('book_id: bk-1'),
      'concepts/概念.md': page('created_at: 2026-08-30'),
      'entities/某人.md': page(''),
      'log.md': '# Log',
      'CLAUDE.md': '# 规范',
      'analyses/旧分析.md': page('status: 已回答'),
    }));
    expect(index.byRel.size).toBe(5);
    expect(index.byType.question.map(p => p.title)).toEqual(['问题A', '问题B']);
    expect(index.byType.source).toHaveLength(1);
    expect(index.byRel.get('questions/问题A.md')?.status).toBe('已回答');
    expect(index.byRel.has('analyses/旧分析.md')).toBe(false);
  });

  it('book_id → 来源页；重复认领以树序第一个为准', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'sources/a.md': page('book_id: bk-1'),
      'sources/b.md': page('book_id: bk-1'),
      'sources/c.md': page('book_id: bk-2'),
      'questions/q.md': page('book_id: bk-3'),
    }));
    expect(index.bookIdToSource.get('bk-1')).toBe('sources/a.md');
    expect(index.bookIdToSource.get('bk-2')).toBe('sources/c.md');
    expect(index.bookIdToSource.has('bk-3')).toBe(false); // 只有来源页认领书
  });

  it('链接解析成 rel，悬空的保留原名', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'questions/问题.md': page('status: 未解答', '见 [[某本书]] 与 [[还没写的页]]'),
      'sources/某本书.md': page('book_id: bk-1'),
    }));
    const q = index.byRel.get('questions/问题.md')!;
    expect(q.outLinks).toEqual(['sources/某本书.md']);
    expect(q.danglingLinks).toEqual(['还没写的页']);
  });

  it('跨目录重名：同目录优先，其次 questions→sources→concepts→entities', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'concepts/重名.md': page('', ''),
      'sources/重名.md': page('', ''),
      'entities/来源侧.md': page('', ''),
      'sources/发起页.md': page('', '看 [[重名]]'),
      'questions/发问页.md': page('', '看 [[重名]]'),
    }));
    // 同目录（sources）优先
    expect(index.byRel.get('sources/发起页.md')!.outLinks).toEqual(['sources/重名.md']);
    // 没有同目录候选时按 questions→sources→concepts→entities 取第一个
    expect(index.byRel.get('questions/发问页.md')!.outLinks).toEqual(['sources/重名.md']);
    expect(index.warnings.join()).toContain('重名');
  });

  it('backlinks 由正文链接与 relations 一起反推', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'questions/父问题.md': page('relations:\n  children:\n    - 子问题.md'),
      'questions/子问题.md': page('relations:\n  parent:\n    - 父问题.md'),
      'sources/书.md': page('book_id: bk-1', '回答了 [[子问题]]'),
      'concepts/无人链.md': page(''),
    }));
    expect(index.backlinks.get('questions/子问题.md')).toEqual(['questions/父问题.md', 'sources/书.md']);
    expect(index.backlinks.get('questions/父问题.md')).toEqual(['questions/子问题.md']);
    expect(index.backlinks.has('concepts/无人链.md')).toBe(false);
  });

  it('自引不算入链', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'questions/自恋.md': page('', '见 [[自恋]]'),
    }));
    expect(index.backlinks.has('questions/自恋.md')).toBe(false);
    expect(index.byRel.get('questions/自恋.md')!.outLinks).toEqual(['questions/自恋.md']);
  });

  it('单个文件读失败只跳过它，其余照常入索引', async () => {
    const index = await buildWikiIndex(
      memoryPorts(
        { 'questions/坏页.md': page(''), 'questions/好页.md': page('status: 已回答') },
        { unreadable: ['questions/坏页.md'] },
      ),
    );
    expect(index.byRel.size).toBe(1);
    expect(index.byRel.has('questions/好页.md')).toBe(true);
    expect(index.warnings.join()).toContain('questions/坏页.md');
  });

  it('页头 warning 带上文件名', async () => {
    const index = await buildWikiIndex(memoryPorts({ 'questions/q.md': page('status: 瞎写') }));
    expect(index.warnings[0]).toContain('questions/q.md');
    expect(index.warnings[0]).toContain('status');
  });

  it('空 wiki 得到空索引', async () => {
    const index = await buildWikiIndex(memoryPorts({}));
    expect(index.byRel.size).toBe(0);
    expect(index.byType.question).toEqual([]);
    expect(index.warnings).toEqual([]);
  });
});
