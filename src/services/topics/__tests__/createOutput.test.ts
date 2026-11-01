// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parsePage } from '@/services/wiki/frontmatter';

const state = vi.hoisted(() => ({
  files: new Set<string>(),
  createFile: vi.fn(),
  markUserEdit: vi.fn(async () => {}),
}));

vi.mock('@/services/wiki/wikiService', () => ({ createFile: state.createFile, ensureDir: vi.fn(async () => {}) }));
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
  it('命名从「未命名总结」起，重名依次加 2、3', () => {
    expect(nextOutputRel([])).toBe('输出/未命名总结.md');
    expect(nextOutputRel(['输出/未命名总结.md'])).toBe('输出/未命名总结 2.md');
    expect(nextOutputRel(['输出/未命名总结.md', '输出/未命名总结 2.md', 'questions/未命名总结 3.md'])).toBe('输出/未命名总结 3.md');
  });

  it('页头 topic 写主题、正文留空；落盘后记人工编辑', async () => {
    const content = '---\ntopic: 利率如何影响估值\n---\n\n';
    expect(outputFileContent('利率如何影响估值')).toBe(content);
    const rel = await createTopicOutput('/wiki', '利率如何影响估值', ['输出/未命名总结.md']);
    expect(rel).toBe('输出/未命名总结 2.md');
    expect(state.createFile).toHaveBeenCalledWith('/wiki', '输出/未命名总结 2.md', content);
    expect(state.markUserEdit).toHaveBeenCalledWith('/wiki', '输出/未命名总结 2.md', content);
  });

  it.each(['利率如何影响估值', 'a: b #c', '  留白  ', '"引用"', "它说'好'", '#井号开头', ''])(
    '页头读得回原标题、正文为空：%j',
    title => {
      const parsed = parsePage(outputFileContent(title));
      expect(parsed.meta.topic).toBe(title.trim() === '' ? null : title.trim());
      expect(parsed.body.trim()).toBe('');
      expect(parsed.warnings).toEqual([]);
    },
  );

  it('盘上有索引不知道的同名文件时换下一个名字', async () => {
    state.files.add('输出/未命名总结.md');
    const rel = await createTopicOutput('/wiki', '主题', []);
    expect(rel).toBe('输出/未命名总结 2.md');
    expect(state.createFile).toHaveBeenCalledTimes(2);
  });
});

describe('新建文档 · 主题即文件夹', () => {
  it('落在主题文件夹（或指定子文件夹）里，页头不写 topic，不叫「主题」', async () => {
    const { setWikiLayoutV2Cached, __resetWikiLayoutV2Cache } = await import('@/services/wiki/wikiLayoutFlag');
    setWikiLayoutV2Cached('/wiki', true);
    try {
      expect(await createTopicOutput('/wiki', '甲', [])).toBe('甲/未命名总结.md');
      expect(await createTopicOutput('/wiki', '甲', [], { dirRel: '甲/论文' })).toBe('甲/论文/未命名总结.md');
      expect(await createTopicOutput('/wiki', '甲', [], { name: '主题' })).toBe('甲/主题 2.md');
      expect(await createTopicOutput('/wiki', '', [])).toBe('待整理/未命名总结.md');
      const content = state.createFile.mock.calls[0][2] as string;
      expect(parsePage(content).meta.topic).toBeNull();
    } finally {
      __resetWikiLayoutV2Cache();
    }
  });
});
