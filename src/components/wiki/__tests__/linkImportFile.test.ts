/**
 * 正文链接一键导入：页面没在编辑器里开着时直接改文件——页头原样、记成用户自己的改动（不进审查）、撤销改回网址。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { files, writeFile, markUserEdit, toastMock } = vi.hoisted(() => {
  const files = new Map<string, string>();
  return {
    files,
    writeFile: vi.fn(async (_root: string, rel: string, text: string) => { files.set(rel, text); }),
    markUserEdit: vi.fn(async () => {}),
    toastMock: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), warning: vi.fn() }),
  };
});

vi.mock('@/services/wiki/wikiService', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/wiki/wikiService')>()),
  readFile: vi.fn(async (_root: string, rel: string) => files.get(rel) ?? ''),
  writeFile,
}));
vi.mock('@/services/wiki/pageAttribution', async importOriginal => ({
  ...(await importOriginal<typeof import('@/services/wiki/pageAttribution')>()),
  markUserEdit,
}));
vi.mock('sonner', () => ({ toast: toastMock }));

import { relinkPage } from '@/components/wiki/linkImportActions';
import { useWikiStore } from '@/stores/wikiStore';

const REL = 'Agent/没开着的页.md';
const ORIGINAL = '---\ntype: output\n---\n\n见 [文档](https://a.com/doc) 与 [又一处](https://a.com/doc/#x)。\n';

beforeEach(() => {
  files.clear();
  files.set(REL, ORIGINAL);
  writeFile.mockClear();
  markUserEdit.mockClear();
  toastMock.mockReset();
  useWikiStore.setState({ root: '/w' });
});

describe('没开着的页面', () => {
  it('直接改文件：同网址全部换掉、页头不动、记成用户的改动；撤销改回网址', async () => {
    const count = await relinkPage({ rel: REL, url: 'https://a.com/doc', book: { id: 'b1', title: '文档' }, imported: true });
    expect(count).toBe(2);
    const written = files.get(REL)!;
    expect(written.startsWith('---\ntype: output\n---\n\n见 ')).toBe(true);
    expect(written).toContain('[[book:b1|文档]]');
    expect(written).toContain('[[book:b1|又一处]]');
    expect(written).not.toContain('a.com');
    expect(markUserEdit).toHaveBeenCalledWith('/w', REL, written);

    const [message, options] = toastMock.mock.calls[0];
    expect(message).toBe('已导入「文档」，本页 2 处链接改为指向它');
    options.action.onClick();
    await vi.waitFor(() => expect(files.get(REL)).toBe(ORIGINAL));
    expect(markUserEdit).toHaveBeenLastCalledWith('/w', REL, ORIGINAL);
  });

  it('页面里已经没有这个网址：不写盘', async () => {
    files.set(REL, '没有链接\n');
    expect(await relinkPage({ rel: REL, url: 'https://a.com/doc', book: { id: 'b1', title: '文档' }, imported: false })).toBe(0);
    expect(writeFile).not.toHaveBeenCalled();
    expect(toastMock).not.toHaveBeenCalled();
  });
});
