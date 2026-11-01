/**
 * sourceFiles.test.ts — 一本书落进 wiki 文件夹：按格式落什么、同名加序号、原件缺失不抛、文件名清洗、重跑认领上一轮的快照。
 */
import { describe, expect, it } from 'vitest';
import {
  formatTimestamp, htmlToMarkdown, placeBookFile, rewriteTranscriptSnapshot, safeFileName, sourceSnapshotHead, transcriptMarkdown,
  type PlaceableBook, type SourceFilePorts,
} from '../sourceFiles';
import { parsePage } from '@/services/wiki/frontmatter';

const ROOT = '/wiki';

function memoryPorts(opts: { external?: Record<string, string>; raw?: Record<string, string>; transcript?: Record<string, Array<{ startMs: number; text: string }>> } = {}) {
  const files = new Map<string, string>();
  const dirs = new Set<string>();
  const locations = new Map<string, { rel: string | null; sha1: string | null }>();
  const filePaths = new Map<string, string>();
  const external = opts.external ?? {};
  const ports: SourceFilePorts = {
    copyIn: async (_root, src, destRel) => {
      if (!(src in external)) throw Object.assign(new Error(`读取源文件失败: ENOENT: no such file, stat '${src}'`), {});
      const dot = destRel.lastIndexOf('.');
      for (let n = 1; ; n++) {
        const rel = n === 1 ? destRel : `${destRel.slice(0, dot)} ${n}${destRel.slice(dot)}`;
        if (files.has(rel)) continue;
        files.set(rel, external[src]);
        return { rel, sha1: `sha-${external[src]}` };
      }
    },
    createFile: async (_root, rel, content) => {
      if (files.has(rel)) throw new Error(`${rel} 已存在`);
      files.set(rel, content);
    },
    readFile: async (_root, rel) => {
      const text = files.get(rel);
      if (text === undefined) throw new Error(`not found: ${rel}`);
      return text;
    },
    ensureDir: async (_root, dir) => { dirs.add(dir); },
    readRawText: async id => opts.raw?.[id] ?? '',
    readTranscript: async id => opts.transcript?.[id] ?? [],
    setLocation: async (id, rel, sha1) => { locations.set(id, { rel, sha1 }); },
    setFilePath: async (id, abs) => { filePaths.set(id, abs); },
    writeFile: async (_root, rel, content) => { files.set(rel, content); },
  };
  return { ports, files, dirs, locations, filePaths };
}

const book = (over: Partial<PlaceableBook>): PlaceableBook => ({
  id: 'b1', title: '书', format: 'pdf', filePath: '/src/a.pdf', createdAt: new Date(2026, 9, 1).getTime(), ...over,
});

describe('safeFileName', () => {
  it('非法字符换空格、首尾空白与点去掉、空了用兜底名', () => {
    expect(safeFileName('a/b\\c:d*e?f"g<h>i|j')).toBe('a b c d e f g h i j');
    expect(safeFileName('  ..隐藏. ')).toBe('隐藏');
    expect(safeFileName('///', '兜底')).toBe('兜底');
    expect(Array.from(safeFileName('长'.repeat(200))).length).toBe(80);
  });
});

describe('纯函数', () => {
  it('时间戳与转写正文', () => {
    expect(formatTimestamp(65_000)).toBe('01:05');
    expect(formatTimestamp(3_725_000)).toBe('1:02:05');
    expect(transcriptMarkdown([{ startMs: 0, text: '第一段' }, { startMs: 61_000, text: '  ' }, { startMs: 62_000, text: '第二\n段' }]))
      .toBe('[00:00] 第一段\n\n[01:02] 第二 段');
  });

  it('快照页头：type source、book_id、有网址才写 source_url、created_at', () => {
    const head = sourceSnapshotHead(book({ format: 'article', sourceUrl: 'https://a.com/x?y=1#z' }));
    const meta = parsePage(`${head}正文`).meta;
    expect(meta.type).toBe('source');
    expect(meta.bookId).toBe('b1');
    expect(head).toContain('source_url: "https://a.com/x?y=1#z"');
    expect(meta.createdAt).toBe('2026-10-01');
    expect(sourceSnapshotHead(book({ format: 'article' }))).not.toContain('source_url');
  });

  it('HTML 转 Markdown：标题、段落、加粗、链接、列表；脚本丢掉；纯文本按段落', () => {
    const md = htmlToMarkdown('<h2>小标题</h2><p>一段<strong>重点</strong>和<a href="https://a.com">链接</a></p><ul><li>甲</li><li>乙</li></ul><script>alert(1)</script>');
    expect(md).toContain('## 小标题');
    expect(md).toContain('**重点**');
    expect(md).toContain('[链接](https://a.com)');
    expect(md).toMatch(/- 甲\n- 乙/);
    expect(md).not.toContain('alert');
    expect(htmlToMarkdown('第一行\n接着\n\n第二段')).toBe('第一行 接着\n\n第二段');
    expect(htmlToMarkdown('')).toBe('');
  });
});

describe('placeBookFile', () => {
  it('pdf / epub：复制原件、写位置与指纹、file_path 指向副本；同名加「 2」', async () => {
    const mem = memoryPorts({ external: { '/src/a.pdf': 'A', '/src/b.pdf': 'B', '/src/c.epub': 'C' } });
    const r1 = await placeBookFile(ROOT, book({ title: '论文: 甲' }), '主题/论文', { ports: mem.ports });
    expect(r1).toEqual({ status: 'placed', rel: '主题/论文/论文 甲.pdf', sha1: 'sha-A' });
    expect(mem.locations.get('b1')).toEqual({ rel: '主题/论文/论文 甲.pdf', sha1: 'sha-A' });
    expect(mem.filePaths.get('b1')).toBe('/wiki/主题/论文/论文 甲.pdf');
    const r2 = await placeBookFile(ROOT, book({ id: 'b2', title: '论文: 甲', filePath: '/src/b.pdf' }), '主题/论文', { ports: mem.ports });
    expect(r2).toMatchObject({ rel: '主题/论文/论文 甲 2.pdf' });
    const r3 = await placeBookFile(ROOT, book({ id: 'b3', title: 'E', format: 'epub', filePath: '/src/c.epub' }), '', { ports: mem.ports });
    expect(r3).toMatchObject({ rel: 'E.epub' });
  });

  it('原件不在了：返回 missing，不抛、不写位置', async () => {
    const mem = memoryPorts();
    expect(await placeBookFile(ROOT, book({}), '待整理', { ports: mem.ports })).toEqual({ status: 'missing' });
    expect(mem.locations.size).toBe(0);
    expect(mem.filePaths.size).toBe(0);
  });

  it('网页：写 .md 快照，file_path 不动；重名的别的文件不覆盖、换「 2」；重跑认领自己那份', async () => {
    const mem = memoryPorts({ raw: { b1: '<p>正文</p>' } });
    mem.files.set('主题/文章.md', '---\ntype: source\nbook_id: other\n---\n');
    const taken = new Set(['主题/文章.md']);
    const article = book({ title: '文章', format: 'article', filePath: 'https://a.com', sourceUrl: 'https://a.com' });
    const r = await placeBookFile(ROOT, article, '主题', { ports: mem.ports, taken });
    expect(r).toMatchObject({ status: 'placed', rel: '主题/文章 2.md' });
    const text = mem.files.get('主题/文章 2.md')!;
    expect(parsePage(text).meta.type).toBe('source');
    expect(parsePage(text).body.trim()).toBe('正文');
    expect(mem.filePaths.size).toBe(0);
    expect(mem.locations.get('b1')?.sha1).toMatch(/^[0-9a-f]{40}$/);
    // 重跑：已有自己那份，不再落「文章 3」
    const again = await placeBookFile(ROOT, article, '主题', { ports: mem.ports, taken: new Set([...taken, '主题/文章 2.md']) });
    expect(again).toMatchObject({ rel: '主题/文章 2.md' });
    expect(mem.files.has('主题/文章 3.md')).toBe(false);
  });

  it('转写：有转写写正文，没有只写页头与来源', async () => {
    const mem = memoryPorts({ transcript: { b1: [{ startMs: 1000, text: '你好' }] } });
    await placeBookFile(ROOT, book({ title: '播客', format: 'transcript', sourceUrl: 'https://p.com/1' }), '主题', { ports: mem.ports });
    expect(parsePage(mem.files.get('主题/播客.md')!).body.trim()).toBe('[00:01] 你好');
    await placeBookFile(ROOT, book({ id: 'b2', title: '空', format: 'transcript', sourceUrl: 'https://p.com/2' }), '主题', { ports: mem.ports });
    expect(parsePage(mem.files.get('主题/空.md')!).body.trim()).toBe('https://p.com/2');
  });

  it('照片集：只建同名文件夹占位，rel_path 指向文件夹、没有指纹', async () => {
    const mem = memoryPorts();
    const r = await placeBookFile(ROOT, book({ title: '旅行', format: 'photos', filePath: 'photos://b1' }), '主题', {
      ports: mem.ports, taken: new Set(['主题/旅行']),
    });
    expect(r).toEqual({ status: 'placed', rel: '主题/旅行 2', sha1: null });
    expect(mem.dirs.has('主题/旅行 2')).toBe(true);
    expect(mem.locations.get('b1')).toEqual({ rel: '主题/旅行 2', sha1: null });
  });
});

describe('rewriteTranscriptSnapshot', () => {
  it('转写完成后原地重写同一个转写稿：正文换成转写、页头照旧、指纹更新，不另起「名字 2」', async () => {
    const transcript: Record<string, Array<{ startMs: number; text: string }>> = {};
    const mem = memoryPorts({ transcript });
    const podcast = book({ title: '播客', format: 'transcript', sourceUrl: 'https://p.com/1' });
    const placed = await placeBookFile(ROOT, podcast, '主题', { ports: mem.ports });
    expect(placed).toMatchObject({ status: 'placed', rel: '主题/播客.md' });
    const before = mem.locations.get('b1')!.sha1;
    expect(mem.files.get('主题/播客.md')).toContain('https://p.com/1');

    transcript.b1 = [{ startMs: 5000, text: '开场' }];
    await rewriteTranscriptSnapshot(ROOT, podcast, '主题/播客.md', { ports: mem.ports });

    expect([...mem.files.keys()]).toEqual(['主题/播客.md']);
    const text = mem.files.get('主题/播客.md')!;
    expect(parsePage(text).meta.bookId).toBe('b1');
    expect(text).toContain('[00:05] 开场');
    expect(mem.locations.get('b1')).toMatchObject({ rel: '主题/播客.md' });
    expect(mem.locations.get('b1')!.sha1).not.toBe(before);
  });
});
