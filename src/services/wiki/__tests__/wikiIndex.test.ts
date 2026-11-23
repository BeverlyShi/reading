// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  buildWikiIndex, isLegacySourceRel, labelModules, linkSignature, pageLinkSignature, pageTypeOf, updateWikiIndexPage, withLegacySourcePages,
  type WikiIndex, type WikiIndexPorts,
} from '../wikiIndex';
import { serializeNativeTopic } from '../nativeTopic';
import { migrateTopicMarkdown } from '../topicDocument';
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
  it('五目录按目录定类型，子目录也算', () => {
    expect(pageTypeOf('questions/a.md')).toBe('question');
    expect(pageTypeOf('excerpts/x.md')).toBe('excerpt');
    expect(pageTypeOf('concepts/c.md')).toBe('concept');
    expect(pageTypeOf('entities/d.md')).toBe('entity');
  });

  it('输出目录是第五类页面，只认直接挂着的文件', () => {
    expect(pageTypeOf('输出/一篇文章.md')).toBe('output');
    expect(pageTypeOf('输出/子目录/y.md')).toBeNull();
  });

  it('遗留的 sources/ 不算页面，只认作待迁移的旧内容总结', () => {
    expect(pageTypeOf('sources/b.md')).toBeNull();
    expect(pageTypeOf('sources/2026/b.md')).toBeNull();
    expect(isLegacySourceRel('sources/2026/b.md')).toBe(true);
    expect(isLegacySourceRel('sources/CLAUDE.md')).toBe(false);
    expect(isLegacySourceRel('输出/b.md')).toBe(false);
  });

  it('固定页与目录外的一切忽略（含残留 log.md）', () => {
    expect(pageTypeOf('log.md')).toBeNull();
    expect(pageTypeOf('CLAUDE.md')).toBeNull();
    expect(pageTypeOf('analyses/旧口径.md')).toBeNull();
    expect(pageTypeOf('questions/图.png')).toBeNull();
  });
});

describe('buildWikiIndex · 摘录页', () => {
  it('摘录页按页头 book_id 归到这份资料下', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'sources/一本书.md': page('book_id: b1'),
      'excerpts/一本书.md': page('book_id: b1', '划下的一段 ^k3f9a2'),
      'excerpts/另一本.md': page('book_id: b2'),
      'excerpts/没写页头.md': page('created_at: 2026-09-14'),
    }));
    expect(index.byRel.get('excerpts/一本书.md')?.type).toBe('excerpt');
    expect([...index.byType.excerpt.map(p => p.rel)].sort()).toEqual(['excerpts/一本书.md', 'excerpts/另一本.md', 'excerpts/没写页头.md']);
    expect(index.bookIdToExcerpts.get('b1')).toEqual(['excerpts/一本书.md']);
    expect(index.bookIdToExcerpts.get('b2')).toEqual(['excerpts/另一本.md']);
    expect(index.byRel.has('sources/一本书.md')).toBe(false);
  });

  it('摘录页的「原文位置」链接是书链接，不算悬空的页面互链', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'excerpts/一本书.md': page('book_id: b1', '一段 ^k3f9a2\n\n[[book:b1?pos=epubcfi(%2F6%2F14!%2F4%2F2)|原文位置]]'),
    }));
    expect(index.byRel.get('excerpts/一本书.md')?.danglingLinks).toEqual([]);
  });
});

describe('buildWikiIndex · 输出页', () => {
  it('输出文档进索引，归到 byType.output', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'questions/问题A.md': page('status: 未解答'),
      '输出/一篇文章.md': '# 随便写\n',
      '输出/草稿/半成品.md': '# 不算\n',
    }));
    expect(index.byRel.get('输出/一篇文章.md')?.type).toBe('output');
    expect(index.byType.output.map(p => p.title)).toEqual(['一篇文章']);
    expect(index.byRel.has('输出/草稿/半成品.md')).toBe(false);
  });

  it('输出页正文的 [[链接]]：出链解析到目标，目标多一条入链', async () => {
    const index = await buildWikiIndex(memoryPorts({
      '输出/一篇文章.md': '正文引了 [[问题A]] 与 [[折现率]]。\n',
      'questions/问题A.md': page('status: 未解答'),
      'concepts/折现率.md': page(''),
    }));
    expect(index.byRel.get('输出/一篇文章.md')!.outLinks)
      .toEqual(['questions/问题A.md', 'concepts/折现率.md']);
    expect(index.backlinks.get('concepts/折现率.md')).toEqual(['输出/一篇文章.md']);
  });

  it('wiki 页链到输出页同样解析得到', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'questions/问题A.md': page('status: 未解答', '写在 [[一篇文章]] 里了'),
      '输出/一篇文章.md': '正文\n',
    }));
    expect(index.byRel.get('questions/问题A.md')!.outLinks).toEqual(['输出/一篇文章.md']);
  });

  it('与骨架页重名时输出排最后：别的页链过去落在问题页', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'questions/同名.md': page('status: 未解答'),
      '输出/同名.md': '正文\n',
      'concepts/引用者.md': page('', '见 [[同名]]'),
    }));
    expect(index.byRel.get('concepts/引用者.md')!.outLinks).toEqual(['questions/同名.md']);
  });
});

describe('buildWikiIndex', () => {
  it('按目录归类、忽略五目录之外的文件（含遗留的 sources/）', async () => {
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
    expect(index.byRel.size).toBe(4);
    expect(index.byType.question.map(p => p.title)).toEqual(['问题A', '问题B']);
    expect(Object.keys(index.byType).sort()).toEqual(['concept', 'entity', 'excerpt', 'output', 'question']);
    expect(index.byRel.has('sources/某本书.md')).toBe(false);
    expect(index.byRel.get('questions/问题A.md')?.status).toBe('已回答');
    expect(index.byRel.has('analyses/旧分析.md')).toBe(false);
  });

  it('迁移用索引：并进遗留的内容总结，名字解析与反链同内容总结还在时一样，界面索引不受影响', async () => {
    const live = await buildWikiIndex(memoryPorts({
      'questions/问题.md': page('status: 未解答', '见 [[某本书]]'),
      'concepts/某本书.md': page(''),
      'sources/某本书.md': page('book_id: bk-1', '讲了 [[问题]]'),
    }));
    expect(live.byRel.get('questions/问题.md')!.outLinks).toEqual(['concepts/某本书.md']);

    const full = withLegacySourcePages(live, [
      { rel: 'sources/某本书.md', text: page('book_id: bk-1', '讲了 [[问题]]') },
      { rel: 'concepts/冒名.md', text: page('') },
    ]);
    expect(full.byRel.get('sources/某本书.md')?.type).toBe('source');
    expect(full.byRel.get('sources/某本书.md')?.bookId).toBe('bk-1');
    expect(full.byRel.has('concepts/冒名.md')).toBe(false);
    // 重名裁决的排位照旧：questions → sources → 其余
    expect(full.byRel.get('questions/问题.md')!.outLinks).toEqual(['sources/某本书.md']);
    expect(full.backlinks.get('sources/某本书.md')).toEqual(['questions/问题.md']);
    expect(full.backlinks.get('questions/问题.md')).toEqual(['sources/某本书.md']);
    expect(live.byRel.has('sources/某本书.md')).toBe(false);
  });

  it('主题页 book_ids 解析为去重后的直接原书关联', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'questions/q.md': page('book_ids:\n  - bk-1\n  - bk-1\n  - bk-2'),
    }));
    expect(index.byRel.get('questions/q.md')?.bookIds).toEqual(['bk-1', 'bk-2']);
  });

  it('链接解析成 rel，悬空的保留原名', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'questions/问题.md': page('status: 未解答', '见 [[某本书]] 与 [[还没写的页]]'),
      'concepts/某本书.md': page(''),
    }));
    const q = index.byRel.get('questions/问题.md')!;
    expect(q.outLinks).toEqual(['concepts/某本书.md']);
    expect(q.danglingLinks).toEqual(['还没写的页']);
  });

  it('跨目录重名：同目录优先，其次 questions→excerpts→concepts→entities→输出', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'entities/重名.md': page('', ''),
      'concepts/重名.md': page('', ''),
      'entities/发起页.md': page('', '看 [[重名]]'),
      'questions/发问页.md': page('', '看 [[重名]]'),
    }));
    // 同目录（entities）优先
    expect(index.byRel.get('entities/发起页.md')!.outLinks).toEqual(['entities/重名.md']);
    // 没有同目录候选时按类型顺序取第一个
    expect(index.byRel.get('questions/发问页.md')!.outLinks).toEqual(['concepts/重名.md']);
    expect(index.warnings.join()).toContain('重名');
  });

  it('完整 wiki rel 优先精确解析同名主题，普通标题仍走类型 fallback', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'questions/a/主题.md': page('', ''),
      'questions/b/主题.md': page('', ''),
      '输出/回链.md': '回到 [[questions/b/主题.md]]，普通引用 [[主题]]。\n',
    }));
    expect(index.byRel.get('输出/回链.md')!.outLinks).toEqual([
      'questions/b/主题.md', 'questions/a/主题.md',
    ]);
  });

  it('backlinks 只由正文链接反推：老页头 relations、页头 topic 都不算', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'questions/父问题.md': page('relations:\n  children:\n    - 子问题.md'),
      'questions/子问题.md': page('relations:\n  parent:\n    - 父问题.md'),
      'concepts/书.md': page('topic: 父问题', '回答了 [[子问题]]'),
      'concepts/无人链.md': page(''),
    }));
    expect(index.backlinks.get('questions/子问题.md')).toEqual(['concepts/书.md']);
    expect(index.backlinks.has('questions/父问题.md')).toBe(false);
    expect(index.backlinks.has('concepts/无人链.md')).toBe(false);
    expect(index.byRel.get('concepts/书.md')).toMatchObject({ topic: '父问题' });
    expect(index.byRel.get('questions/子问题.md')).toMatchObject({ legacyRelations: true });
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
    expect(index.readFailures).toEqual(['questions/坏页.md']);
  });

  it('列目录失败向调用方抛错，不能伪装成成功读取的空库', async () => {
    await expect(buildWikiIndex({
      listTree: async () => { throw new Error('目录暂不可读'); },
      readFile: async () => '',
    })).rejects.toThrow('目录暂不可读');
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

/**
 * updateWikiIndexPage 的验收标准只有一条：改一页后的增量结果与「照新盘面全量重建一遍」
 * 一字不差。所以每个用例都跑两条路径比对，而不是各自钉几个字段。
 */
describe('updateWikiIndexPage', () => {
  /** 索引压成可比较的普通结构（Map 与页对象直接 toEqual 会连引用一起较真） */
  function shape(index: WikiIndex) {
    return {
      pages: [...index.byRel.values()].map(p => ({ ...p })),
      byType: Object.fromEntries(
        Object.entries(index.byType).map(([type, list]) => [type, list.map(p => p.title)]),
      ),
      backlinks: [...index.backlinks],
      bookIdToExcerpts: [...index.bookIdToExcerpts],
      warnings: index.warnings,
    };
  }

  /** 建 S1 的索引 → 增量改一页；同时按 S2 全量建一遍，两边对齐 mtimeMs（都是 null） */
  async function bothWays(files: Record<string, string>, rel: string, text: string) {
    const prev = await buildWikiIndex(memoryPorts(files));
    const incremental = updateWikiIndexPage(prev, rel, text, null);
    const full = await buildWikiIndex(memoryPorts({ ...files, [rel]: text }));
    return { prev, incremental, full };
  }

  it('正文加链接：目标多出一条入链', async () => {
    const { incremental, full } = await bothWays({
      'questions/问题.md': page('status: 未解答', '还没引用什么'),
      'concepts/某本书.md': page(''),
    }, 'questions/问题.md', page('status: 未解答', '见 [[某本书]]'));

    expect(incremental.byRel.get('questions/问题.md')!.outLinks).toEqual(['concepts/某本书.md']);
    expect(incremental.backlinks.get('concepts/某本书.md')).toEqual(['questions/问题.md']);
    expect(shape(incremental)).toEqual(shape(full));
  });

  it('正文删链接：入链只剩别人那条，顺序照旧', async () => {
    const { incremental, full } = await bothWays({
      'questions/甲.md': page('', '见 [[某本书]]'),
      'questions/乙.md': page('', '也见 [[某本书]]'),
      'concepts/某本书.md': page(''),
    }, 'questions/甲.md', page('', '不提了'));

    expect(incremental.byRel.get('questions/甲.md')!.outLinks).toEqual([]);
    expect(incremental.backlinks.get('concepts/某本书.md')).toEqual(['questions/乙.md']);
    expect(shape(incremental)).toEqual(shape(full));
  });

  it('链到不存在的页 → 悬空；改回去悬空消失', async () => {
    const files = { 'questions/问题.md': page('', '正文') };
    const added = await bothWays(files, 'questions/问题.md', page('', '见 [[还没写的页]]'));
    expect(added.incremental.byRel.get('questions/问题.md')!.danglingLinks).toEqual(['还没写的页']);
    expect(shape(added.incremental)).toEqual(shape(added.full));

    const removed = await bothWays(
      { 'questions/问题.md': page('', '见 [[还没写的页]]') },
      'questions/问题.md',
      page('', '正文'),
    );
    expect(removed.incremental.byRel.get('questions/问题.md')!.danglingLinks).toEqual([]);
    expect(shape(removed.incremental)).toEqual(shape(removed.full));
  });

  it('页头 topic 增删：归属跟着变，不进入链', async () => {
    const files = {
      'questions/父问题.md': page(''),
      '输出/子.md': page(''),
    };
    const added = await bothWays(files, '输出/子.md', page('topic: 父问题'));
    expect(added.incremental.byRel.get('输出/子.md')?.topic).toBe('父问题');
    expect(added.incremental.backlinks.has('questions/父问题.md')).toBe(false);
    expect(shape(added.incremental)).toEqual(shape(added.full));

    const removed = await bothWays({ ...files, '输出/子.md': page('topic: 父问题') }, '输出/子.md', page(''));
    expect(removed.incremental.byRel.get('输出/子.md')?.topic).toBeNull();
    expect(shape(removed.incremental)).toEqual(shape(removed.full));
  });

  it('跨目录重名警告随唯一一处链接的增删出现和消失', async () => {
    const files = {
      'concepts/重名.md': page(''),
      'entities/重名.md': page(''),
      'questions/发问页.md': page('', '正文'),
    };
    const added = await bothWays(files, 'questions/发问页.md', page('', '看 [[重名]]'));
    expect(added.incremental.warnings.join()).toContain('跨目录重名');
    expect(shape(added.incremental)).toEqual(shape(added.full));

    const removed = await bothWays(
      { ...files, 'questions/发问页.md': page('', '看 [[重名]]') },
      'questions/发问页.md',
      page('', '正文'),
    );
    expect(removed.incremental.warnings).toEqual([]);
    expect(shape(removed.incremental)).toEqual(shape(removed.full));
  });

  it('摘录页改 book_id：归属换绑', async () => {
    const { incremental, full } = await bothWays({
      'excerpts/甲书.md': page('book_id: bk-1'),
      'excerpts/乙书.md': page('book_id: bk-2'),
    }, 'excerpts/甲书.md', page('book_id: bk-9'));

    expect(incremental.bookIdToExcerpts.get('bk-9')).toEqual(['excerpts/甲书.md']);
    expect(incremental.bookIdToExcerpts.has('bk-1')).toBe(false);
    expect(shape(incremental)).toEqual(shape(full));
  });

  it('页头改动（status / created_at）落到页对象上', async () => {
    const { incremental, full } = await bothWays({
      'questions/问题.md': page('status: 未解答'),
    }, 'questions/问题.md', page('status: 已回答\ncreated_at: 2026-08-30'));

    const q = incremental.byRel.get('questions/问题.md')!;
    expect(q.status).toBe('已回答');
    expect(q.createdAt).toBe('2026-08-30');
    expect(shape(incremental)).toEqual(shape(full));
  });

  it('新页：插进索引，其余照旧', async () => {
    const files = { 'questions/问题.md': page('', '见 [[新概念]]') };
    const { incremental, full } = await bothWays(files, 'concepts/新概念.md', page('', '正文'));

    expect(incremental.byRel.has('concepts/新概念.md')).toBe(true);
    expect(incremental.byRel.get('questions/问题.md')!.outLinks).toEqual(['concepts/新概念.md']);
    // 新页排在末尾，警告顺序与全量可能不同，别的都得一致
    expect({ ...shape(incremental), warnings: [...incremental.warnings].sort() })
      .toEqual({ ...shape(full), warnings: [...full.warnings].sort() });
  });

  it('五目录之外的 rel（含遗留的 sources/）原样返回，不重建', async () => {
    const prev = await buildWikiIndex(memoryPorts({ 'questions/问题.md': page('') }));
    expect(updateWikiIndexPage(prev, 'log.md', '# Log', null)).toBe(prev);
    expect(updateWikiIndexPage(prev, 'sources/旧.md', page('book_id: bk-1'), null)).toBe(prev);
  });

  it('旧索引不被改动，新旧不共享页对象', async () => {
    const { prev, incremental } = await bothWays({
      'questions/问题.md': page('', '正文'),
      'concepts/概念.md': page(''),
    }, 'questions/问题.md', page('', '见 [[概念]]'));

    expect(prev.byRel.get('questions/问题.md')!.outLinks).toEqual([]);
    expect(prev.backlinks.has('concepts/概念.md')).toBe(false);
    expect(incremental.byRel.get('concepts/概念.md')).not.toBe(prev.byRel.get('concepts/概念.md'));
  });
});

describe('buildWikiIndex · 一行摘要', () => {
  const summaryOf = (index: WikiIndex) => index.byRel.get('concepts/概念.md')!.summary;

  it('取正文第一段，链接换成看得懂的字', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'concepts/概念.md': page('', '这是**第一段**，讲的是 [[另一个概念|别名]] 与 [[某本书#^k3f9a2]]。 ^ab12cd'),
      'concepts/另一个概念.md': page(''),
    }));
    expect(summaryOf(index)).toBe('这是第一段，讲的是 别名 与 某本书。');
  });

  it('原文 / 订阅角标没有字可读：去掉不露 ID，整行只有角标就取下一行；带别名的照显示别名', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'concepts/概念.md': page('', [
        '[[book:4f834664-d6f8-44e6-bdc7-ef3962dd306e]]',
        '',
        '推文线程的要点 [[book:b1?pos=epubcfi(/6/2)]][[feed:f1]]，见 [[book:b2|原书]]。',
      ].join('\n')),
    }));
    expect(summaryOf(index)).toBe('推文线程的要点，见 原书。');
  });

  it('跳过标题、列表、图片与围栏，取第一行像正文的', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'concepts/概念.md': page('', [
        '## 小标题',
        '',
        '- 列表项不算',
        '![图](./a.png)',
        ':::note',
        '真正的第一段在这里。',
      ].join('\n')),
    }));
    expect(summaryOf(index)).toBe('真正的第一段在这里。');
  });

  it('跳过开头的空段落占位（`&nbsp;` 与不换行空格），取到正文那句', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'concepts/概念.md': page('', ['&nbsp;', '', '&nbsp; ^ab12cd', '', '\u00a0', '', '空段落后面的正文。'].join('\n')),
    }));
    expect(summaryOf(index)).toBe('空段落后面的正文。');
  });

  it('模块代码块换成「自定义模块：标题」，源码不进摘要', async () => {
    const module = '```reading-module {"version":1,"title":"时间线","format":"react","layout":"block","width":100}\nexport default function T() {}\n```';
    const index = await buildWikiIndex(memoryPorts({ 'concepts/概念.md': page('', `${module}\n\n后面的正文。`) }));
    expect(summaryOf(index)).toBe('自定义模块：时间线');
    const untitled = '```reading-module {"version":1,"format":"html"}\n<p>x</p>\n```';
    expect(labelModules(`- 项\n${untitled.split('\n').map(line => `  ${line}`).join('\n')}`)).toBe('- 项\n  自定义模块');
  });

  it('没有正文就是空串，改一页后摘要跟着变', async () => {
    const index = await buildWikiIndex(memoryPorts({ 'concepts/概念.md': page('', '# 只有标题') }));
    expect(summaryOf(index)).toBe('');
    const next = updateWikiIndexPage(index, 'concepts/概念.md', page('', '补了一句正文。'), null);
    expect(summaryOf(next)).toBe('补了一句正文。');
  });
});

describe('linkSignature', () => {
  it('只随链接、归属主题与归属书变；改正文字不变；与索引里那一页同口径', async () => {
    const text = page('book_ids: [b1]\ntopic: 乙', '正文 [[甲]]');
    const index = await buildWikiIndex(memoryPorts({ 'questions/q.md': text }));
    const base = linkSignature('questions/q.md', text);
    expect(pageLinkSignature(index.byRel.get('questions/q.md')!)).toBe(base);
    expect(linkSignature('questions/q.md', page('book_ids: [b1]\ntopic: 乙', '改了正文 [[甲]] 接着写'))).toBe(base);
    expect(linkSignature('questions/q.md', page('book_ids: [b1]\ntopic: 乙', '正文 [[甲]] [[丙]]'))).not.toBe(base);
    expect(linkSignature('questions/q.md', page('book_ids: [b2]\ntopic: 乙', '正文 [[甲]]'))).not.toBe(base);
    expect(linkSignature('questions/q.md', page('book_ids: [b1]', '正文 [[甲]]'))).not.toBe(base);
  });

  it('主题原生 JSON 全文同样解析出正文链接', () => {
    const native = (body: string) => serializeNativeTopic(migrateTopicMarkdown(`---\nstatus: open\n---\n\n${body}\n`));
    const plain = linkSignature('questions/q.md', native('正文'));
    const linked = linkSignature('questions/q.md', native('正文 [[concepts/甲.md|甲]]'));
    expect(linked).not.toBe(plain);
    expect(linked).toContain('concepts/甲.md');
  });
});

describe('名字里带方括号的页面', () => {
  const title = '[AINews] Quasi-Riemann-Hypothesis OpenAI publishes 722 math papers solving 90 of';

  it('带路径与别名的链接解析到那一页：反链连得上，摘要显示别名', async () => {
    const index = await buildWikiIndex(memoryPorts({
      [`concepts/${title}.md`]: page('', '## AINews 总结'),
      '输出/AI日报索引.md': page('relations:\n  parent: []', `今天读了 [[concepts/${title}.md|${title}]]。`),
    }));
    expect(index.backlinks.get(`concepts/${title}.md`)).toEqual(['输出/AI日报索引.md']);
    expect(index.byRel.get('输出/AI日报索引.md')!.summary).toMatch(/^今天读了 \[AINews\] Quasi/);
  });
});
