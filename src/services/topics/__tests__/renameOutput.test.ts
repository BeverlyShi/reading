import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import { planOutputRename, renameOutput } from '../renameOutput';

const fs = vi.hoisted(() => ({ files: new Map<string, string>(), markUserEdit: vi.fn(async () => {}) }));

vi.mock('@/services/wiki/wikiService', () => ({
  listTree: async () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
  readFile: vi.fn(async (_root: string, rel: string) => {
    const text = fs.files.get(rel);
    if (text === undefined) throw new Error(`not found: ${rel}`);
    return text;
  }),
  writeFile: vi.fn(async (_root: string, rel: string, content: string) => { fs.files.set(rel, content); }),
  createFile: vi.fn(async (_root: string, rel: string, content: string) => {
    if (fs.files.has(rel)) throw new Error('文件已存在');
    fs.files.set(rel, content);
  }),
  deleteFile: vi.fn(async (_root: string, rel: string) => { fs.files.delete(rel); }),
  commitWiki: vi.fn(async () => {}),
}));
vi.mock('@/stores/wikiIndexStore', () => ({ settleRenamedPages: vi.fn(async () => {}) }));
// 收尾改键（relocate.rekeyRelState）要用到其余导出：非桌面环境下它们读空写空
vi.mock('@/services/wiki/pageAttribution', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/wiki/pageAttribution')>()),
  markUserEdit: fs.markUserEdit,
}));

const service = await import('@/services/wiki/wikiService');

const index = () => buildWikiIndex({
  listTree: async () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
  readFile: async rel => fs.files.get(rel)!,
});

const tree = (rels: string[]) => rels.map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false }));

const nativeTopic = (links: Array<{ raw: string; target: string; alias?: string | null; blockId?: string | null }>) => serializeNativeTopic({
  format: 'reading-topic', version: 1, head: '---\nstatus: 未解答\n---\n\n',
  doc: { type: 'doc', content: [{ type: 'paragraph', content: links.map(attrs => ({ type: 'wikiLink', attrs: { alias: null, blockId: null, ...attrs } })) }] },
});

beforeEach(() => {
  fs.files.clear();
  vi.clearAllMocks();
});

describe('renameOutput', () => {
  it('建新删旧，改写 [[旧名]]、别名、锚点、带目录写法、页头 relations 与原生主题 wikiLink，记人工编辑', async () => {
    fs.files.set('输出/旧稿.md', '[[主题]]\n\n正文');
    fs.files.set('questions/主题.md', nativeTopic([
      { raw: '[[旧稿]]', target: '旧稿' },
      { raw: '[[旧稿|看这]]', target: '旧稿', alias: '看这' },
      { raw: '[[旧稿#^blk001]]', target: '旧稿', blockId: 'blk001' },
    ]));
    fs.files.set('concepts/概念.md', '---\nrelations:\n  related: [旧稿]\n---\n\n见 [[旧稿]]、[[旧稿|别名]]、[[旧稿#^abc123]]、[[输出/旧稿.md]]，`[[旧稿]]` 不动');
    const content = fs.files.get('输出/旧稿.md');

    const next = await renameOutput('/wiki', await index(), '输出/旧稿.md', '新稿');

    expect(next).toBe('输出/新稿.md');
    expect(fs.files.has('输出/旧稿.md')).toBe(false);
    expect(fs.files.get('输出/新稿.md')).toBe(content);
    expect(fs.files.get('concepts/概念.md')).toBe('---\nrelations:\n  related: [新稿]\n---\n\n见 [[新稿]]、[[新稿|别名]]、[[新稿#^abc123]]、[[输出/新稿.md]]，`[[旧稿]]` 不动');
    const native = parseNativeTopic(fs.files.get('questions/主题.md')!)!;
    expect(native.doc.content![0].content!.map(node => node.attrs)).toEqual([
      { raw: '[[新稿]]', target: '新稿', alias: null, blockId: null },
      { raw: '[[新稿|看这]]', target: '新稿', alias: '看这', blockId: null },
      { raw: '[[新稿#^blk001]]', target: '新稿', alias: null, blockId: 'blk001' },
    ]);
    const marked = fs.markUserEdit.mock.calls.map(call => (call as unknown as [string, string])[1]).sort();
    expect(marked).toEqual(['concepts/概念.md', 'questions/主题.md', '输出/新稿.md'].sort());
    // 旧文件最后才删：改写都做完了才动它
    const deleteOrder = vi.mocked(service.deleteFile).mock.invocationCallOrder[0];
    for (const order of vi.mocked(service.writeFile).mock.invocationCallOrder) expect(order).toBeLessThan(deleteOrder);
    expect(vi.mocked(service.createFile).mock.invocationCallOrder[0]).toBeLessThan(deleteOrder);
  });

  it('引用块出处 src 指着旧文档的一并改到新 rel：markdown 围栏行与原生 excerpt 节点，代码块与引原书的不动', async () => {
    fs.files.set('输出/旧稿.md', '一段 ^abc123\n');
    fs.files.set('concepts/概念.md', [
      ':::excerpt{src=输出/旧稿.md block=abc123}',
      '一段',
      ':::',
      '',
      ':::excerpt{src=book:b1 block=k3f9a2}',
      '原文',
      ':::',
      '',
      '```',
      ':::excerpt{src=输出/旧稿.md block=abc123}',
      '```',
    ].join('\n'));
    fs.files.set('questions/主题.md', serializeNativeTopic({
      format: 'reading-topic', version: 1, head: '---\nstatus: 未解答\n---\n\n',
      doc: { type: 'doc', content: [{
        type: 'wikiContainer',
        attrs: { name: 'excerpt', attrsRaw: '{src=输出/旧稿.md block=abc123}' },
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '一段' }] }],
      }] },
    }));

    await renameOutput('/wiki', await index(), '输出/旧稿.md', '新 稿');

    expect(fs.files.get('concepts/概念.md')).toBe([
      ':::excerpt{src="输出/新 稿.md" block=abc123}',
      '一段',
      ':::',
      '',
      ':::excerpt{src=book:b1 block=k3f9a2}',
      '原文',
      ':::',
      '',
      '```',
      ':::excerpt{src=输出/旧稿.md block=abc123}',
      '```',
    ].join('\n'));
    const native = parseNativeTopic(fs.files.get('questions/主题.md')!)!;
    expect(native.doc.content![0].attrs!.attrsRaw).toBe('{src="输出/新 稿.md" block=abc123}');
  });

  it('某一页改写失败跳过，不回滚改名', async () => {
    fs.files.set('输出/旧稿.md', '正文');
    fs.files.set('concepts/甲.md', '[[旧稿]]');
    fs.files.set('concepts/乙.md', '[[旧稿]]');
    const idx = await index();
    const write = vi.mocked(service.writeFile).getMockImplementation()!;
    vi.mocked(service.writeFile).mockImplementation(async (root, rel, content) => {
      if (rel === 'concepts/甲.md') throw new Error('写不进去');
      return write(root, rel, content);
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await renameOutput('/wiki', idx, '输出/旧稿.md', '新稿')).toBe('输出/新稿.md');
    warn.mockRestore();
    expect(fs.files.get('concepts/甲.md')).toBe('[[旧稿]]');
    expect(fs.files.get('concepts/乙.md')).toBe('[[新稿]]');
    expect(fs.files.has('输出/旧稿.md')).toBe(false);
    vi.mocked(service.writeFile).mockImplementation(write);
  });

  it('只差大小写、目标已在索引里：抛错且不读不写不删，原文件还在', async () => {
    fs.files.set('输出/Draft.md', '正文');
    fs.files.set('输出/别的.md', '正文');
    const idx = await index();
    await expect(renameOutput('/wiki', idx, '输出/Draft.md', 'draft')).rejects.toThrow('暂不支持只改大小写');
    await expect(renameOutput('/wiki', idx, '输出/Draft.md', '别的')).rejects.toThrow('已有同名页面「别的」');
    for (const fn of [service.readFile, service.createFile, service.writeFile, service.deleteFile]) expect(fn).not.toHaveBeenCalled();
    expect(fs.files.get('输出/Draft.md')).toBe('正文');
  });

  it('大小写不敏感的盘上新文件已存在：建新失败就停，不会删旧文件', async () => {
    fs.files.set('输出/稿.md', '正文');
    const idx = await index();
    vi.mocked(service.createFile).mockRejectedValueOnce(new Error('输出/另一稿.md 已存在'));
    await expect(renameOutput('/wiki', idx, '输出/稿.md', '另一稿')).rejects.toThrow('已存在');
    expect(service.deleteFile).not.toHaveBeenCalled();
    expect(fs.files.get('输出/稿.md')).toBe('正文');
  });
});

describe('planOutputRename', () => {
  async function plan(input: string, rel = '输出/稿一.md', extraTree: string[] = []) {
    const idx = await index();
    return planOutputRename({ index: idx, tree: tree([...fs.files.keys(), ...extraTree]), rel, input });
  }

  beforeEach(() => {
    fs.files.set('输出/稿一.md', '[[主题]]');
    fs.files.set('questions/主题.md', nativeTopic([]));
    fs.files.set('concepts/Harness.md', '正文');
  });

  it('清洗后没变：什么都不做', async () => {
    expect(await plan('稿一')).toEqual({ kind: 'same' });
    expect(await plan('  稿一 \n')).toEqual({ kind: 'same' });
  });

  it('非法字符、换行、制表符换成空格并合并，去开头的点，最长 80 字', async () => {
    expect(await plan('a/b:c*d?"e<f>g|h\\i')).toEqual({ kind: 'rename', title: 'a b c d e f g h i', rel: '输出/a b c d e f g h i.md' });
    expect(await plan('第一行\n第二行\t\t尾')).toEqual({ kind: 'rename', title: '第一行 第二行 尾', rel: '输出/第一行 第二行 尾.md' });
    expect(await plan('..隐藏')).toMatchObject({ kind: 'rename', title: '隐藏' });
    const long = await plan('长'.repeat(100));
    expect(long).toMatchObject({ kind: 'rename', title: '长'.repeat(80) });
  });

  it('清空：取「未命名页面」，被占用加序号，占用集合排除自己；取回来的就是自己的名字则不动', async () => {
    expect(await plan('')).toEqual({ kind: 'rename', title: '未命名页面', rel: '输出/未命名页面.md' });
    fs.files.set('输出/未命名页面.md', '');
    expect(await plan('  / ')).toEqual({ kind: 'rename', title: '未命名页面 2', rel: '输出/未命名页面 2.md' });
    expect(await plan('', '输出/未命名页面.md')).toEqual({ kind: 'same' });
    fs.files.set('输出/未命名页面 2.md', '');
    expect(await plan('', '输出/未命名页面 2.md')).toEqual({ kind: 'same' });
    // 叫「总结」那一阵自动起的名字也算自动起的
    expect(await plan('', '输出/未命名总结 3.md')).toEqual({ kind: 'same' });
    // 索引之外文件树里的也算占用
    expect(await plan('', '输出/稿一.md', ['输出/未命名页面 3.md'])).toMatchObject({ title: '未命名页面 4' });
  });

  it('清空：本来就是改名前自动起的「未命名文档」（可带序号）就不动', async () => {
    fs.files.set('输出/未命名文档.md', '');
    expect(await plan('', '输出/未命名文档.md')).toEqual({ kind: 'same' });
    fs.files.set('输出/未命名文档 3.md', '');
    expect(await plan('  ', '输出/未命名文档 3.md')).toEqual({ kind: 'same' });
  });

  it('只改大小写：不支持', async () => {
    fs.files.set('输出/Draft.md', '');
    expect(await plan('draft', '输出/Draft.md')).toEqual({ kind: 'case' });
    expect(await plan(' DRAFT ', '输出/Draft.md')).toEqual({ kind: 'case' });
  });

  it('与其他类型页面同名（不分大小写）、输出/ 下文件树里的同名文件：被占用；保留名：非法', async () => {
    expect(await plan('harness')).toEqual({ kind: 'taken', title: 'Harness' });
    expect(await plan('主题')).toEqual({ kind: 'taken', title: '主题' });
    expect(await plan('外部稿', '输出/稿一.md', ['输出/外部稿.md'])).toEqual({ kind: 'taken', title: '外部稿' });
    expect(await plan('Claude')).toMatchObject({ kind: 'invalid' });
  });
});
