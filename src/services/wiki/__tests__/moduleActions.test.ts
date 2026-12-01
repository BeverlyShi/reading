// @vitest-environment node
/**
 * moduleActions.test.ts — 模块调用 app 动作的拒绝规则、权限首次询问与本次会话拒绝、page.open 的路径口径（学习路线 · 批 0）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModuleCallContext } from '../moduleActions';

const state = vi.hoisted(() => ({ rels: new Set<string>() }));

vi.mock('@/stores/wikiIndexStore', () => ({
  useWikiIndexStore: { getState: () => ({ index: { byRel: { has: (rel: string) => state.rels.has(rel) } } }) },
}));
vi.mock('@/services/env', () => ({ isTauri: () => false }));
vi.mock('../topicData', () => ({
  isTopicDataValue: (value: unknown) => !!value && typeof value === 'object' && !Array.isArray(value),
  readTopicData: vi.fn(async () => ({ n: 1 })),
  writeTopicData: vi.fn(async () => {}),
}));

const { createModuleCaller, MODULE_ACTIONS, MODULE_CALL_LIMIT, MODULE_CALL_WINDOW_MS, topicPageRel } = await import('../moduleActions');
const { __resetModulePermissions, hasModuleGrant, moduleGrantKey } = await import('../modulePermissions');
const { readTopicData, writeTopicData } = await import('../topicData');
const { MODULE_ACTION_PERMISSIONS } = await import('@reading/core/wikiModuleSpec');

function ctx(patch: Partial<ModuleCallContext> = {}): ModuleCallContext {
  return {
    root: '/r', page: 'AI/路线.md', topic: 'AI', id: 'route', title: '学习路线',
    permissions: ['data'], readOnly: false, openPage: vi.fn(), ...patch,
  };
}

beforeEach(() => {
  __resetModulePermissions();
  state.rels = new Set(['AI/第一周.md', 'AI/笔记/读后感.md']);
  vi.mocked(readTopicData).mockClear();
  vi.mocked(writeTopicData).mockClear();
});

describe('拒绝规则', () => {
  it('未注册的动作', async () => {
    const call = createModuleCaller({ ask: async () => true });
    await expect(call(ctx(), 'shell.exec', {})).rejects.toThrow('shell.exec');
  });

  it('权限没声明：不问、不执行', async () => {
    const ask = vi.fn(async () => true);
    const call = createModuleCaller({ ask });
    await expect(call(ctx({ permissions: [] }), 'data.read', { name: 'plan' })).rejects.toThrow(/data/);
    expect(ask).not.toHaveBeenCalled();
    expect(readTopicData).not.toHaveBeenCalled();
  });

  it('页面不在主题里：要权限的动作和 page.open 都拒绝', async () => {
    const ask = vi.fn(async () => true);
    const call = createModuleCaller({ ask });
    await expect(call(ctx({ topic: null }), 'data.read', { name: 'plan' })).rejects.toThrow();
    await expect(call(ctx({ topic: null }), 'page.open', { path: '第一周.md' })).rejects.toThrow();
    expect(ask).not.toHaveBeenCalled();
  });

  it('同一模块同一动作 10 秒内超过 20 次就拒绝，过了窗口恢复；不同动作各算各的', async () => {
    let now = 0;
    const call = createModuleCaller({ ask: async () => true, now: () => now });
    for (let i = 0; i < MODULE_CALL_LIMIT; i++) await call(ctx(), 'data.read', { name: 'plan' });
    await expect(call(ctx(), 'data.read', { name: 'plan' })).rejects.toThrow();
    await expect(call(ctx(), 'page.open', { path: '第一周' })).resolves.toBeNull();
    now += MODULE_CALL_WINDOW_MS;
    await expect(call(ctx(), 'data.read', { name: 'plan' })).resolves.toEqual({ n: 1 });
  });

  it('只读页面里的写动作拒绝，读照常', async () => {
    const call = createModuleCaller({ ask: async () => true });
    await expect(call(ctx({ readOnly: true }), 'data.write', { name: 'plan', value: { n: 2 } })).rejects.toThrow();
    expect(writeTopicData).not.toHaveBeenCalled();
    await expect(call(ctx({ readOnly: true }), 'data.read', { name: 'plan' })).resolves.toEqual({ n: 1 });
  });

  it('参数不对：数据名、数据值', async () => {
    const call = createModuleCaller({ ask: async () => true });
    await expect(call(ctx(), 'data.read', { name: '../x' })).rejects.toThrow();
    await expect(call(ctx(), 'data.write', { name: 'plan', value: [1] })).rejects.toThrow();
    expect(writeTopicData).not.toHaveBeenCalled();
  });
});

describe('权限首次询问', () => {
  it('第一次问，允许后记住、不再问；并发的同一权限只问一次', async () => {
    const ask = vi.fn(async () => true);
    const call = createModuleCaller({ ask });
    await Promise.all([call(ctx(), 'data.read', { name: 'plan' }), call(ctx(), 'data.write', { name: 'plan', value: { n: 2 } })]);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ permission: 'data', title: '学习路线' }));
    expect(hasModuleGrant(moduleGrantKey('AI/路线.md', 'route', '学习路线'), 'data')).toBe(true);
    // 换一个调用器（iframe 重载）也不再问
    const again = vi.fn(async () => true);
    await createModuleCaller({ ask: again })(ctx(), 'data.read', { name: 'plan' });
    expect(again).not.toHaveBeenCalled();
    expect(writeTopicData).toHaveBeenCalledWith('/r', 'AI', 'plan', { n: 2 });
  });

  it('不允许：拒绝，本次会话同一模块同一权限不再问；别的模块照样问', async () => {
    const ask = vi.fn(async () => false);
    const call = createModuleCaller({ ask });
    await expect(call(ctx(), 'data.read', { name: 'plan' })).rejects.toThrow();
    await expect(createModuleCaller({ ask })(ctx(), 'data.read', { name: 'plan' })).rejects.toThrow();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(readTopicData).not.toHaveBeenCalled();
    await expect(call(ctx({ id: 'other' }), 'data.read', { name: 'plan' })).rejects.toThrow();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it('没有 id 的模块按标题记授权', () => {
    expect(moduleGrantKey('AI/路线.md', null, '计数器')).toBe('AI/路线.md#title:计数器');
    expect(moduleGrantKey('AI/路线.md', 'route', '计数器')).toBe('AI/路线.md#route');
  });
});

describe('page.open', () => {
  it('相对主题目录，补 .md，走传进来的打开函数；不问权限', async () => {
    const ask = vi.fn(async () => true);
    const openPage = vi.fn();
    const call = createModuleCaller({ ask });
    await call(ctx({ permissions: [], openPage }), 'page.open', { path: '笔记/读后感' });
    expect(openPage).toHaveBeenCalledWith('AI/笔记/读后感.md');
    expect(ask).not.toHaveBeenCalled();
  });

  it('越界、上跳、绝对路径、隐藏项、不存在的页都拒绝', async () => {
    const openPage = vi.fn();
    const call = createModuleCaller({ ask: async () => true });
    for (const path of ['../别的主题/x.md', '笔记/../../x.md', '/AI/第一周.md', './第一周.md', '.data/plan.json', 'a\\b.md', '', 3]) {
      await expect(call(ctx({ openPage }), 'page.open', { path })).rejects.toThrow();
    }
    await expect(call(ctx({ openPage }), 'page.open', { path: '没有这页.md' })).rejects.toThrow('没有这页.md');
    expect(openPage).not.toHaveBeenCalled();
    expect(topicPageRel('AI', '第一周.md')).toBe('AI/第一周.md');
    expect(topicPageRel('AI', 'x/../y')).toBeNull();
  });
});

describe('注册表', () => {
  it('动作名唯一；权限只用 files / data / assistant', () => {
    const names = MODULE_ACTIONS.map(action => action.name);
    expect(new Set(names).size).toBe(names.length);
    for (const action of MODULE_ACTIONS) expect([null, 'files', 'data', 'assistant']).toContain(action.permission);
  });

  it('动作与权限对得上 core 的 MODULE_ACTION_PERMISSIONS（单一事实源）', () => {
    for (const action of MODULE_ACTIONS) {
      expect(Object.keys(MODULE_ACTION_PERMISSIONS), action.name).toContain(action.name);
      expect(action.permission, action.name).toBe(MODULE_ACTION_PERMISSIONS[action.name]);
    }
    // assistant.run 由助手后台任务那一批接上；接上之前允许缺，接上之后上面那条就钉住它的权限
    const names = MODULE_ACTIONS.map(action => action.name);
    for (const name of Object.keys(MODULE_ACTION_PERMISSIONS)) {
      if (name !== 'assistant.run') expect(names).toContain(name);
    }
  });
});
