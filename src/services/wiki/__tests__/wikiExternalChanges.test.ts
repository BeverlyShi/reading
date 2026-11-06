/**
 * 文件监听报上来的外部改动：认挪动（原文按指纹、页面按文件名 / 内容、文件夹按前缀）、新增原文自动导入、
 * 原文被删置空位置、页面改动刷新，以及执行顺序（改键在刷新索引之前）。
 */
import { describe, expect, it, vi } from 'vitest';
import {
  applyExternalChanges,
  planExternalChanges,
  shouldAutoImport,
  type ApplyPorts,
  type ExternalChangeContext,
  type ExternalChangePlan,
  type KnownBook,
  type PlanPorts,
} from '../wikiExternalChanges';

/** 盘面（变化之后的）：rel → 文件内容（文件夹用 null） */
type Disk = Map<string, string | null>;

function disk(entries: Record<string, string | null>): Disk {
  const out: Disk = new Map(Object.entries(entries));
  // 补上所有父文件夹
  for (const rel of [...out.keys()]) {
    const segs = rel.split('/');
    for (let i = 1; i < segs.length; i++) {
      const dir = segs.slice(0, i).join('/');
      if (!out.has(dir)) out.set(dir, null);
    }
  }
  return out;
}

/** 假指纹：内容本身前面加个记号 */
const fp = (content: string) => `h:${content}`;

function ports(d: Disk, pageHashes: Record<string, string> = {}): PlanPorts & { statCalls: string[][] } {
  const statCalls: string[][] = [];
  return {
    statCalls,
    stat: async rels => {
      statCalls.push(rels);
      return rels.map(rel => ({ rel, kind: d.has(rel) ? (d.get(rel) === null ? 'dir' : 'file') : null }));
    },
    sha1: async rel => (typeof d.get(rel) === 'string' ? fp(d.get(rel)!) : null),
    pageHash: async rel => pageHashes[rel] ?? null,
    textHash: async rel => (typeof d.get(rel) === 'string' ? fp(d.get(rel)!) : null),
    listFiles: async dir => [...d.keys()].filter(rel => rel.startsWith(`${dir}/`) && d.get(rel) !== null),
  };
}

function context(opts: {
  files?: string[];
  dirs?: string[];
  topicDirs?: string[];
  books?: KnownBook[];
}): ExternalChangeContext {
  return {
    knownFiles: new Set(opts.files ?? []),
    knownDirs: new Set(opts.dirs ?? []),
    topicDirs: new Set(opts.topicDirs ?? ['AI', '写作']),
    books: opts.books ?? [],
  };
}

const pdfBook: KnownBook = { id: 'b1', title: 'MemGPT', format: 'pdf', relPath: 'AI/论文/MemGPT.pdf', fileHash: fp('PDF-1'), mediaRel: null };

describe('planExternalChanges', () => {
  it('原文在访达里挪到别的主题：内容指纹与 file_hash 相同就认作挪动，不导入、不报丢失', async () => {
    const d = disk({ '写作/MemGPT 改名.pdf': 'PDF-1', '写作/主题.tiptap.json': '{}' });
    const plan = await planExternalChanges(
      ['AI/论文/MemGPT.pdf', '写作/MemGPT 改名.pdf'],
      context({ dirs: ['AI', 'AI/论文', '写作'], books: [pdfBook] }),
      ports(d),
    );
    expect(plan.moves).toEqual([{ from: 'AI/论文/MemGPT.pdf', to: '写作/MemGPT 改名.pdf' }]);
    expect(plan.imports).toEqual([]);
    expect(plan.missingBooks).toEqual([]);
    expect(plan.structural).toBe(true);
  });

  it('指纹对不上的另一份 PDF 不算挪动：旧的报丢失，新的自动导入', async () => {
    const d = disk({ '写作/另一篇.pdf': 'PDF-2' });
    const plan = await planExternalChanges(
      ['AI/论文/MemGPT.pdf', '写作/另一篇.pdf'],
      context({ dirs: ['AI', 'AI/论文', '写作'], books: [pdfBook] }),
      ports(d),
    );
    expect(plan.moves).toEqual([]);
    expect(plan.missingBooks).toEqual([{ id: 'b1', title: 'MemGPT', rel: 'AI/论文/MemGPT.pdf' }]);
    expect(plan.removed).toEqual(['AI/论文/MemGPT.pdf']);
    expect(plan.imports).toEqual(['写作/另一篇.pdf']);
  });

  it('页面挪动：文件名相同认作挪动；改了名的按内容指纹认', async () => {
    const d = disk({ '写作/笔记.md': 'A', '写作/新名字.md': 'B' });
    const plan = await planExternalChanges(
      ['AI/笔记.md', '写作/笔记.md', 'AI/旧名字.md', '写作/新名字.md'],
      context({ files: ['AI/笔记.md', 'AI/旧名字.md'], dirs: ['AI', '写作'] }),
      ports(d, { 'AI/旧名字.md': fp('B') }),
    );
    expect(plan.moves).toEqual([
      { from: 'AI/笔记.md', to: '写作/笔记.md' },
      { from: 'AI/旧名字.md', to: '写作/新名字.md' },
    ]);
    expect(plan.removed).toEqual([]);
    expect(plan.addedPages).toEqual([]);
  });

  it('文件夹整体挪动（事件只报文件夹本身）：里面已知的文件在新位置找得到就按前缀认', async () => {
    const d = disk({ 'AI/论文集/MemGPT.pdf': 'PDF-1', 'AI/论文集/读后感.md': 'x' });
    const plan = await planExternalChanges(
      ['AI/论文', 'AI/论文集'],
      context({ files: ['AI/论文/读后感.md'], dirs: ['AI', 'AI/论文'], books: [pdfBook] }),
      ports(d),
    );
    expect(plan.moves).toEqual([{ from: 'AI/论文', to: 'AI/论文集' }]);
    expect(plan.missingBooks).toEqual([]);
    expect(plan.imports).toEqual([]);
  });

  it('文件夹整体挪动（事件只报里面的文件）：两头去掉共同的尾巴，旧文件夹不在了、新的在就合成一条文件夹挪动', async () => {
    const d = disk({ '写作/论文/MemGPT.pdf': 'PDF-1', '写作/论文/读后感.md': 'x' });
    const plan = await planExternalChanges(
      ['AI/论文/MemGPT.pdf', 'AI/论文/读后感.md', '写作/论文/MemGPT.pdf', '写作/论文/读后感.md'],
      context({ files: ['AI/论文/读后感.md'], dirs: ['AI', 'AI/论文', '写作'], books: [pdfBook] }),
      ports(d),
    );
    expect(plan.moves).toEqual([{ from: 'AI/论文', to: '写作/论文' }]);
    expect(plan.missingBooks).toEqual([]);
  });

  it('新增的任何文件落在主题或待整理里都自动导入；根下、相册文件夹里的不导入', async () => {
    const album: KnownBook = { id: 'p1', title: '旅行', format: 'photos', relPath: 'AI/旅行', fileHash: null };
    const d = disk({
      'AI/新论文.pdf': 'P', '待整理/讲座.mp3': 'M', '根下.pdf': 'R', 'AI/图.png': 'I', 'AI/旅行/IMG_1_live.mov': 'V',
    });
    const plan = await planExternalChanges(
      ['AI/新论文.pdf', '待整理/讲座.mp3', '根下.pdf', 'AI/图.png', 'AI/旅行/IMG_1_live.mov'],
      context({ dirs: ['AI', '待整理', 'AI/旅行'], books: [album] }),
      ports(d),
    );
    expect(plan.imports).toEqual(['AI/新论文.pdf', '待整理/讲座.mp3', 'AI/图.png']);
  });

  it('整个文件夹从外面挪进主题（只报文件夹）：列出里面的文件再判导入', async () => {
    const d = disk({ 'AI/下载的论文/a.pdf': 'A', 'AI/下载的论文/b.epub': 'B', 'AI/下载的论文/说明.txt': 'T' });
    const plan = await planExternalChanges(['AI/下载的论文'], context({ dirs: ['AI'] }), ports(d));
    expect(plan.imports).toEqual(['AI/下载的论文/a.pdf', 'AI/下载的论文/b.epub', 'AI/下载的论文/说明.txt']);
    expect(plan.structural).toBe(true);
  });

  it('外部新建的主题文件夹（带 主题.tiptap.json）当场算主题，里面的原文照样导入', async () => {
    const d = disk({ '新主题/主题.tiptap.json': '{}', '新主题/x.pdf': 'X' });
    const plan = await planExternalChanges(['新主题', '新主题/主题.tiptap.json', '新主题/x.pdf'], context({ dirs: [] }), ports(d));
    expect(plan.addedPages).toEqual(['新主题/主题.md']);
    expect(plan.imports).toEqual(['新主题/x.pdf']);
  });

  it('不带 主题.tiptap.json 的根级新文件夹不变成主题，里面的 PDF 不导入（只刷新树）', async () => {
    const d = disk({ '随手/x.pdf': 'X' });
    const plan = await planExternalChanges(['随手', '随手/x.pdf'], context({ dirs: [] }), ports(d));
    expect(plan.imports).toEqual([]);
    expect(plan.structural).toBe(true);
  });

  it('原文文件被删（不是挪动）：书报丢失；相册文件夹整个被删同样', async () => {
    const album: KnownBook = { id: 'p1', title: '旅行', format: 'photos', relPath: 'AI/旅行', fileHash: null };
    const d = disk({ 'AI/主题.tiptap.json': '{}' });
    const plan = await planExternalChanges(
      ['AI/论文/MemGPT.pdf', 'AI/旅行'],
      context({ dirs: ['AI', 'AI/论文'], books: [pdfBook, album] }),
      ports(d),
    );
    expect(plan.missingBooks.map(book => book.id).sort()).toEqual(['b1', 'p1']);
    expect(plan.imports).toEqual([]);
  });

  it('只改了页面内容：不算结构变化，列进 modifiedPages；主题的原生文件按逻辑 rel 报', async () => {
    const d = disk({ 'AI/笔记.md': '新内容', 'AI/主题.tiptap.json': '{}' });
    const plan = await planExternalChanges(
      ['AI/笔记.md', 'AI/主题.tiptap.json'],
      context({ files: ['AI/笔记.md', 'AI/主题.md'], dirs: ['AI'] }),
      ports(d),
    );
    expect(plan.structural).toBe(false);
    expect(plan.modifiedPages).toEqual(['AI/笔记.md', 'AI/主题.md']);
  });

  it('原文文件内容变了（预览里加了批注）：指纹跟着更新', async () => {
    const d = disk({ 'AI/论文/MemGPT.pdf': 'PDF-1 + 批注' });
    const plan = await planExternalChanges(['AI/论文/MemGPT.pdf'], context({ dirs: ['AI', 'AI/论文'], books: [pdfBook] }), ports(d));
    expect(plan.rehash).toEqual([{ bookId: 'b1', rel: 'AI/论文/MemGPT.pdf', sha1: fp('PDF-1 + 批注') }]);
    expect(plan.structural).toBe(false);
  });

  it('一闪而过又不认识的临时文件：什么都不做', async () => {
    const plan = await planExternalChanges(['AI/4913'], context({ dirs: ['AI'] }), ports(disk({})));
    expect(plan).toMatchObject({ moves: [], imports: [], removed: [], modifiedPages: [], addedPages: [], structural: false });
  });
});

describe('shouldAutoImport', () => {
  it('只认主题文件夹与待整理；页面和 app 自己的文件不算，隐藏文件不算', () => {
    const topics = new Set(['AI']);
    expect(shouldAutoImport('AI/a.PDF', topics, [])).toBe(true);
    expect(shouldAutoImport('AI/子/a.epub', topics, [])).toBe(true);
    expect(shouldAutoImport('待整理/a.m4a', topics, [])).toBe(true);
    expect(shouldAutoImport('别的/a.pdf', topics, [])).toBe(false);
    expect(shouldAutoImport('AI/a.jpg', topics, [])).toBe(true);
    expect(shouldAutoImport('AI/报告.docx', topics, [])).toBe(true);
    expect(shouldAutoImport('AI/页面.md', topics, [])).toBe(false);
    expect(shouldAutoImport('AI/主题.tiptap.json', topics, [])).toBe(false);
    expect(shouldAutoImport('AI/.hidden', topics, [])).toBe(false);
    expect(shouldAutoImport('AI/.git/config', topics, [])).toBe(false);
  });
});

describe('applyExternalChanges', () => {
  function applyPorts() {
    const calls: string[] = [];
    const ports: ApplyPorts = {
      rekey: vi.fn(async (moves: Array<{ from: string; to: string }>) => { calls.push(`rekey ${moves.map(m => `${m.from}>${m.to}`).join(',')}`); }),
      clearBookLocations: vi.fn(async rels => { calls.push(`clear ${rels.join(',')}`); }),
      setBookLocation: vi.fn(async (id, rel) => { calls.push(`hash ${id} ${rel}`); }),
      refreshTree: vi.fn(async () => { calls.push('tree'); }),
      refreshIndex: vi.fn(async () => { calls.push('index'); }),
      refreshPage: vi.fn(async rel => { calls.push(`page ${rel}`); }),
      noteExternalWrite: vi.fn(rel => { calls.push(`reread ${rel}`); }),
      importInPlace: vi.fn(async rel => { calls.push(`import ${rel}`); }),
      notifyMissing: vi.fn(titles => { calls.push(`missing ${titles.join(',')}`); }),
    };
    return { ports, calls };
  }

  const empty: ExternalChangePlan = {
    moves: [], imports: [], missingBooks: [], removed: [], modifiedPages: [], addedPages: [], rehash: [], structural: false,
  };

  it('改键在刷新之前，导入与提示在刷新之后', async () => {
    const { ports, calls } = applyPorts();
    await applyExternalChanges({
      ...empty,
      moves: [{ from: 'AI/a.md', to: '写作/a.md' }],
      missingBooks: [{ id: 'b1', title: 'MemGPT', rel: 'AI/x.pdf' }],
      removed: ['AI/x.pdf'],
      imports: ['AI/new.pdf'],
      modifiedPages: ['AI/b.md'],
      structural: true,
    }, ports);
    expect(calls).toEqual([
      'rekey AI/a.md>写作/a.md',
      'clear AI/x.pdf',
      'tree',
      'index',
      'reread AI/b.md',
      'import AI/new.pdf',
      'missing MemGPT',
    ]);
  });

  it('只改了页面：逐页增量刷新，不全量重建', async () => {
    const { ports, calls } = applyPorts();
    await applyExternalChanges({ ...empty, modifiedPages: ['AI/b.md'] }, ports);
    expect(calls).toEqual(['page AI/b.md', 'reread AI/b.md']);
  });

  it('某一步失败不拦后面的', async () => {
    const { ports, calls } = applyPorts();
    ports.rekey = vi.fn(async () => { throw new Error('db busy'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await applyExternalChanges({ ...empty, moves: [{ from: 'a.md', to: 'b.md' }], structural: true }, ports);
    expect(calls).toEqual(['tree', 'index']);
    warn.mockRestore();
  });
});
