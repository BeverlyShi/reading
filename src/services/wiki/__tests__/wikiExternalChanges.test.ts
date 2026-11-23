/**
 * 文件监听报上来的外部改动：认挪动（原文按指纹、页面按文件名 / 内容、文件夹按前缀）、新增原文自动导入、
 * 原文被删置空位置、页面改动刷新，主题与链接收尾（新建 / 删除 / 改名主题、页面改名、主题介绍改了），
 * 以及执行顺序（改键、改链接在刷新索引之前）。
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
    // 读页面按逻辑 rel 读：主题页 `X/主题.md` 读的是盘上的 `X/主题.tiptap.json`
    textHash: async rel => {
      const text = d.get(rel) ?? d.get(rel.replace(/\/主题\.md$/, '/主题.tiptap.json'));
      return typeof text === 'string' ? fp(text) : null;
    },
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

  it('不带 主题.tiptap.json 的根级新文件夹当成新主题（要建主题页），里面的 PDF 照样导入', async () => {
    const d = disk({ '随手/x.pdf': 'X' });
    const plan = await planExternalChanges(['随手', '随手/x.pdf'], context({ dirs: [] }), ports(d));
    expect(plan.newTopics).toEqual([{ dir: '随手', hasPage: false }]);
    expect(plan.imports).toEqual(['随手/x.pdf']);
    expect(plan.structural).toBe(true);
  });

  it('新主题：带着主题页进来的 hasPage；事件只报了里面的文件也认得出文件夹', async () => {
    const d = disk({ '带页/主题.tiptap.json': '{}', '只报文件/笔记.md': 'x' });
    const plan = await planExternalChanges(['带页', '带页/主题.tiptap.json', '只报文件/笔记.md'], context({ dirs: [] }), ports(d));
    expect(plan.newTopics).toEqual([{ dir: '带页', hasPage: true }, { dir: '只报文件', hasPage: false }]);
  });

  it('不当成新主题的：隐藏目录、待整理、老布局目录、digests / assets、主题里的子文件夹、已有主题、挪来的文件夹', async () => {
    const d = disk({
      '待整理/a.md': 'a', 'questions/x.md': 'q', 'digests/2026-11-20.md': 'd', 'assets/p.png': 'p',
      'AI/新子文件夹/b.md': 'b', '写作/主题.tiptap.json': '{}', '新名字/读后感.md': 'x',
    });
    const plan = await planExternalChanges(
      ['待整理', 'questions', 'digests', 'assets', 'AI/新子文件夹', '写作', '旧名字', '新名字'],
      context({ files: ['旧名字/读后感.md'], dirs: ['AI', '旧名字'], topicDirs: ['AI', '写作'] }),
      ports(d),
    );
    expect(plan.newTopics).toEqual([]);
    expect(plan.moves).toEqual([{ from: '旧名字', to: '新名字' }]);
  });

  it('主题文件夹整个被删（事件报文件夹本身）：removedTopics；被挪走（改名）的不算删，名字变了的主题页进 renames', async () => {
    const d = disk({ '人工智能/主题.tiptap.json': '{}', '人工智能/笔记.md': 'n' });
    const plan = await planExternalChanges(
      ['写作', 'AI', '人工智能'],
      context({ files: ['写作/主题.md', 'AI/主题.md', 'AI/笔记.md'], dirs: ['写作', 'AI'] }),
      ports(d),
    );
    expect(plan.removedTopics).toEqual(['写作']);
    expect(plan.moves).toEqual([{ from: 'AI', to: '人工智能' }]);
    expect(plan.renames).toEqual([{ from: 'AI/主题.md', to: '人工智能/主题.md' }]);
    expect(plan.newTopics).toEqual([]);
  });

  it('只有主题页的主题文件夹改名：主题页内容指纹对上才认；对不上就是删了一个、新建一个', async () => {
    const d = disk({ '新名/主题.tiptap.json': 'T' });
    const paths = ['旧名', '新名'];
    const ctx = context({ files: ['旧名/主题.md'], dirs: ['旧名'], topicDirs: ['旧名'] });
    const sure = await planExternalChanges(paths, ctx, ports(d, { '旧名/主题.md': fp('T') }));
    expect(sure.moves).toEqual([{ from: '旧名', to: '新名' }]);
    expect(sure.renames).toEqual([{ from: '旧名/主题.md', to: '新名/主题.md' }]);
    expect(sure.removedTopics).toEqual([]);

    const unsure = await planExternalChanges(paths, ctx, ports(d, { '旧名/主题.md': fp('别的') }));
    expect(unsure.moves).toEqual([]);
    expect(unsure.renames).toEqual([]);
    expect(unsure.removedTopics).toEqual(['旧名']);
    expect(unsure.newTopics).toEqual([{ dir: '新名', hasPage: true }]);
  });

  it('主题文件夹被删（事件只报里面的文件）：看文件夹还在不在；只删了里面一页的不算删主题', async () => {
    const gone = await planExternalChanges(
      ['写作/主题.tiptap.json', '写作/笔记.md'],
      context({ files: ['写作/主题.md', '写作/笔记.md'], dirs: [] }),
      ports(disk({})),
    );
    expect(gone.removedTopics).toEqual(['写作']);
    const kept = await planExternalChanges(
      ['写作/笔记.md'],
      context({ files: ['写作/主题.md', '写作/笔记.md'], dirs: ['写作'] }),
      ports(disk({ '写作/主题.tiptap.json': '{}' })),
    );
    expect(kept.removed).toEqual(['写作/笔记.md']);
    expect(kept.removedTopics).toEqual([]);
  });

  it('页面改名（按内容指纹配上）进 renames；只挪位置、名字没变的不进', async () => {
    const d = disk({ '写作/笔记.md': 'A', 'AI/新名字.md': 'B' });
    const plan = await planExternalChanges(
      ['AI/笔记.md', '写作/笔记.md', 'AI/旧名字.md', 'AI/新名字.md'],
      context({ files: ['AI/笔记.md', 'AI/旧名字.md'], dirs: ['AI', '写作'] }),
      ports(d, { 'AI/旧名字.md': fp('B') }),
    );
    expect(plan.renames).toEqual([{ from: 'AI/旧名字.md', to: 'AI/新名字.md' }]);
  });

  it('配对不确定（新文件内容对不上旧页的指纹）：不认挪动、不改名，按一删一建处理', async () => {
    const d = disk({ 'AI/新名字.md': '改过的内容' });
    const plan = await planExternalChanges(
      ['AI/旧名字.md', 'AI/新名字.md'],
      context({ files: ['AI/旧名字.md'], dirs: ['AI'] }),
      ports(d, { 'AI/旧名字.md': fp('原来的内容') }),
    );
    expect(plan.moves).toEqual([]);
    expect(plan.renames).toEqual([]);
    expect(plan.removed).toEqual(['AI/旧名字.md']);
    expect(plan.addedPages).toEqual(['AI/新名字.md']);
  });

  it('「主题介绍.md」被改了：introChanged；不在了不算', async () => {
    const changed = await planExternalChanges(['主题介绍.md'], context({ files: ['主题介绍.md'] }), ports(disk({ '主题介绍.md': '- [[AI]]（研究中）：' })));
    expect(changed.introChanged).toBe(true);
    const gone = await planExternalChanges(['主题介绍.md'], context({ files: ['主题介绍.md'] }), ports(disk({})));
    expect(gone.introChanged).toBe(false);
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
      rewriteRefs: vi.fn(async (moves, renames) => {
        calls.push(`refs ${moves.length}/${renames.length}`);
        return renames.length ? ['写作/引用方.md'] : [];
      }),
      finishTopicRename: vi.fn(async rename => { calls.push(`topic rename ${rename.from}>${rename.to}`); }),
      finishTopicRemoval: vi.fn(async dir => { calls.push(`topic removal ${dir}`); }),
      adoptTopic: vi.fn(async (dir, hasPage) => { calls.push(`adopt ${dir} ${hasPage}`); }),
      syncIntroStatuses: vi.fn(async () => { calls.push('intro'); return ['AI/主题.md']; }),
      commit: vi.fn(async () => { calls.push('commit'); }),
    };
    return { ports, calls };
  }

  const empty: ExternalChangePlan = {
    moves: [], imports: [], missingBooks: [], removed: [], modifiedPages: [], addedPages: [], rehash: [], structural: false,
    renames: [], newTopics: [], removedTopics: [], introChanged: false,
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
      'refs 1/0',
      'tree',
      'index',
      'reread AI/b.md',
      'import AI/new.pdf',
      'missing MemGPT',
    ]);
  });

  it('主题与链接收尾：改链接、主题改名 / 删除 / 新建、主题介绍同步都在刷新之前，写过盘提交一次，改写过的页通知重读', async () => {
    const { ports, calls } = applyPorts();
    await applyExternalChanges({
      ...empty,
      moves: [{ from: 'AI', to: '人工智能' }, { from: '写作/旧.md', to: '写作/新.md' }],
      renames: [{ from: 'AI/主题.md', to: '人工智能/主题.md' }, { from: '写作/旧.md', to: '写作/新.md' }],
      removedTopics: ['随笔'],
      newTopics: [{ dir: '新主题', hasPage: false }],
      introChanged: true,
      structural: true,
    }, ports);
    expect(calls).toEqual([
      'rekey AI>人工智能,写作/旧.md>写作/新.md',
      'refs 2/2',
      'topic rename AI/主题.md>人工智能/主题.md',
      'topic removal 随笔',
      'adopt 新主题 false',
      'intro',
      'commit',
      'tree',
      'index',
      'reread 写作/引用方.md',
      'reread AI/主题.md',
    ]);
  });

  it('只改了主题介绍：状态同步改了的主题页逐页刷新并通知重读；没写盘不提交', async () => {
    const { ports, calls } = applyPorts();
    await applyExternalChanges({ ...empty, modifiedPages: ['主题介绍.md'], introChanged: true }, ports);
    expect(calls).toEqual(['intro', 'commit', 'page 主题介绍.md', 'page AI/主题.md', 'reread 主题介绍.md', 'reread AI/主题.md']);

    const quiet = applyPorts();
    quiet.ports.syncIntroStatuses = vi.fn(async () => []);
    await applyExternalChanges({ ...empty, modifiedPages: ['主题介绍.md'], introChanged: true }, quiet.ports);
    expect(quiet.calls).toEqual(['page 主题介绍.md', 'reread 主题介绍.md']);
  });

  it('收尾某一步失败只记日志，照样刷新树与索引', async () => {
    const { ports, calls } = applyPorts();
    ports.rewriteRefs = vi.fn(async () => { throw new Error('disk busy'); });
    ports.adoptTopic = vi.fn(async () => { throw new Error('exists'); });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await applyExternalChanges({
      ...empty,
      moves: [{ from: 'a.md', to: 'b.md' }],
      renames: [{ from: 'a.md', to: 'b.md' }],
      newTopics: [{ dir: '新主题', hasPage: true }],
      structural: true,
    }, ports);
    expect(calls).toEqual(['rekey a.md>b.md', 'commit', 'tree', 'index']);
    warn.mockRestore();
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
    expect(calls).toEqual(['refs 1/0', 'tree', 'index']);
    warn.mockRestore();
  });
});
