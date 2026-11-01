/**
 * deleteTopic.test.ts — 主题即文件夹布局下删主题：原文先挪到待整理（撞名加序号），整个文件夹删掉，页面读下来给撤销，撤销补父目录。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import { serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { useWikiStore } from '@/stores/wikiStore';
import { deleteTopicFiles, restoreTopicFiles } from '../deleteTopic';

const fs = vi.hoisted(() => ({ files: new Map<string, string>(), dirs: [] as string[], removed: [] as string[] }));
const relocate = vi.hoisted(() => ({ relocate: vi.fn(async () => []), relocateRemoved: vi.fn(async () => {}) }));

vi.mock('@/services/wiki/wikiService', () => ({
  readFile: async (_root: string, rel: string) => {
    const text = fs.files.get(rel);
    if (text === undefined) throw new Error(`not found: ${rel}`);
    return text;
  },
  createFile: async (_root: string, rel: string, text: string) => { fs.files.set(rel, text); },
  deleteFile: async (_root: string, rel: string) => { fs.files.delete(rel); },
  ensureDir: async (_root: string, dir: string) => { fs.dirs.push(dir); },
  removeDir: async (_root: string, dir: string) => {
    fs.removed.push(dir);
    for (const rel of [...fs.files.keys()]) if (rel.startsWith(`${dir}/`)) fs.files.delete(rel);
    return true;
  },
  commitWiki: async () => {},
}));
vi.mock('@/services/wiki/relocate', () => relocate);
vi.mock('@/services/wiki/pageAttribution', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/wiki/pageAttribution')>()),
  markUserEdit: async () => {},
}));

const topic = serializeNativeTopic({ format: 'reading-topic', version: 1, head: '---\nstatus: 未解答\n---\n\n', doc: { type: 'doc', content: [{ type: 'paragraph' }] } });

beforeEach(() => {
  fs.files.clear();
  fs.dirs = [];
  fs.removed = [];
  vi.clearAllMocks();
});

describe('删除主题文件夹', () => {
  it('原文挪到待整理（撞名加序号），整个文件夹删掉，页面读下来可撤销', async () => {
    fs.files.set('甲/主题.md', topic);
    fs.files.set('甲/总结.md', '总结');
    fs.files.set('甲/论文/书 摘录.md', '---\ntype: excerpt\nbook_id: b1\n---\n\n摘');
    useWikiStore.setState({ tree: [{ relPath: '待整理/书.pdf', name: '书.pdf', isDir: false }] });
    const index = await buildWikiIndex(
      { listTree: async () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false })), readFile: async rel => fs.files.get(rel)! },
      { bookLocations: new Map([['b1', '甲/论文/书.pdf'], ['b2', '乙/别的.pdf']]) },
    );
    const { backups } = await deleteTopicFiles('/wiki', index, '甲/主题.md');
    expect(relocate.relocate).toHaveBeenCalledWith('/wiki', [{ from: '甲/论文/书.pdf', to: '待整理/书 2.pdf' }], expect.anything());
    expect(fs.removed).toEqual(['甲']);
    expect(relocate.relocateRemoved).toHaveBeenCalledWith('/wiki', ['甲']);
    expect(backups?.map(b => b.rel)).toEqual(['甲/主题.md', '甲/总结.md', '甲/论文/书 摘录.md']);
    expect(fs.files.size).toBe(0);

    await restoreTopicFiles('/wiki', backups!);
    expect(fs.files.get('甲/论文/书 摘录.md')).toContain('摘');
    expect(fs.dirs).toContain('甲/论文');
  });
});
