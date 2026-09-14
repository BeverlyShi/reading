import { beforeEach, describe, expect, it, vi } from 'vitest';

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

describe('新建产出', () => {
  it('命名从「未命名产出」起，重名依次加 2、3', () => {
    expect(nextOutputRel([])).toBe('输出/未命名产出.md');
    expect(nextOutputRel(['输出/未命名产出.md'])).toBe('输出/未命名产出 2.md');
    expect(nextOutputRel(['输出/未命名产出.md', '输出/未命名产出 2.md', 'questions/未命名产出 3.md'])).toBe('输出/未命名产出 3.md');
  });

  it('首行链回主题并空一行；落盘后记人工编辑', async () => {
    expect(outputFileContent('利率如何影响估值')).toBe('[[利率如何影响估值]]\n\n');
    const rel = await createTopicOutput('/wiki', '利率如何影响估值', ['输出/未命名产出.md']);
    expect(rel).toBe('输出/未命名产出 2.md');
    expect(state.createFile).toHaveBeenCalledWith('/wiki', '输出/未命名产出 2.md', '[[利率如何影响估值]]\n\n');
    expect(state.markUserEdit).toHaveBeenCalledWith('/wiki', '输出/未命名产出 2.md', '[[利率如何影响估值]]\n\n');
  });

  it('盘上有索引不知道的同名文件时换下一个名字', async () => {
    state.files.add('输出/未命名产出.md');
    const rel = await createTopicOutput('/wiki', '主题', []);
    expect(rel).toBe('输出/未命名产出 2.md');
    expect(state.createFile).toHaveBeenCalledTimes(2);
  });
});
