/**
 * 主题即文件夹布局下总结改名（批 2b）：同一个文件夹里经 relocate 改文件名、按名字改写反链；
 * 查重只看同一个主题与同一个文件夹（不同主题允许同名）；isOutputRel 给了索引就按类型认。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  files: new Map<string, string>(),
  relocate: vi.fn(async (_root: string, moves: Array<{ from: string; to: string }>) => {
    for (const { from, to } of moves) { h.files.set(to, h.files.get(from)!); h.files.delete(from); }
    return moves;
  }),
  settle: vi.fn(async () => {}),
}));

vi.mock('@/services/wiki/wikiService', () => ({
  readFile: async (_root: string, rel: string) => h.files.get(rel) ?? '',
  writeFile: vi.fn(async (_root: string, rel: string, text: string) => { h.files.set(rel, text); }),
  createFile: vi.fn(),
  deleteFile: vi.fn(),
  commitWiki: vi.fn(async () => {}),
}));
vi.mock('@/services/wiki/relocate', () => ({ relocate: h.relocate, rekeyRelState: vi.fn() }));
vi.mock('@/stores/wikiIndexStore', () => ({ settleRenamedPages: h.settle }));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: vi.fn(async () => {}) }));

import { buildWikiIndex } from '@/services/wiki/wikiIndex';
import { isOutputRel } from '@/services/output/outputService';
import { planOutputRename, renameOutput } from '../renameOutput';
import * as wiki from '@/services/wiki/wikiService';

const tree = () => [...h.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 }));
const index = () => buildWikiIndex({ listTree: async () => tree(), readFile: async rel => h.files.get(rel)! });

beforeEach(() => {
  vi.clearAllMocks();
  h.files = new Map([
    ['甲/主题.md', '---\nstatus: 未解答\n---\n\n'],
    ['乙/主题.md', '---\nstatus: 未解答\n---\n\n'],
    ['甲/稿.md', '正文\n'],
    ['甲/引用方.md', '见 [[稿]]\n'],
    ['乙/别处.md', '别处\n'],
    ['甲/论文/占着.md', '子文件夹\n'],
  ]);
});

describe('新布局的总结改名', () => {
  it('别的主题里同名不算占用；同一主题里同名算；主题文件夹根上不能叫「主题」', async () => {
    const idx = await index();
    expect(planOutputRename({ index: idx, tree: tree(), rel: '甲/稿.md', input: '别处' })).toEqual({ kind: 'rename', title: '别处', rel: '甲/别处.md' });
    expect(planOutputRename({ index: idx, tree: tree(), rel: '甲/稿.md', input: '占着' })).toMatchObject({ kind: 'taken' });
    expect(planOutputRename({ index: idx, tree: tree(), rel: '甲/稿.md', input: '主题' }).kind).not.toBe('rename');
  });

  it('经 relocate 同目录改文件名，再按名字改写反链', async () => {
    const idx = await index();
    const next = await renameOutput('/wiki', idx, '甲/稿.md', '新稿');
    expect(next).toBe('甲/新稿.md');
    expect(h.relocate).toHaveBeenCalledWith('/wiki', [{ from: '甲/稿.md', to: '甲/新稿.md' }], expect.objectContaining({ notifyOpenViews: false }));
    expect(h.files.get('甲/引用方.md')).toContain('[[新稿]]');
    expect(wiki.createFile).not.toHaveBeenCalled();
    expect(wiki.deleteFile).not.toHaveBeenCalled();
  });

  it('整次改名只提交一次 git，树和索引只对改到的几页、不整库重读', async () => {
    const idx = await index();
    await renameOutput('/wiki', idx, '甲/稿.md', '新稿');
    expect(h.relocate).toHaveBeenCalledWith('/wiki', expect.anything(), expect.objectContaining({ commit: false, refresh: false }));
    expect(wiki.writeFile).toHaveBeenCalledWith('/wiki', '甲/引用方.md', expect.stringContaining('[[新稿]]'), { commit: false });
    expect(wiki.commitWiki).toHaveBeenCalledTimes(1);
    expect(h.settle).toHaveBeenCalledWith('/wiki', [{ from: '甲/稿.md', to: '甲/新稿.md' }], [
      { rel: '甲/引用方.md', text: expect.stringContaining('[[新稿]]') },
    ]);
  });

  it('isOutputRel：老规则只认 输出/；给了索引按类型认主题文件夹里的总结', async () => {
    const idx = await index();
    expect(isOutputRel('输出/稿.md')).toBe(true);
    expect(isOutputRel('甲/稿.md')).toBe(false);
    expect(isOutputRel('甲/稿.md', idx)).toBe(true);
    expect(isOutputRel('甲/主题.md', idx)).toBe(false);
  });
});
