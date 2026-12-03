/**
 * retireKnowledgePages — 概念页 / 实体页取消后的存量改写：页头删掉退役的 type，book_ids 改成正文开头的书引用，
 * 其余逐字节保留；幂等；单页失败不拦其余；CLAUDE.md 去掉概念 / 实体的规则。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';

const disk = vi.hoisted(() => ({ files: new Map<string, string>(), failWrite: new Set<string>() }));
vi.mock('@/services/wiki/wikiService', () => ({
  readFile: vi.fn(async (_root: string, rel: string) => {
    const text = disk.files.get(rel);
    if (text === undefined) throw new Error(`missing ${rel}`);
    return text;
  }),
  writeFile: vi.fn(async (_root: string, rel: string, text: string) => {
    if (disk.failWrite.has(rel)) throw new Error('disk full');
    disk.files.set(rel, text);
  }),
}));
const noteAppRewrite = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('@/services/wiki/pageAttribution', async importOriginal => ({ ...await importOriginal<typeof import('@/services/wiki/pageAttribution')>(), noteAppRewrite }));

import { pendingRetiredRels, retiredPageContent, retireKnowledgePages, retireKnowledgeRules } from '../retireKnowledgePages';

const indexOf = (files: Record<string, string>) => buildWikiIndex({
  listTree: async () => Object.keys(files).map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })),
  readFile: async rel => files[rel],
});

beforeEach(() => {
  disk.files.clear();
  disk.failWrite.clear();
  noteAppRewrite.mockClear();
});

describe('retiredPageContent', () => {
  it('删掉 type: concept / entity，页头其余字段与正文原样', () => {
    expect(retiredPageContent('---\ntype: concept\ncreated_at: 2026-12-01\n---\n\n正文 [[甲]]\n', []))
      .toBe('---\ncreated_at: 2026-12-01\n---\n\n正文 [[甲]]\n');
    expect(retiredPageContent('---\ntype: "entity"\n---\n\n正文\n', [])).not.toContain('type:');
  });

  it('book_ids 改成正文开头一行书引用，正文已经引到的书不重复', () => {
    const next = retiredPageContent('---\ntype: concept\nbook_ids: [b1, b2]\n---\n\n见 [[book:b2]]。\n', ['b1', 'b2']);
    expect(next).not.toContain('book_ids');
    expect(next).not.toContain('type:');
    expect(next).toContain('[[book:b1]]\n\n见 [[book:b2]]。');
    expect(next.match(/\[\[book:b2\]\]/g)).toHaveLength(1);
  });

  it('幂等：改过的再过一遍不变；不是退役类型的页不动', () => {
    const once = retiredPageContent('---\ntype: entity\nbook_ids: [b1]\n---\n\n正文\n', ['b1']);
    expect(retiredPageContent(once, [])).toBe(once);
    const excerpt = '---\ntype: excerpt\nbook_id: b1\n---\n\n一段\n';
    expect(retiredPageContent(excerpt, [])).toBe(excerpt);
  });
});

describe('retireKnowledgePages', () => {
  it('只改页头写着退役 type 的页（老目录里没写 type 的不算），失败的记下、其余照改，并同步审查指纹', async () => {
    const files = {
      '学习/主题.md': '---\nstatus: 研究中\n---\n\n',
      '学习/记忆.md': '---\ntype: concept\n---\n\n记忆正文\n',
      '学习/OpenAI.md': '---\ntype: entity\n---\n\n公司\n',
      '学习/笔记.md': '---\ncreated_at: 2026-12-01\n---\n\n笔记\n',
      'concepts/老概念.md': '---\n---\n\n老目录里的\n',
    };
    for (const [rel, text] of Object.entries(files)) disk.files.set(rel, text);
    const index = await indexOf(files);
    expect(pendingRetiredRels(index)).toEqual(['学习/OpenAI.md', '学习/记忆.md']);

    disk.failWrite.add('学习/OpenAI.md');
    const released: Array<[string, boolean]> = [];
    const result = await retireKnowledgePages('/wiki', { index }, { releaseWrites: (rel, rewritten) => released.push([rel, rewritten]) });
    expect(result.changed).toEqual(['学习/记忆.md']);
    expect(result.failures.map(f => f.rel)).toEqual(['学习/OpenAI.md']);
    expect(disk.files.get('学习/记忆.md')).toBe('---\n---\n\n记忆正文\n');
    expect(disk.files.get('学习/笔记.md')).toBe(files['学习/笔记.md']);
    expect(noteAppRewrite).toHaveBeenCalledOnce();
    expect(released).toEqual([['学习/OpenAI.md', false], ['学习/记忆.md', true]]);

    // skip 掉失败过的页，本次会话不再重试
    const again = await retireKnowledgePages('/wiki', { index, skip: new Set(['学习/OpenAI.md']) });
    expect(again).toEqual({ changed: [], failures: [] });
  });
});

describe('retireKnowledgeRules', () => {
  it('没有 CLAUDE.md 不动', async () => {
    expect(await retireKnowledgeRules('/wiki')).toBe(false);
  });
});
