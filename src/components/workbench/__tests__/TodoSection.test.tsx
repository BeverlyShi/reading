/**
 * TodoSection.test.tsx — 工作台首页待办栏：添加（组字回车、空白）、开始研究（弹窗补简介新建 / 同名 / 名字不合法）、
 * 关联已有主题弹层、主题标签、已完成折叠、删除撤销、各状态的空态。
 *
 * todoStore 用真的，磁盘（wikiService）换成内存文件；索引 store 换成一个能 refresh 的小 store，
 * refresh 时用真的 buildWikiIndex 重建；新建主题只把空主题文件落进内存盘。
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useTodoStore, __resetTodoStore } from '@/stores/todoStore';
import { TODO_DONE_OPEN_KEY, TodoSection, formatDoneDate, topicTitleFromTodo } from '../TodoSection';

const fs = vi.hoisted(() => ({
  files: new Map<string, string>(),
  readBroken: false,
}));
const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
const createTopicFile = vi.hoisted(() => vi.fn(async (_root: string, title: string, status: string) => {
  const rel = `questions/${title}.md`;
  fs.files.set(rel, `---\nstatus: ${status}\nbook_ids: []\n---\n\n`);
  return rel;
}));

vi.mock('sonner', () => ({ toast }));
vi.mock('@/services/wiki/wikiService', () => ({
  listTree: async () => [...fs.files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
  readFile: async (_root: string, rel: string) => {
    const text = fs.files.get(rel);
    if (text === undefined || (fs.readBroken && rel === '待办.md')) throw new Error(`读取 ${rel} 失败`);
    return text;
  },
  writeFile: vi.fn(async (_root: string, rel: string, content: string) => { fs.files.set(rel, content); }),
  createFile: vi.fn(async (_root: string, rel: string, content: string) => {
    if (fs.files.has(rel)) throw new Error(`${rel} 已存在`);
    fs.files.set(rel, content);
  }),
  deleteFile: vi.fn(async (_root: string, rel: string) => { fs.files.delete(rel); }),
}));
vi.mock('@/services/topics/createTopic', async importOriginal => ({
  ...await importOriginal<typeof import('@/services/topics/createTopic')>(),
  createTopicFile,
}));
vi.mock('@/stores/wikiStore', async () => {
  const { create } = await import('zustand');
  return {
    useWikiStore: create(() => ({ root: '/wiki', refreshTree: async () => {}, chooseRoot: vi.fn(async () => {}) })),
  };
});
vi.mock('@/stores/wikiIndexStore', async () => {
  const { create } = await import('zustand');
  const { buildWikiIndex, emptyWikiIndex } = await import('@/services/wiki/wikiIndex');
  const useWikiIndexStore = create(() => ({
    index: emptyWikiIndex(),
    refresh: async () => {
      const files = new Map([...fs.files].filter(([rel]) => rel !== '待办.md'));
      const index = await buildWikiIndex({
        listTree: async () => [...files.keys()].map(relPath => ({ relPath, name: relPath.split('/').pop()!, isDir: false, mtimeMs: 1 })),
        readFile: async rel => files.get(rel)!,
      });
      useWikiIndexStore.setState({ index });
    },
  }));
  return { useWikiIndexStore };
});

const { useWikiIndexStore } = await import('@/stores/wikiIndexStore');
const wikiService = await import('@/services/wiki/wikiService');

const head = (status: string) => `---\nstatus: ${status}\nbook_ids: []\n---\n\n`;
const onOpenTopic = vi.fn();
const todoFile = () => fs.files.get('待办.md');
const section = () => within(screen.getByRole('region', { name: '待办' }));
const input = () => screen.getByRole('textbox', { name: '新待办' });

/** 盘面 → 索引 → 待办，按 App 里的顺序就位后再渲染 */
async function mount(files: Record<string, string>) {
  fs.files = new Map(Object.entries(files));
  await act(async () => {
    await useWikiIndexStore.getState().refresh();
    useTodoStore.getState().setRoot('/wiki');
    await useTodoStore.getState().reload();
  });
  return render(<TodoSection onOpenTopic={onOpenTopic} />);
}

/** 取最近一次 toast 的撤销按钮并点下 */
async function clickUndo() {
  const [, options] = toast.mock.calls[toast.mock.calls.length - 1] as unknown as [string, { action: { onClick: () => void } }];
  await act(async () => { options.action.onClick(); });
}

async function openMenu(text: string) {
  fireEvent.click(screen.getByRole('button', { name: `更多操作：${text}` }));
  return await screen.findByRole('menu');
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  fs.readBroken = false;
  __resetTodoStore();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 9, 6, 10, 0));
});
afterEach(() => { vi.useRealTimers(); });

describe('纯函数', () => {
  it('主题名去掉开头的「研究」；去完为空用原文', () => {
    expect(topicTitleFromTodo('研究 AI 生物医药')).toBe('AI 生物医药');
    expect(topicTitleFromTodo('研究KV cache')).toBe('KV cache');
    expect(topicTitleFromTodo('研究')).toBe('研究');
    expect(topicTitleFromTodo('对比两家的研究')).toBe('对比两家的研究');
  });

  it('完成日期显示成 M月D日', () => {
    expect(formatDoneDate('2026-10-02')).toBe('10月2日');
    expect(formatDoneDate('2026-09-30')).toBe('9月30日');
  });
});

describe('各状态', () => {
  it('没设根：先选择 wiki 目录，不能添加', () => {
    render(<TodoSection onOpenTopic={onOpenTopic} />);
    expect(section().getByText('先选择 wiki 目录')).toBeInTheDocument();
    expect(section().queryByRole('textbox')).toBeNull();
  });

  it('读失败：报错 + 重试，不可编辑', async () => {
    fs.readBroken = true;
    await mount({ '待办.md': '- [ ] 甲\n' });
    expect(section().getByRole('alert')).toHaveTextContent('待办读取失败');
    expect(section().queryByRole('textbox')).toBeNull();
    fs.readBroken = false;
    fireEvent.click(section().getByRole('button', { name: '重试' }));
    expect(await section().findByText('甲')).toBeInTheDocument();
  });

  it('文件不存在：出空态文案', async () => {
    await mount({});
    expect(section().getByText('写下接下来想做的事，回车添加。')).toBeInTheDocument();
    expect(input()).toHaveAttribute('placeholder', '比如：研究 AI 生物医药');
  });
});

describe('添加', () => {
  it('回车添加到最前；组字中的回车与空白不提交', async () => {
    await mount({ '待办.md': '- [ ] 旧的一条\n' });
    fireEvent.change(input(), { target: { value: '写周报' } });
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true });
    expect(input()).toHaveValue('写周报');

    fireEvent.keyDown(input(), { key: 'Enter' });
    await waitFor(() => expect(todoFile()).toBe('- [ ] 写周报\n- [ ] 旧的一条\n'));
    expect(input()).toHaveValue('');

    fireEvent.change(input(), { target: { value: '   ' } });
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(within(screen.getByRole('list', { name: '未完成' })).getAllByRole('listitem')).toHaveLength(2);
  });
});

describe('开始研究', () => {
  it('打开新建弹窗预填待办文字，写好简介后新建待研究主题并关联；撤销 = 待办复原 + 删掉刚建的主题', async () => {
    await mount({ '待办.md': '- [ ] 研究 AI 生物医药\n' });
    fireEvent.click(section().getByRole('button', { name: '开始研究' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('textbox', { name: '主题名称' })).toHaveValue('AI 生物医药');
    expect(within(dialog).getByRole('button', { name: '创建' })).toBeDisabled();
    fireEvent.change(within(dialog).getByRole('textbox', { name: '主题简介' }), { target: { value: 'AI 怎么改变新药研发' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }));

    await waitFor(() => expect(todoFile()).toBe('- [ ] 研究 AI 生物医药 [[AI 生物医药]]\n'));
    expect(createTopicFile).toHaveBeenCalledWith('/wiki', 'AI 生物医药', '未解答', [], { intro: 'AI 怎么改变新药研发' });
    expect(toast).toHaveBeenCalledWith('已新建主题「AI 生物医药」并关联到这条待办', expect.objectContaining({ action: expect.anything() }));
    const chip = await section().findByRole('button', { name: /^待研究/ });
    expect(chip).toHaveTextContent('待研究·AI 生物医药');
    fireEvent.click(chip);
    expect(onOpenTopic).toHaveBeenCalledWith('questions/AI 生物医药.md');

    await clickUndo();
    await waitFor(() => expect(todoFile()).toBe('- [ ] 研究 AI 生物医药\n'));
    expect(wikiService.deleteFile).toHaveBeenCalledWith('/wiki', 'questions/AI 生物医药.md');
    expect(fs.files.has('questions/AI 生物医药.md')).toBe(false);
  });

  it('同名主题已存在：直接关联，不新建', async () => {
    await mount({ '待办.md': '- [ ] 研究 kv cache\n', 'questions/KV cache.md': head('部分回答') });
    fireEvent.click(section().getByRole('button', { name: '开始研究' }));
    await waitFor(() => expect(todoFile()).toBe('- [ ] 研究 kv cache [[KV cache]]\n'));
    expect(createTopicFile).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('已关联到现有主题「KV cache」', expect.anything());
  });

  it('名字不能当文件名：打开新建主题弹窗预填，改好后新建并关联', async () => {
    await mount({ '待办.md': '- [ ] 研究 A/B 测试\n' });
    fireEvent.click(section().getByRole('button', { name: '开始研究' }));
    const dialog = await screen.findByRole('dialog');
    const title = within(dialog).getByRole('textbox', { name: '主题名称' });
    expect(title).toHaveValue('A/B 测试');
    expect(createTopicFile).not.toHaveBeenCalled();

    fireEvent.change(title, { target: { value: 'AB 测试' } });
    fireEvent.change(within(dialog).getByRole('textbox', { name: '主题简介' }), { target: { value: '怎么做 AB 测试' } });
    fireEvent.click(within(dialog).getByRole('button', { name: '创建' }));
    await waitFor(() => expect(todoFile()).toBe('- [ ] 研究 A/B 测试 [[AB 测试]]\n'));
    expect(createTopicFile).toHaveBeenCalledWith('/wiki', 'AB 测试', '未解答', [], { intro: '怎么做 AB 测试' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('⋯ 菜单', () => {
  it('关联到已有主题：按状态分组，搜索后回车关联', async () => {
    await mount({
      '待办.md': '- [ ] 读论文第 3 节\n',
      'questions/什么是KV cache.md': head('部分回答'),
      'questions/推理服务器的 KV 复用.md': head('已回答'),
      'questions/别的主题.md': head('未解答'),
    });
    const menu = await openMenu('读论文第 3 节');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '关联到已有主题…' }));
    const dialog = await screen.findByRole('dialog', { name: '关联到已有主题' });
    for (const heading of ['研究中', '待研究', '阶段完成']) expect(within(dialog).getByText(heading)).toBeInTheDocument();
    expect(within(dialog).getAllByRole('option').map(option => option.textContent?.replace('↵ 关联', '')))
      .toEqual(['什么是KV cache', '别的主题', '推理服务器的 KV 复用']);

    const search = within(dialog).getByRole('textbox', { name: '搜索主题' });
    fireEvent.change(search, { target: { value: 'kv' } });
    expect(within(dialog).getAllByRole('option')).toHaveLength(2);
    fireEvent.keyDown(search, { key: 'ArrowDown' });
    fireEvent.keyDown(search, { key: 'Enter' });

    await waitFor(() => expect(todoFile()).toBe('- [ ] 读论文第 3 节 [[推理服务器的 KV 复用]]\n'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await section().findByRole('button', { name: /推理服务器的 KV 复用/ })).toHaveTextContent('阶段完成');
  });

  it('删除带撤销', async () => {
    await mount({ '待办.md': '- [ ] 甲\n- [ ] 乙\n' });
    const menu = await openMenu('甲');
    fireEvent.click(within(menu).getByRole('menuitem', { name: '删除' }));
    await waitFor(() => expect(todoFile()).toBe('- [ ] 乙\n'));
    expect(toast).toHaveBeenCalledWith('已删除待办「甲」', expect.anything());
    await clickUndo();
    await waitFor(() => expect(todoFile()).toBe('- [ ] 甲\n- [ ] 乙\n'));
    expect(section().getByText('甲')).toBeInTheDocument();
  });

  it('撤销时已有新改动：不盖，提示无法撤销', async () => {
    await mount({ '待办.md': '- [ ] 甲\n- [ ] 乙\n' });
    fireEvent.click(within(await openMenu('甲')).getByRole('menuitem', { name: '删除' }));
    await waitFor(() => expect(todoFile()).toBe('- [ ] 乙\n'));
    fs.files.set('待办.md', '- [ ] 乙\n- [ ] 外部加的\n');
    await clickUndo();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('已有新改动，无法撤销'));
    expect(todoFile()).toBe('- [ ] 乙\n- [ ] 外部加的\n');
  });

  it('主题已删除：灰标签，菜单里解除关联', async () => {
    await mount({ '待办.md': '- [ ] 甲 [[不在了]]\n' });
    expect(section().getByText('主题已删除')).toBeInTheDocument();
    expect(section().queryByRole('button', { name: '开始研究' })).toBeNull();
    const menu = await openMenu('甲');
    expect(within(menu).queryByRole('menuitem', { name: '关联到已有主题…' })).toBeNull();
    fireEvent.click(within(menu).getByRole('menuitem', { name: '解除关联' }));
    await waitFor(() => expect(todoFile()).toBe('- [ ] 甲\n'));
  });
});

describe('完成与已完成折叠', () => {
  it('勾上进已完成（手动完成 · 今天），随主题完成照写；折叠状态记住', async () => {
    await mount({ '待办.md': '- [ ] 甲\n- [x] 乙 [[某主题]] ✅ 2026-10-02 #随主题\n' });
    fireEvent.click(section().getByRole('button', { name: '标记完成：甲' }));
    await waitFor(() => expect(todoFile()).toBe('- [x] 甲 ✅ 2026-10-06\n- [x] 乙 [[某主题]] ✅ 2026-10-02 #随主题\n'));

    const done = within(screen.getByRole('list', { name: '已完成' }));
    expect(done.getAllByRole('listitem').map(li => li.textContent)).toEqual(['甲手动完成 · 10月6日', '乙随主题完成 · 10月2日']);
    expect(section().getByRole('button', { name: '已完成' })).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(section().getByRole('button', { name: '已完成' }));
    expect(screen.queryByRole('list', { name: '已完成' })).toBeNull();
    expect(localStorage.getItem(TODO_DONE_OPEN_KEY)).toBe('false');
  });

  it('折叠状态从 localStorage 读；取消完成回到未完成', async () => {
    localStorage.setItem(TODO_DONE_OPEN_KEY, 'false');
    await mount({ '待办.md': '- [x] 甲 ✅ 2026-09-30\n' });
    expect(screen.queryByRole('list', { name: '已完成' })).toBeNull();
    fireEvent.click(section().getByRole('button', { name: '已完成' }));
    fireEvent.click(section().getByRole('button', { name: '取消完成：甲' }));
    await waitFor(() => expect(todoFile()).toBe('- [ ] 甲\n'));
    expect(section().getByRole('button', { name: '标记完成：甲' })).toBeInTheDocument();
  });
});
