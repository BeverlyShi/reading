/**
 * 内置应用那一套（extensions/apps.ts）：deferred 注册、在场自动加工具、不在场拦下、open_app 的三种回答、删除先问。
 * 扩展逻辑用假的 Pi 接口测；工具白名单的写法（通配不开局声明）真建一个 Pi 会话核对。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import type { McpToolDeps } from '@reading/core/tools';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { createWenjiAgent } from '../agent.js';
import { APP_TOOL_NAMES, appsExtension, type AppConfirmAnswer, type AppScene } from '../extensions/apps.js';
import { formatUserContext } from '../extensions/userContext.js';
import { systemPrompt } from '../prompt.js';

type Handler = (event: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<unknown>;
interface FakeTool {
  name: string;
  exposure?: string;
  namespace?: { name: string };
  annotations?: { destructiveHint?: boolean };
  execute: (id: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<{ content: { text: string }[]; details: unknown }>;
}

function fakePi(initialActive: string[] = []) {
  const tools = new Map<string, FakeTool>();
  const handlers = new Map<string, Handler[]>();
  let active = [...initialActive];
  const setActive = vi.fn((names: string[]) => { active = [...names]; });
  const api = {
    registerTool: (tool: FakeTool) => {
      tools.set(tool.name, tool);
      if (!tool.exposure || tool.exposure === 'direct') active.push(tool.name);
    },
    on: (name: string, handler: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler]),
    getActiveTools: () => [...active],
    setActiveTools: setActive,
  };
  return {
    api: api as unknown as ExtensionAPI,
    tools,
    active: () => active,
    setActive,
    emit: async (name: string, event: Record<string, unknown>) => {
      let last: unknown;
      for (const handler of handlers.get(name) ?? []) last = await handler({ type: name, ...event }, { signal: undefined });
      return last;
    },
  };
}

function setup(opts: { scene?: AppScene | null; answers?: AppConfirmAnswer[] } = {}) {
  let scene: AppScene | null = opts.scene === undefined ? { currentPage: 'a.md', page: [], dock: [] } : opts.scene;
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const ports = {
    isAppRunning: async () => scene !== null,
    callApp: vi.fn(async (tool: string, args: Record<string, unknown>): Promise<unknown> => {
      calls.push({ tool, args });
      if (tool === 'app_scene') return scene;
      if (tool === 'open_app') {
        scene = { ...scene!, dock: [...scene!.dock, String(args.app)] };
        return { ok: true };
      }
      if (tool === 'app_tool_label') return { label: '买牛奶' };
      if (tool === 'app_tool') return { notes: [] };
      throw new Error(`unexpected ${tool}`);
    }),
  };
  const answers = [...(opts.answers ?? [])];
  const confirm = vi.fn(async () => answers.shift() ?? false);
  const pi = fakePi(['read', 'edit_page']);
  void appsExtension({ ports, lang: 'zh', confirm })(pi.api);
  return { pi, ports, confirm, calls, setScene: (next: AppScene | null) => { scene = next; } };
}

const tool = (pi: ReturnType<typeof fakePi>, name: string) => pi.tools.get(name)!;

describe('注册', () => {
  it('应用的工具注册成 deferred（带命名空间），find_app / open_app 一开始就声明', () => {
    const { pi } = setup();
    for (const name of APP_TOOL_NAMES) {
      expect(tool(pi, name).exposure).toBe('deferred');
      expect(tool(pi, name).namespace?.name).toBe('notes');
    }
    expect(tool(pi, 'notes_delete').annotations?.destructiveHint).toBe(true);
    expect(pi.active()).toEqual(['read', 'edit_page', 'find_app', 'open_app']);
  });
});

describe('每轮发问前：在场应用的工具自动加上', () => {
  it('页面里放着便签 → 加上便签四件，只加不减', async () => {
    const { pi } = setup({ scene: { currentPage: 'a.md', page: ['notes'], dock: [] } });
    await pi.emit('before_agent_start', {});
    expect(pi.active()).toEqual(['read', 'edit_page', 'find_app', 'open_app', ...APP_TOOL_NAMES]);
    // 再来一轮不重复加
    pi.setActive.mockClear();
    await pi.emit('before_agent_start', {});
    expect(pi.setActive).not.toHaveBeenCalled();
  });

  it('右侧面板开着（不是当前标签也算）同样加上', async () => {
    const { pi } = setup({ scene: { currentPage: null, page: [], dock: ['notes'] } });
    await pi.emit('before_agent_start', {});
    expect(pi.active()).toContain('notes_add');
  });

  it('不在场、app 没开都不加', async () => {
    const a = setup();
    await a.pi.emit('before_agent_start', {});
    expect(a.pi.setActive).not.toHaveBeenCalled();
    const b = setup({ scene: null });
    await b.pi.emit('before_agent_start', {});
    expect(b.pi.setActive).not.toHaveBeenCalled();
  });
});

describe('应用的工具只在在场时执行', () => {
  it('不在场拦下，让模型先 open_app', async () => {
    const { pi } = setup();
    expect(await pi.emit('tool_call', { toolName: 'notes_list', input: {} }))
      .toEqual({ block: true, reason: '便签不在场：先用 open_app 打开' });
  });

  it('在场放行，执行转给 app 的 app_tool', async () => {
    const { pi, calls } = setup({ scene: { currentPage: 'a.md', page: ['notes'], dock: [] } });
    expect(await pi.emit('tool_call', { toolName: 'notes_list', input: {} })).toBeUndefined();
    const res = await tool(pi, 'notes_list').execute('t1', { page: 'all' });
    expect(calls.at(-1)).toEqual({ tool: 'app_tool', args: { app: 'notes', tool: 'notes_list', args: { page: 'all' } } });
    expect(res.content[0].text).toBe('{"notes":[]}');
  });

  it('app 回 { error } 时当失败的工具结果', async () => {
    const { pi, ports } = setup({ scene: { currentPage: 'a.md', page: ['notes'], dock: [] } });
    ports.callApp.mockResolvedValueOnce({ error: '没有这条便签' });
    await expect(tool(pi, 'notes_update').execute('t1', { id: 'x', text: 'y' })).rejects.toThrow('没有这条便签');
  });

  it('别的工具不管', async () => {
    const { pi } = setup();
    expect(await pi.emit('tool_call', { toolName: 'edit_page', input: {} })).toBeUndefined();
  });
});

describe('删除先问用户', () => {
  const scene: AppScene = { currentPage: 'a.md', page: ['notes'], dock: [] };

  it('问的那句话带上便签开头几个字；拒绝就拦下', async () => {
    const { pi, confirm } = setup({ scene, answers: [false] });
    const res = await pi.emit('tool_call', { toolName: 'notes_delete', input: { id: 'n1' } });
    expect(confirm).toHaveBeenCalledWith('助手要删除便签：买牛奶', undefined);
    expect(res).toMatchObject({ block: true });
  });

  it('「本次对话都允许」按工具记住，之后不再问；只读、新增不问', async () => {
    const { pi, confirm } = setup({ scene, answers: ['session'] });
    expect(await pi.emit('tool_call', { toolName: 'notes_delete', input: { id: 'n1' } })).toBeUndefined();
    expect(await pi.emit('tool_call', { toolName: 'notes_delete', input: { id: 'n2' } })).toBeUndefined();
    expect(await pi.emit('tool_call', { toolName: 'notes_add', input: { text: 'x' } })).toBeUndefined();
    expect(confirm).toHaveBeenCalledTimes(1);
  });
});

describe('open_app', () => {
  it('已经在场：不问用户，只把工具加上', async () => {
    const { pi, confirm, calls } = setup({ scene: { currentPage: 'a.md', page: ['notes'], dock: [] } });
    const res = await tool(pi, 'open_app').execute('t1', { app: 'notes' });
    expect(confirm).not.toHaveBeenCalled();
    expect(calls.some(call => call.tool === 'open_app')).toBe(false);
    expect(pi.active()).toContain('notes_delete');
    expect(res.content[0].text).toContain('已经在场');
  });

  it('允许：问一句、打开、加工具', async () => {
    const { pi, confirm, calls } = setup({ answers: [true] });
    const res = await tool(pi, 'open_app').execute('t1', { app: '便签' });
    expect(confirm).toHaveBeenCalledWith('助手要在右侧打开「便签」', undefined);
    expect(calls).toContainEqual({ tool: 'open_app', args: { app: 'notes' } });
    expect(pi.active()).toContain('notes_list');
    expect(res.content[0].text).toContain('已在右侧打开「便签」');
  });

  it('拒绝：不打开、不加工具，回一句用户拒绝（不是报错）', async () => {
    const { pi, calls } = setup({ answers: [false] });
    const res = await tool(pi, 'open_app').execute('t1', { app: 'notes' });
    expect(calls.some(call => call.tool === 'open_app')).toBe(false);
    expect(pi.active()).not.toContain('notes_list');
    expect(res.content[0].text).toContain('用户拒绝打开「便签」');
  });

  it('本次对话都允许：这个应用之后再开不问', async () => {
    const { pi, confirm, setScene } = setup({ answers: ['session'] });
    await tool(pi, 'open_app').execute('t1', { app: 'notes' });
    setScene({ currentPage: 'a.md', page: [], dock: [] });
    const res = await tool(pi, 'open_app').execute('t2', { app: 'notes' });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(res.content[0].text).toContain('已在右侧打开');
  });

  it('没有这个应用 → 报错并列出内置应用', async () => {
    const { pi } = setup();
    await expect(tool(pi, 'open_app').execute('t1', { app: 'calendar' })).rejects.toThrow(/notes（便签）/);
  });
});

describe('find_app', () => {
  it('找到便签：回 id / 名字 / 说明 / 是否在场，并加载整个应用的工具', async () => {
    const { pi } = setup();
    const res = await tool(pi, 'find_app').execute('t1', { query: '记一下' });
    const body = JSON.parse(res.content[0].text) as { apps: { id: string; in_scene: boolean }[]; note: string };
    expect(body.apps).toEqual([expect.objectContaining({ id: 'notes', name: '便签', in_scene: false })]);
    expect(body.note).toContain('open_app');
    expect(pi.active()).toEqual(expect.arrayContaining(APP_TOOL_NAMES as string[]));
  });

  it('找不到：不加工具', async () => {
    const { pi } = setup();
    const res = await tool(pi, 'find_app').execute('t1', { query: '天气预报' });
    expect(res.content[0].text).toContain('没找到合适的应用');
    expect(pi.setActive).not.toHaveBeenCalled();
  });
});

describe('提示词与每轮那一行', () => {
  const now = new Date('2026-11-01T08:00:00');

  it('系统提示词：对话里带固定的「应用」一节（列目录 + 规则），没有应用时不带', () => {
    const on = systemPrompt('zh', now, undefined, true);
    expect(on).toContain('## 应用');
    expect(on).toContain('- notes（便签）：');
    expect(on).toContain('不在场先 find_app（不确定是哪个）或 open_app（确定是哪个）；open_app 会先问用户');
    expect(systemPrompt('zh', now)).not.toContain('## 应用');
    expect(systemPrompt('en', now, undefined, true)).toContain('## Apps');
  });

  it('每轮那一行报在场应用：在哪儿', () => {
    expect(formatUserContext({ app_running: true, apps: { page: ['notes'], dock: ['notes'] } }, 'zh'))
      .toBe('[用户此刻在 app 里的位置，仅供参考，用户问的不一定和它有关] 在场应用：便签（本页、右侧）');
    expect(formatUserContext({ app_running: true, apps: { page: [], dock: ['notes'] } }, 'en'))
      .toContain('apps in scene: Notes (side panel)');
    expect(formatUserContext({ app_running: true, apps: { page: [], dock: [] } }, 'zh')).toBeNull();
  });
});

describe('真建 Pi 会话：白名单写法', () => {
  const base = mkdtempSync(join(tmpdir(), 'wenji-apps-'));
  const wiki = join(base, 'wiki');
  mkdirSync(wiki, { recursive: true });
  mkdirSync(join(base, 'data'), { recursive: true });
  writeFileSync(join(wiki, 'a.md'), '# A');
  const ports = {
    deps: { uiLanguage: async () => 'zh' } as unknown as McpToolDeps,
    isAppRunning: async () => false,
    callApp: async () => { throw new Error('app 没开'); },
  };
  const opened: Array<{ dispose(): void }> = [];
  const make = async (mode?: 'background') => {
    const agent = await createWenjiAgent({ dataDir: join(base, 'data'), wikiRoot: wiki, apiKey: 'k', session: 'memory', ports, mode });
    opened.push(agent);
    return agent;
  };
  afterAll(() => {
    for (const a of opened) a.dispose();
    rmSync(base, { recursive: true, force: true });
  });

  it('对话：应用的工具注册了但不声明，加进声明后能用；提示词带应用一节', async () => {
    const agent = await make();
    const all = agent.session.getAllTools();
    for (const name of APP_TOOL_NAMES) expect(all.find(t => t.name === name)?.exposure).toBe('deferred');
    const active = agent.session.getActiveToolNames();
    expect(active).toEqual(expect.arrayContaining(['find_app', 'open_app']));
    for (const name of APP_TOOL_NAMES) expect(active).not.toContain(name);
    agent.session.setActiveToolsByName([...active, 'notes_list']);
    expect(agent.session.getActiveToolNames()).toContain('notes_list');
    expect(agent.session.systemPrompt).toContain('## 应用');
  });

  it('后台任务：应用的工具一件都不注册', async () => {
    const agent = await make('background');
    const names = agent.session.getAllTools().map(t => t.name);
    for (const name of [...APP_TOOL_NAMES, 'find_app', 'open_app']) expect(names).not.toContain(name);
    expect(agent.session.systemPrompt).not.toContain('## 应用');
  });
});
