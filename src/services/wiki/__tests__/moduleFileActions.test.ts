// @vitest-environment node
/**
 * moduleFileActions.test.ts — 模块的 files.createFolder / files.createPage：路径口径、已存在不覆盖、
 * 页面里的模块代码块先过检查、建完刷新文件树与索引、回给模块相对主题的路径（学习路线 · 批 1）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModuleCallContext } from '../moduleActions';

const state = vi.hoisted(() => ({
  pages: new Map<string, { title: string }>(),
  tree: [] as Array<{ relPath: string }>,
}));
const mocks = vi.hoisted(() => ({
  refreshTree: vi.fn(async () => {}),
  refreshIndex: vi.fn(async () => {}),
  makeFolder: vi.fn(async (_root: string, dir: string, name: string) => `${dir}/${name}`),
  createFile: vi.fn(async () => {}),
  ensureDir: vi.fn(async () => {}),
}));

vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndexStore: { getState: () => ({ index: { byRel: state.pages }, refresh: mocks.refreshIndex }) },
}));
vi.mock('@/stores/wikiStore', () => ({
  useWikiStore: { getState: () => ({ tree: state.tree, refreshTree: mocks.refreshTree }) },
}));
vi.mock('@/services/env', () => ({ isDesktop: () => false }));
vi.mock('@/services/topics/topicFileOps', () => ({ makeFolder: mocks.makeFolder }));
vi.mock('@/services/topics/createOutput', () => ({ folderOutputFileContent: () => '---\ncreated_at: 2026-12-01\n---\n\n' }));
vi.mock('@/services/topics/createTopic', () => ({
  isValidTopicTitle: (title: string) => title.trim() !== '' && !/[/\\:*?"<>|]/.test(title) && !title.startsWith('.'),
  titleRuleMessage: () => '名字不合法',
}));
vi.mock('../wikiService', () => ({ createFile: mocks.createFile, ensureDir: mocks.ensureDir }));

const { createModuleCaller, moduleMarkdownProblem, topicFolderRel } = await import('../moduleActions');
const { __resetModulePermissions } = await import('../modulePermissions');

function ctx(patch: Partial<ModuleCallContext> = {}): ModuleCallContext {
  return {
    root: '/r', page: 'AI/路线.md', topic: 'AI', id: 'route', title: '学习路线',
    permissions: ['files'], readOnly: false, openPage: vi.fn(), ...patch,
  };
}

const fence = (attrs: Record<string, unknown>) => `\`\`\`reading-module ${JSON.stringify(attrs)}\n${attrs.format === 'react' ? 'export default function App() { return <p>hi</p>; }' : '<p>hi</p>'}\n\`\`\``;

beforeEach(() => {
  __resetModulePermissions();
  state.pages = new Map([['AI/第一周.md', { title: '第一周' }], ['别的/重名.md', { title: '重名' }]]);
  state.tree = [{ relPath: 'AI' }, { relPath: 'AI/单元' }, { relPath: 'AI/第一周.md' }];
  for (const fn of Object.values(mocks)) fn.mockClear();
});

describe('files.createFolder', () => {
  it('在主题里建文件夹，刷新文件树与索引，回相对主题的路径；中间的文件夹交给建目录那一步', async () => {
    const call = createModuleCaller({ ask: async () => true });
    await expect(call(ctx(), 'files.createFolder', { path: '单元/第二周/' })).resolves.toEqual({ path: '单元/第二周' });
    expect(mocks.makeFolder).toHaveBeenCalledWith('/r', 'AI/单元', '第二周', { exact: true });
    expect(mocks.refreshTree).toHaveBeenCalled();
    expect(mocks.refreshIndex).toHaveBeenCalled();
  });

  it('已存在（大小写不敏感）报错不覆盖；越界、隐藏项、非法字符拒绝', async () => {
    const call = createModuleCaller({ ask: async () => true });
    await expect(call(ctx(), 'files.createFolder', { path: '单元' })).rejects.toThrow('单元');
    for (const path of ['../x', '/AI/x', '.data', 'a\\b', '', 'a:b', 3]) {
      await expect(call(ctx(), 'files.createFolder', { path })).rejects.toThrow();
    }
    expect(mocks.makeFolder).not.toHaveBeenCalled();
    expect(topicFolderRel('AI', 'x/y/')).toBe('AI/x/y');
    expect(topicFolderRel('AI', 'x/../y')).toBeNull();
  });

  it('reuse：已有同名文件夹就直接用，不报错也不重建', async () => {
    const call = createModuleCaller({ ask: async () => true });
    await expect(call(ctx(), 'files.createFolder', { path: '单元', reuse: true })).resolves.toEqual({ path: '单元', existed: true });
    expect(mocks.makeFolder).not.toHaveBeenCalled();
  });

  it('要声明 files 权限，只读页面里拒绝', async () => {
    const call = createModuleCaller({ ask: async () => true });
    await expect(call(ctx({ permissions: ['data'] }), 'files.createFolder', { path: 'x' })).rejects.toThrow(/files/);
    await expect(call(ctx({ readOnly: true }), 'files.createFolder', { path: 'x' })).rejects.toThrow();
    expect(mocks.makeFolder).not.toHaveBeenCalled();
  });
});

describe('files.createPage', () => {
  it('补 .md、页头同左栏新建、正文接在后面，刷新后回相对主题的路径', async () => {
    const call = createModuleCaller({ ask: async () => true });
    await expect(call(ctx(), 'files.createPage', { path: '单元/第二周', markdown: '## 目标\n\n读完第二章' }))
      .resolves.toEqual({ path: '单元/第二周.md' });
    expect(mocks.ensureDir).toHaveBeenCalledWith('/r', 'AI/单元');
    expect(mocks.createFile).toHaveBeenCalledWith('/r', 'AI/单元/第二周.md', '---\ncreated_at: 2026-12-01\n---\n\n## 目标\n\n读完第二章\n');
    expect(mocks.refreshTree).toHaveBeenCalled();
    expect(mocks.refreshIndex).toHaveBeenCalled();
  });

  it('同路径已存在、别的主题里有同名页都报错，不写盘', async () => {
    const call = createModuleCaller({ ask: async () => true });
    await expect(call(ctx(), 'files.createPage', { path: '第一周.md', markdown: '' })).rejects.toThrow('第一周.md');
    await expect(call(ctx(), 'files.createPage', { path: '重名', markdown: '' })).rejects.toThrow('重名.md');
    expect(mocks.createFile).not.toHaveBeenCalled();
  });

  it('「去学习」建的单元页（core 的 buildUnitPageMarkdown）过得了模块检查', async () => {
    const { buildUnitPageMarkdown } = await import('@reading/core/planUnitPage');
    const md = buildUnitPageMarkdown({ id: 'u3', title: 'x', hours: 2, materials: [{ title: 'Doc', url: 'https://d' }] });
    expect(await moduleMarkdownProblem(md)).toBeNull();
    expect(await moduleMarkdownProblem(buildUnitPageMarkdown({ id: 'u3', title: 'x' }, 'en'))).toBeNull();
  });

  it('unique：名字被占（同路径或别处同名页）就在后面加「 2」「 3」，回实际的路径', async () => {
    const call = createModuleCaller({ ask: async () => true });
    state.pages.set('别的/重名 2.md', { title: '重名 2' });
    await expect(call(ctx(), 'files.createPage', { path: '单元/重名', markdown: '', unique: true })).resolves.toEqual({ path: '单元/重名 3.md' });
    await expect(call(ctx(), 'files.createPage', { path: '第一周', markdown: '', unique: true })).resolves.toEqual({ path: '第一周 2.md' });
    expect(mocks.createFile).toHaveBeenCalledWith('/r', 'AI/单元/重名 3.md', expect.any(String));
  });

  it('路径不对、内容不是文字、模块代码块坏了都拒绝', async () => {
    const call = createModuleCaller({ ask: async () => true });
    await expect(call(ctx(), 'files.createPage', { path: '../x', markdown: '' })).rejects.toThrow();
    await expect(call(ctx(), 'files.createPage', { path: 'x', markdown: 3 })).rejects.toThrow();
    await expect(call(ctx(), 'files.createPage', { path: 'x', markdown: '```reading-module {bad json\n<p></p>\n```' }))
      .rejects.toThrow();
    await expect(call(ctx(), 'files.createPage', { path: 'x', markdown: '```reading-module {"version":1}\n<p></p>' }))
      .rejects.toThrow();
    expect(mocks.createFile).not.toHaveBeenCalled();
  });

  it('模块检查：好的过，属性不合法、编译不过的报出模块标题', async () => {
    expect(await moduleMarkdownProblem(`前言\n\n${fence({ version: 1, title: '好', format: 'react' })}\n`)).toBeNull();
    expect(await moduleMarkdownProblem(fence({ version: 1, title: '坏 id', id: 'Bad Id' }))).toContain('坏 id');
    expect(await moduleMarkdownProblem(fence({ version: 1, title: '多键', foo: 1 }))).toContain('foo');
    const broken = '```reading-module {"version":1,"title":"语法","format":"react"}\nexport default function App( { return 1 }\n```';
    expect(await moduleMarkdownProblem(broken)).toContain('语法');
  });
});
