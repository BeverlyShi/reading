import { describe, it, expect } from 'vitest';
import { buildWikiIndex, type WikiIndex, type WikiIndexPorts } from '../wikiIndex';
import type { WikiEntry } from '../wikiService';
import {
  buildNameIndex,
  classifyHref,
  classifyImageSrc,
  conflictPages,
  formatMonthDay,
  formatMonthDayFromMs,
  groupQuestionsByStatus,
  mergedFromEntries,
  preprocessWikiLinks,
  relatedConceptPages,
  resolveName,
} from '../pageView';

/** 内存 ports：喂一张 rel → 文件内容的表，不碰 Tauri（与 wikiIndex.test 同款） */
function memoryPorts(files: Record<string, string>): WikiIndexPorts {
  const tree: WikiEntry[] = Object.keys(files).map(rel => ({
    relPath: rel, name: rel.split('/').pop()!, isDir: false,
  }));
  return {
    listTree: async () => tree,
    readFile: async (rel: string) => files[rel] ?? '',
  };
}

const page = (front: string, body = '') => `---\n${front}\n---\n\n${body}\n`;

const FILES: Record<string, string> = {
  'questions/利率如何影响估值.md': page(
    [
      'status: 部分回答',
      'created_at: 2026-08-03',
      'merged_from:',
      '  - 利率与估值',
      '  - 已经不存在的问题',
      'relations:',
      '  related:',
      '    - 折现率',
      '  conflicts_with:',
      '    - 估值只看盈利.md',
    ].join('\n'),
    '正文里提到 [[久期]] 和 [看不见的页](../concepts/不存在.md)。',
  ),
  'questions/估值只看盈利.md': page('status: 未解答\ncreated_at: 2026-07-01'),
  'questions/什么是久期.md': page('status: 已回答'),
  'questions/反过来指过来的.md': page(
    'status: 未解答\nrelations:\n  conflicts_with:\n    - 利率如何影响估值',
  ),
  'concepts/折现率.md': page('created_at: 2026-06-06'),
  'concepts/久期.md': page(''),
  'concepts/无关概念.md': page('', '这里链到 [[利率如何影响估值]]。'),
  'sources/某本书.md': page('book_id: bk-1'),
  'entities/利率与估值.md': page(''),
};

async function fixture(): Promise<WikiIndex> {
  return await buildWikiIndex(memoryPorts(FILES));
}

describe('groupQuestionsByStatus', () => {
  it('固定三列顺序，按状态归类并各自计数', async () => {
    const index = await fixture();
    const columns = groupQuestionsByStatus(index.byType.question);
    expect(columns.map(c => c.status)).toEqual(['未解答', '部分回答', '已回答']);
    expect(columns.map(c => c.pages.length)).toEqual([2, 1, 1]);
    expect(columns[1].pages[0].title).toBe('利率如何影响估值');
  });

  it('没有问题页时三列都在，只是空的', () => {
    const columns = groupQuestionsByStatus([]);
    expect(columns).toHaveLength(3);
    expect(columns.every(c => c.pages.length === 0)).toBe(true);
  });
});

describe('resolveName', () => {
  it('按名字找页，同类型优先', async () => {
    const names = buildNameIndex(await fixture());
    expect(resolveName(names, '折现率')?.rel).toBe('concepts/折现率.md');
    expect(resolveName(names, '折现率.md')?.rel).toBe('concepts/折现率.md');
    expect(resolveName(names, '压根没有')).toBeNull();
  });

  it('完整 rel 在渲染 resolver 中优先命中准确页面，普通标题仍 fallback', async () => {
    const index = await buildWikiIndex(memoryPorts({
      'questions/a/主题.md': page('', ''),
      'questions/b/主题.md': page('', ''),
    }));
    const names = buildNameIndex(index);
    expect(resolveName(names, 'questions/b/主题.md')?.rel).toBe('questions/b/主题.md');
    expect(resolveName(names, '主题', 'question')?.rel).toBe('questions/a/主题.md');
    expect(preprocessWikiLinks('[[questions/b/主题.md]]', names)).toContain(
      `[questions/b/主题.md](wiki:${encodeURIComponent('questions/b/主题.md')})`,
    );
  });

});

describe('conflictPages', () => {
  it('本页 conflicts_with 指出去的算冲突', async () => {
    const index = await fixture();
    const names = buildNameIndex(index);
    const self = index.byRel.get('questions/利率如何影响估值.md')!;
    expect(conflictPages(self, index, names).map(p => p.rel)).toContain('questions/估值只看盈利.md');
  });

  it('别的页反过来声明与本页冲突也算（入链方向）', async () => {
    const index = await fixture();
    const names = buildNameIndex(index);
    const self = index.byRel.get('questions/利率如何影响估值.md')!;
    expect(conflictPages(self, index, names).map(p => p.rel)).toContain('questions/反过来指过来的.md');

    const target = index.byRel.get('questions/估值只看盈利.md')!;
    expect(conflictPages(target, index, names).map(p => p.rel)).toEqual(['questions/利率如何影响估值.md']);
  });

  it('没有冲突就是空数组', async () => {
    const index = await fixture();
    const names = buildNameIndex(index);
    expect(conflictPages(index.byRel.get('questions/什么是久期.md')!, index, names)).toEqual([]);
  });
});

describe('relatedConceptPages', () => {
  it('relations.related + 出链 + 入链里的概念页去重', async () => {
    const index = await fixture();
    const names = buildNameIndex(index);
    const self = index.byRel.get('questions/利率如何影响估值.md')!;
    // 展示顺序按中文排序（跟运行环境的 collation 走），这里只校集合内容
    const titles = relatedConceptPages(self, index, names).map(p => p.title);
    expect([...titles].sort()).toEqual(['久期', '折现率', '无关概念'].sort());
  });

  it('一个概念都不沾时为空', async () => {
    const index = await fixture();
    const names = buildNameIndex(index);
    expect(relatedConceptPages(index.byRel.get('questions/估值只看盈利.md')!, index, names)).toEqual([]);
  });
});

describe('mergedFromEntries', () => {
  it('能解析到页面的带页面，解析不到只留名字', async () => {
    const index = await fixture();
    const names = buildNameIndex(index);
    const entries = mergedFromEntries(index.byRel.get('questions/利率如何影响估值.md')!, names);
    expect(entries.map(e => e.name)).toEqual(['利率与估值', '已经不存在的问题']);
    expect(entries[0].page?.rel).toBe('entities/利率与估值.md');
    expect(entries[1].page).toBeNull();
  });
});

describe('formatMonthDay', () => {
  it('日期转中文月日，解析不出返回 null', () => {
    expect(formatMonthDay('2026-08-03')).toBe('8月3日');
    expect(formatMonthDay('2026/12/25 10:00')).toBe('12月25日');
    expect(formatMonthDay('上周')).toBeNull();
    expect(formatMonthDay(null)).toBeNull();
  });

  it('毫秒时间戳同样转中文月日，空值返回 null', () => {
    expect(formatMonthDayFromMs(new Date(2026, 7, 28, 10, 0).getTime())).toBe('8月28日');
    expect(formatMonthDayFromMs(null)).toBeNull();
    expect(formatMonthDayFromMs(undefined)).toBeNull();
    expect(formatMonthDayFromMs(0)).toBeNull();
  });
});

describe('preprocessWikiLinks', () => {
  it('[[名]] 换成内部链接，悬空的换成悬空 scheme', async () => {
    const names = buildNameIndex(await fixture());
    const out = preprocessWikiLinks('见 [[折现率]] 与 [[压根没有]]。', names);
    expect(out).toContain(`[折现率](wiki:${encodeURIComponent('concepts/折现率.md')})`);
    expect(out).toContain(`[压根没有](wiki-dangling:${encodeURIComponent('压根没有')})`);
  });

  it('显示名走 | 后面那段', async () => {
    const names = buildNameIndex(await fixture());
    expect(preprocessWikiLinks('[[折现率|贴现率]]', names)).toContain('[贴现率](wiki:');
  });

  it('代码块与行内反引号里的字面量不动', async () => {
    const names = buildNameIndex(await fixture());
    const src = ['```md', '[[折现率]]', '```', '行内 `[[折现率]]` 不算'].join('\n');
    expect(preprocessWikiLinks(src, names)).toBe(src);
  });

  it('段落与列表块 id 不进显示，代码和引用块仍保留字面量', async () => {
    const names = buildNameIndex(await fixture());
    expect(preprocessWikiLinks('这是一段话。 ^k3f9a2', names)).toBe('这是一段话。');
    expect(preprocessWikiLinks('- 列表项 ^k3f9a2', names)).toBe('- 列表项');
    expect(preprocessWikiLinks('- 外层\n  - 内层 ^k3f9a2', names)).toBe('- 外层\n  - 内层');
    expect(preprocessWikiLinks('> 引用 ^k3f9a2', names)).toBe('> 引用 ^k3f9a2');
    expect(preprocessWikiLinks('```\n- 代码 ^k3f9a2\n```', names)).toBe('```\n- 代码 ^k3f9a2\n```');
  });

  it('出处角标换成全篇顺序的序号，块 id 挂在 href 上', async () => {
    const names = buildNameIndex(await fixture());
    const out = preprocessWikiLinks('甲[[折现率#^k3f9a2]]。乙[[折现率#^ab12cd]]。', names);
    expect(out).toBe(
      `甲[1](wiki:${encodeURIComponent('concepts/折现率.md')}#^k3f9a2)。`
      + `乙[2](wiki:${encodeURIComponent('concepts/折现率.md')}#^ab12cd)。`,
    );
  });
});

describe('classifyHref', () => {
  it('内部 scheme 还原成 rel', async () => {
    const names = buildNameIndex(await fixture());
    expect(classifyHref(`wiki:${encodeURIComponent('concepts/折现率.md')}`, names))
      .toEqual({ kind: 'page', rel: 'concepts/折现率.md' });
    expect(classifyHref('wiki-dangling:x', names)).toEqual({ kind: 'dangling' });
  });

  it('带块 id 的出处角标：rel 照旧解析，块 id 单独给出来', async () => {
    const names = buildNameIndex(await fixture());
    expect(classifyHref(`wiki:${encodeURIComponent('concepts/折现率.md')}#^k3f9a2`, names))
      .toEqual({ kind: 'page', rel: 'concepts/折现率.md', blockId: 'k3f9a2' });
    expect(classifyHref('wiki-dangling:x#^k3f9a2', names)).toEqual({ kind: 'dangling', blockId: 'k3f9a2' });
  });

  it('相对路径 .md 现场解析，解析不到算悬空', async () => {
    const names = buildNameIndex(await fixture());
    expect(classifyHref('../concepts/折现率.md', names)).toEqual({ kind: 'page', rel: 'concepts/折现率.md' });
    expect(classifyHref('../concepts/不存在.md', names)).toEqual({ kind: 'dangling' });
  });

  it('外链、锚点、绝对路径维持现状', async () => {
    const names = buildNameIndex(await fixture());
    expect(classifyHref('https://example.com', names)).toEqual({ kind: 'external' });
    expect(classifyHref('#锚点', names)).toEqual({ kind: 'external' });
    expect(classifyHref('/abs/path.md', names)).toEqual({ kind: 'external' });
  });
});

describe('classifyImageSrc', () => {
  it('相对路径按当前页所在目录解析，`/` 开头按根解析', () => {
    expect(classifyImageSrc('assets/a.png', 'questions/q.md')).toEqual({ kind: 'local', rel: 'questions/assets/a.png' });
    expect(classifyImageSrc('./a.png', 'questions/q.md')).toEqual({ kind: 'local', rel: 'questions/a.png' });
    expect(classifyImageSrc('../assets/a.png', 'questions/q.md')).toEqual({ kind: 'local', rel: 'assets/a.png' });
    expect(classifyImageSrc('/assets/a.png', 'questions/q.md')).toEqual({ kind: 'local', rel: 'assets/a.png' });
  });

  it('带协议的原样交给浏览器', () => {
    expect(classifyImageSrc('https://example.com/a.png', 'questions/q.md')).toEqual({ kind: 'external' });
    expect(classifyImageSrc('data:image/png;base64,AAA', 'questions/q.md')).toEqual({ kind: 'external' });
  });

  it('跑出 wiki 根之外或空 src 一律判非法', () => {
    expect(classifyImageSrc('../../a.png', 'questions/q.md')).toEqual({ kind: 'invalid' });
    expect(classifyImageSrc('', 'questions/q.md')).toEqual({ kind: 'invalid' });
    expect(classifyImageSrc(undefined, 'questions/q.md')).toEqual({ kind: 'invalid' });
  });
});
