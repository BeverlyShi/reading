import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parsePage } from '@/services/wiki/frontmatter';

const state = vi.hoisted(() => ({
  files: new Set<string>(),
  createFile: vi.fn(),
  markUserEdit: vi.fn(async () => {}),
}));

vi.mock('@/services/wiki/wikiService', () => ({ createFile: state.createFile }));
vi.mock('@/services/wiki/pageAttribution', () => ({ markUserEdit: state.markUserEdit }));

const { createTopicOutput, nextOutputRel, outputFileContent } = await import('../createOutput');

beforeEach(() => {
  vi.clearAllMocks();
  state.files = new Set();
  state.createFile.mockImplementation(async (_root: string, rel: string) => {
    if (state.files.has(rel)) throw new Error('文件已存在');
    state.files.add(rel);
  });
});

describe('新建文档', () => {
  it('命名从「未命名文档」起，重名依次加 2、3', () => {
    expect(nextOutputRel([])).toBe('输出/未命名文档.md');
    expect(nextOutputRel(['输出/未命名文档.md'])).toBe('输出/未命名文档 2.md');
    expect(nextOutputRel(['输出/未命名文档.md', '输出/未命名文档 2.md', 'questions/未命名文档 3.md'])).toBe('输出/未命名文档 3.md');
  });

  it('页头 relations.parent 写主题、正文留空；落盘后记人工编辑', async () => {
    const content = '---\nrelations:\n  parent:\n    - 利率如何影响估值\n---\n\n';
    expect(outputFileContent('利率如何影响估值')).toBe(content);
    const rel = await createTopicOutput('/wiki', '利率如何影响估值', ['输出/未命名文档.md']);
    expect(rel).toBe('输出/未命名文档 2.md');
    expect(state.createFile).toHaveBeenCalledWith('/wiki', '输出/未命名文档 2.md', content);
    expect(state.markUserEdit).toHaveBeenCalledWith('/wiki', '输出/未命名文档 2.md', content);
  });

  it.each(['利率如何影响估值', 'a: b #c', '  留白  ', '"引用"', "它说'好'", '#井号开头', ''])(
    '页头读得回原标题、正文为空：%j',
    title => {
      const parsed = parsePage(outputFileContent(title));
      expect(parsed.meta.relations.parent).toEqual(title.trim() === '' ? [] : [title.trim()]);
      expect(parsed.body.trim()).toBe('');
      expect(parsed.warnings).toEqual([]);
    },
  );

  it('盘上有索引不知道的同名文件时换下一个名字', async () => {
    state.files.add('输出/未命名文档.md');
    const rel = await createTopicOutput('/wiki', '主题', []);
    expect(rel).toBe('输出/未命名文档 2.md');
    expect(state.createFile).toHaveBeenCalledTimes(2);
  });
});
