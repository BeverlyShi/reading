/**
 * browse_topics 按路径（助手工具改版批 2）：list(path) 看一个位置里有什么、search 的 path 与 type、read 的 path 与文件卡片。
 *
 * 覆盖：list(path) 每行字段、文件夹在前、主题.md 不列、摘录默认不列、替身（资料名与格式、alias_of、book_id）、
 * 库里没有的文件按「文件」列、照片集当资料不展开、type 按类型 / 格式筛、递归平铺按层级排、翻页、「待整理」、
 * 路径指到文件时说清用 read、模糊匹配主题名、app 没开时 .md 一律报「页面」；
 * search 的 path 前缀与格式筛、图片按文件名命中、命中都带 path；
 * read(path) 的卡片（大小、导入日期、来源、also_in）、替身读到资料、图片与「文件」只给卡片、文件夹被拒、重名候选带路径。
 */

import { describe, it, expect } from 'vitest';

import { browseTopics } from '../browseTopics.js';
import { McpToolError } from '../types.js';
import { NOON, entriesOf, pathAppDeps, pathHeadlessDeps } from './pathFixture.js';

type Row = Record<string, string | undefined>;
type Listing = { path: string; count: number; items: Row[]; next_offset?: number; offset?: number; note: string; data_note?: string; type?: string };

const DAY = (() => {
  const date = new Date(NOON);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
})();

const list = async (args: Record<string, unknown>, deps = pathAppDeps()) =>
  browseTopics({ action: 'list', ...args }, deps) as Promise<Listing>;
const row = (listing: Listing, name: string) => listing.items.find(item => item.name === name);

describe('browse_topics · list(path)', () => {
  it('列出主题根目录里的文件夹与文件：文件夹在前，主题.md 与摘录不列', async () => {
    const result = await list({ path: '大模型评测' });
    expect(result.path).toBe('大模型评测');
    const types = result.items.map(item => item.type);
    expect(types.slice(0, 2)).toEqual(['文件夹', '文件夹']);
    expect(types.slice(2)).not.toContain('文件夹');
    expect(result.items.map(item => item.path)).not.toContain('大模型评测/主题.md');
    expect(result.items.some(item => item.type === '摘录')).toBe(false);
    expect(row(result, '论文')).toEqual({ name: '论文', path: '大模型评测/论文', type: '文件夹', size: '3 项', updated: DAY });
  });

  it('资料行带格式、大小、日期与短 ID；页面行没有格式', async () => {
    const result = await list({ path: '大模型评测' });
    expect(row(result, '评测方法综述')).toEqual({
      name: '评测方法综述', path: '大模型评测/评测方法综述.md', type: '资料', format: '网页', size: '900 B', updated: DAY, book_id: 'b_bk0002',
    });
    expect(row(result, '评测方法对比')).toEqual({ name: '评测方法对比', path: '大模型评测/评测方法对比.md', type: '页面', size: '400 B', updated: DAY });
  });

  it('替身用资料的名字与格式，带 alias_of（资料存放在哪个主题）与短 ID', async () => {
    const result = await list({ path: '大模型评测' });
    expect(row(result, '旅行照片')).toMatchObject({
      path: '大模型评测/旅行照片 引用.md', type: '资料', format: '图片', alias_of: 'Transformer', book_id: 'b_bk0004',
    });
  });

  it('库里没有的文件按格式「文件」列、不带短 ID；照片集当一份资料，里面的照片不单列', async () => {
    const result = await list({ path: '大模型评测', recursive: true });
    expect(row(result, '报告.docx')).toEqual({ name: '报告.docx', path: '大模型评测/报告.docx', type: '资料', format: '文件', size: '2.1 MB', updated: DAY });
    expect(row(result, '相册')).toMatchObject({ type: '资料', format: '图片', size: '1 项', book_id: 'b_bk0006' });
    expect(result.items.map(item => item.path)).not.toContain('大模型评测/相册/1.jpg');
  });

  it('type 按类型或格式筛；筛选时不列文件夹，没递归就提醒子文件夹没算', async () => {
    const pdf = await list({ path: '大模型评测', type: 'PDF' });
    expect(pdf.items).toEqual([]);
    expect(pdf.note).toMatch(/recursive=true/);

    const images = await list({ path: '大模型评测', type: '图片', recursive: true });
    expect(images.type).toBe('图片');
    expect(images.items.map(item => item.name).sort()).toEqual(['旅行照片', '架构图', '相册'].sort());

    const excerpts = await list({ path: '大模型评测/论文', type: '摘录' });
    expect(excerpts.items).toEqual([expect.objectContaining({ name: 'Attention 摘录', type: '摘录' })]);

    const pages = await list({ path: '大模型评测', type: '页面', recursive: true });
    expect(pages.items.map(item => item.name).sort()).toEqual(['评测方法对比', '读后感'].sort());

    // 英文说法也认
    expect((await list({ path: '大模型评测', type: 'image', recursive: true })).count).toBe(3);
    await expect(list({ path: '大模型评测', type: '笔记' })).rejects.toThrow(/资料 \/ 页面 \/ 摘录 \/ 网页 \/ PDF/);
  });

  it('recursive 平铺子文件夹的内容，按层级排（子文件夹的内容紧跟在它后面）', async () => {
    const result = await list({ path: '大模型评测', recursive: true });
    const paths = result.items.map(item => item.path as string);
    const at = (p: string) => paths.indexOf(p);
    expect(at('大模型评测/论文/Attention.pdf')).toBeGreaterThan(at('大模型评测/论文'));
    expect(at('大模型评测/图/架构图.png')).toBe(at('大模型评测/图') + 1);
    // 根目录的文件排在两个子文件夹（连同内容）之后
    expect(at('大模型评测/评测方法综述.md')).toBeGreaterThan(Math.max(at('大模型评测/论文/读后感.md'), at('大模型评测/图/架构图.png')));
  });

  it('一页 100 行，next_offset 填回 offset 接着看', async () => {
    const many: Array<[string, number]> = [['大批/主题.md', 10]];
    for (let i = 0; i < 105; i += 1) many.push([`大批/文件${i}.bin`, 10]);
    const deps = pathAppDeps({ listWikiEntries: entriesOf(many), listWikiPages: async () => [] });
    const first = await list({ path: '大批' }, deps);
    expect(first.count).toBe(105);
    expect(first.items).toHaveLength(100);
    expect(first.next_offset).toBe(100);
    const second = await list({ path: '大批', offset: 100 }, deps);
    expect(second.items).toHaveLength(5);
    expect(second.next_offset).toBeUndefined();
  });

  it('「待整理」作为路径可用（英文说法也认）', async () => {
    for (const path of ['待整理', 'To sort']) {
      const result = await list({ path });
      expect(result.path).toBe('待整理');
      expect(result.items.map(item => item.name)).toEqual(['待整理的那篇']);
    }
  });

  it('主题名模糊匹配；路径指到文件时说清用 read；不存在的给候选', async () => {
    expect((await list({ path: '大模型' })).path).toBe('大模型评测');
    await expect(list({ path: '大模型评测/论文/Attention.pdf' })).rejects.toThrow(/是一个文件[\s\S]*"action":"read"/);
    await expect(list({ path: '完全不相干的主题名' })).rejects.toThrow(McpToolError);
  });

  it('不传 path 时行为不变：列全部主题；传了 path 时 kind / topic / status 忽略', async () => {
    const all = await browseTopics({ action: 'list' }, pathAppDeps()) as { kind: string };
    expect(all.kind).toBe('主题');
    const scoped = await browseTopics({ action: 'list', path: '待整理', status: '研究中' }, pathAppDeps()) as { ignored: string };
    expect(scoped.ignored).toContain('status');
  });

  it('app 没开：照样按路径列，.md 一律报「页面」（摘录也是），替身靠 listAliases 认', async () => {
    const result = await list({ path: '大模型评测/论文' }, pathHeadlessDeps());
    expect(row(result, 'Attention 摘录')?.type).toBe('页面');
    expect(result.data_note).toMatch(/一律报「页面」/);
    const top = await list({ path: '大模型评测' }, pathHeadlessDeps());
    expect(row(top, '旅行照片')).toMatchObject({ type: '资料', alias_of: 'Transformer' });
    expect(row(top, '评测方法综述')).toMatchObject({ type: '资料', format: '网页' });
  });
});

describe('browse_topics · search 的 path 与 type', () => {
  it('path 只在这个主题或文件夹里搜，type 按格式筛，命中带 path', async () => {
    const result = await browseTopics({ action: 'search', query: '注意力', path: '大模型评测', type: 'PDF' }, pathAppDeps()) as {
      count: number; path: string; type: string; groups: Array<{ kind: string; hits: Row[] }>;
    };
    expect(result).toMatchObject({ path: '大模型评测', type: 'PDF', count: 1 });
    expect(result.groups[0].hits[0]).toMatchObject({ title: 'Attention Is All You Need', path: '大模型评测/论文/Attention.pdf', id: 'b_bk0001' });
  });

  it('不限格式时资料与页面都搜，每个命中都带 path；Transformer 里那份不在范围内', async () => {
    const result = await browseTopics({ action: 'search', query: '注意力', path: '大模型评测' }, pathAppDeps()) as {
      groups: Array<{ kind: string; hits: Row[] }>;
    };
    const hits = result.groups.flatMap(group => group.hits);
    expect(hits.map(hit => hit.path).sort()).toEqual(
      ['大模型评测/论文/Attention.pdf', '大模型评测/评测方法综述.md', '大模型评测/评测方法对比.md'].sort(),
    );
  });

  it('图片和「文件」没有正文，按标题与文件名命中', async () => {
    const result = await browseTopics({ action: 'search', query: '架构', type: '图片' }, pathAppDeps()) as {
      groups: Array<{ hits: Row[] }>;
    };
    expect(result.groups[0].hits[0]).toMatchObject({ title: '架构图', path: '大模型评测/图/架构图.png', format: '图片' });
    const byFile = await browseTopics({ action: 'search', query: '旅行.jpg' }, pathAppDeps()) as { count: number };
    expect(byFile.count).toBe(1);
  });

  it('全库搜时主题命中也带 path（主题文件夹）', async () => {
    const result = await browseTopics({ action: 'search', query: 'Transformer' }, pathAppDeps()) as {
      groups: Array<{ kind: string; hits: Row[] }>;
    };
    const topic = result.groups.find(group => group.kind === '主题')?.hits[0];
    expect(topic).toMatchObject({ title: 'Transformer', path: 'Transformer' });
  });
});

describe('browse_topics · read(path) 与文件卡片', () => {
  type Card = Record<string, unknown>;

  it('读资料：开头是文件卡片（名字、路径、类型、格式、大小、导入日期），再是正文', async () => {
    const result = await browseTopics({ action: 'read', path: '大模型评测/论文/Attention.pdf' }, pathAppDeps()) as { card: Card; text: string };
    expect(Object.keys(result)[0]).toBe('card');
    expect(result.card).toEqual({
      name: 'Attention Is All You Need', path: '大模型评测/论文/Attention.pdf', type: '资料', format: 'PDF', size: '1.5 KB', imported: DAY,
    });
    expect(result.text).toContain('注意力机制');
  });

  it('网页卡片带 source；按 title 读也有卡片', async () => {
    const result = await browseTopics({ action: 'read', title: '评测方法综述' }, pathAppDeps()) as { card: Card };
    expect(result.card).toMatchObject({ path: '大模型评测/评测方法综述.md', source: 'https://x.test/eval', size: '900 B' });
  });

  it('读替身 = 读它指向的资料；卡片的 also_in 列出放了替身的其他主题', async () => {
    const result = await browseTopics({ action: 'read', path: '大模型评测/旅行照片 引用.md' }, pathAppDeps()) as { card: Card; note: string };
    expect(result.card).toMatchObject({ name: '旅行照片', path: 'Transformer/旅行.jpg', format: '图片', size: '2.9 MB', also_in: ['大模型评测'] });
    // 桩里没有 readImagePreview（同 app 没开）：只给卡片；看图见 browseTopicsMedia.test.ts
    expect(result.note).toMatch(/要 Reading app 开着/);
  });

  it('库里没有的文件只给卡片，说明 app 读不了', async () => {
    const result = await browseTopics({ action: 'read', path: '大模型评测/报告.docx' }, pathAppDeps()) as { card: Card; note: string };
    expect(result.card).toMatchObject({ name: '报告.docx', type: '资料', format: '文件', size: '2.1 MB' });
    expect(result.note).toMatch(/app 读不了/);
  });

  it('读页面不变，只按 path 找；可省 .md', async () => {
    const result = await browseTopics({ action: 'read', path: '大模型评测/评测方法对比' }, pathAppDeps()) as { kind: string; path: string; text: string };
    expect(result).toMatchObject({ kind: '页面', path: '大模型评测/评测方法对比.md' });
    expect(result.text).toContain('对比几种评测方法');
  });

  it('文件夹被拒并给 list 的调用；同名资料给候选（每行带路径）', async () => {
    await expect(browseTopics({ action: 'read', path: '大模型评测/论文' }, pathAppDeps()))
      .rejects.toThrow(/是一个文件夹[\s\S]*"action":"list","path":"大模型评测\/论文"/);
    await expect(browseTopics({ action: 'read', path: 'Attention Is All You Need' }, pathAppDeps()))
      .rejects.toThrow(/路径 Transformer\/Attention\.pdf[\s\S]*原样填回 path/);
  });

  it('path 与 title 都传时按 path 读，title 记为忽略', async () => {
    const result = await browseTopics(
      { action: 'read', path: '大模型评测/论文/Attention.pdf', title: '评测方法综述' },
      pathAppDeps(),
    ) as { card: Card; ignored: string };
    expect(result.card.name).toBe('Attention Is All You Need');
    expect(result.ignored).toContain('title');
  });

  it('app 没开：按路径读资料照常，读页面说要 app 在跑', async () => {
    const book = await browseTopics({ action: 'read', path: '大模型评测/论文/Attention.pdf' }, pathHeadlessDeps()) as { card: Card };
    expect(book.card.size).toBe('1.5 KB');
    await expect(browseTopics({ action: 'read', path: '大模型评测/评测方法对比.md' }, pathHeadlessDeps()))
      .rejects.toThrow(/未在运行/);
  });
});
