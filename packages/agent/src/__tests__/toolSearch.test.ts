/**
 * tool_search 与演示应用：两种用法、两种接法（真建 Pi 会话 + 脚本化的假模型）、会话重开恢复、新对话清空、
 * 应用清单进系统提示词；顺带钉住 Pi 自带的 tool_search / codemode / MCP 没被加载。
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createFauxCore, fauxAssistantMessage, fauxToolCall, getCurrentTools, type FauxResponseStep } from '@earendil-works/pi-ai';
import type { McpToolDeps } from '@reading/core/tools';
import { afterAll, describe, expect, it } from 'vitest';

import { createWenjiAgent, type WenjiAgent, type WenjiAgentOptions } from '../agent.js';
import { demoApp } from '../apps/demoApp.js';
import { defaultApps } from '../apps/registry.js';
import { runToolLoadEval } from '../toolLoadEval.js';
import { loadedFromBranch, toolLoadModeFrom, toolSearchTool } from '../tools/toolSearch.js';

const base = mkdtempSync(join(tmpdir(), 'wenji-toolsearch-'));
const dataDir = join(base, 'data');
const wiki = join(base, 'wiki');
mkdirSync(wiki, { recursive: true });
mkdirSync(dataDir, { recursive: true });

const ports = {
  deps: { uiLanguage: async () => 'zh' } as unknown as McpToolDeps,
  isAppRunning: async () => false,
  callApp: async () => {
    throw new Error('app 没开');
  },
};

const opened: WenjiAgent[] = [];
async function make(extra: Partial<WenjiAgentOptions> = {}) {
  const agent = await createWenjiAgent({
    dataDir, wikiRoot: wiki, apiKey: 'test-key', session: 'memory', ports, userContext: false,
    apps: [demoApp('zh')], ...extra,
  });
  opened.push(agent);
  return agent;
}

afterAll(() => {
  for (const a of opened) a.dispose();
  rmSync(base, { recursive: true, force: true });
});

function text(res: { content: unknown }): string {
  return (res.content as Array<{ text?: string }>).map(c => c.text ?? '').join('');
}

const CARD_ARGS = { title: '周报', color: 'red', size: 'large' };

/** 一轮：select 加载 → 调 demo_make_card → 收尾；第二次请求时记下模型看到的工具清单 */
function script(seen: { tools?: string[] }): FauxResponseStep[] {
  return [
    fauxAssistantMessage(fauxToolCall('tool_search', { query: 'select:demo_make_card' }), { stopReason: 'toolUse' }),
    context => {
      seen.tools = getCurrentTools(context.messages).map(t => t.name);
      return fauxAssistantMessage(fauxToolCall('demo_make_card', CARD_ARGS), { stopReason: 'toolUse' });
    },
    fauxAssistantMessage('做好了。'),
  ];
}

function useFaux(agent: WenjiAgent, steps: FauxResponseStep[]) {
  const core = createFauxCore({ provider: 'deepseek' });
  core.setResponses(steps);
  agent.session.agent.streamFunction = core.streamSimple;
}

function results(agent: WenjiAgent, name: string) {
  return agent.session.messages.filter(m => m.role === 'toolResult' && m.toolName === name) as Array<{ isError: boolean; content: unknown }>;
}

describe('tool_search 的两种用法', () => {
  const tool = toolSearchTool({ apps: [demoApp('zh')], lang: 'zh', mode: 'activate', load: () => {} });
  const run = (query: string) => tool.execute('t', { query }, undefined, undefined, undefined as never);

  it('app:<id> 列工具目录（名字 + 一句话）', async () => {
    const out = text(await run('app:demo'));
    expect(out).toContain('demo_status: 看演示应用的状态');
    expect(out).toContain('demo_make_card: 在演示应用里做一张卡片');
    await expect(run('app:photos')).rejects.toThrow(/没有应用「photos」。可用的应用 id：demo/);
  });

  it('select: 不认识的名字整次报错、一件不加载，并列出可用应用 id；写法不对也报错', async () => {
    const loaded: string[][] = [];
    const t = toolSearchTool({ apps: [demoApp('zh')], lang: 'zh', mode: 'activate', load: n => loaded.push(n) });
    await expect(t.execute('t', { query: 'select:demo_status,nope' }, undefined, undefined, undefined as never))
      .rejects.toThrow(/不认识的工具：nope.*可用的应用 id：demo/);
    expect(loaded).toEqual([]);
    const ok = await t.execute('t', { query: 'select: demo_status , demo_make_card' }, undefined, undefined, undefined as never);
    expect(loaded).toEqual([['demo_status', 'demo_make_card']]);
    expect(ok.details).toEqual({ loaded: ['demo_status', 'demo_make_card'] });
    await expect(run('找卡片')).rejects.toThrow(/query 只能是/);
  });

  it('接法由选项或 WENJI_TOOL_LOAD_MODE 定，默认 activate；演示应用只在 WENJI_FAKE_APP=1 时注册', () => {
    expect(toolLoadModeFrom(undefined)).toBe('activate');
    expect(toolLoadModeFrom('inline')).toBe('inline');
    expect(toolLoadModeFrom('xx')).toBe('activate');
    expect(defaultApps('zh', {})).toEqual([]);
    expect(defaultApps('zh', { WENJI_FAKE_APP: '1' }).map(a => a.id)).toEqual(['demo']);
  });
});

describe('会话里的 tool_search', () => {
  it('Pi 自带的 tool_search / codemode / MCP 都没加载：tool_search 是我们的，应用工具注册成 deferred、一开始不开', async () => {
    const agent = await make();
    const all = agent.session.getAllTools();
    expect(all.find(t => t.name === 'tool_search')?.sourceInfo.path).toBe('<sdk:tool_search>');
    expect(all.some(t => t.name === 'codemode' || t.name.startsWith('mcp__'))).toBe(false);
    expect(all.find(t => t.name === 'demo_make_card')?.exposure).toBe('deferred');
    expect(agent.tools).toContain('tool_search');
    expect(agent.session.getActiveToolNames()).not.toContain('demo_make_card');
    expect(agent.toolLoadMode).toBe('activate');
  });

  it('应用清单：有应用时系统提示词一个应用一句话，没有应用时这一节不出现', async () => {
    expect((await make()).session.systemPrompt).toContain('- 演示应用（demo）：测试按需加载工具用的假应用');
    const none = await make({ apps: [] });
    expect(none.session.systemPrompt).not.toContain('## 应用');
    expect(none.tools).toContain('tool_search');
  });

  it('activate：同一轮里加载后的下一次请求，工具清单里就有它，调用成功', async () => {
    const agent = await make({ toolLoadMode: 'activate' });
    const seen: { tools?: string[] } = {};
    useFaux(agent, script(seen));
    await agent.send('做一张红色大卡片，标题周报');
    expect(seen.tools).toContain('demo_make_card');
    expect(seen.tools).not.toContain('demo_status');
    const res = results(agent, 'demo_make_card');
    expect(res).toHaveLength(1);
    expect(res[0].isError).toBe(false);
    expect(text(res[0])).toBe('卡片做好了。');
  });

  it('inline：工具清单不变，完整定义（含参数 JSON Schema）在 tool_search 的结果里，按名字调用照样执行', async () => {
    const agent = await make({ toolLoadMode: 'inline' });
    const seen: { tools?: string[] } = {};
    useFaux(agent, script(seen));
    await agent.send('做一张红色大卡片，标题周报');
    expect(seen.tools).not.toContain('demo_make_card');
    expect(seen.tools).toContain('tool_search');
    const search = text(results(agent, 'tool_search')[0]);
    expect(search).toContain('"name": "demo_make_card"');
    expect(search).toContain('"enum"');
    const res = results(agent, 'demo_make_card');
    expect(res[0].isError).toBe(false);
  });

  it('没加载就调：Pi 回「not found」；参数不合 schema 时校验报错', async () => {
    const agent = await make();
    useFaux(agent, [
      fauxAssistantMessage(fauxToolCall('demo_status', {}), { stopReason: 'toolUse' }),
      fauxAssistantMessage(fauxToolCall('tool_search', { query: 'select:demo_make_card' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage(fauxToolCall('demo_make_card', { title: '周报', color: 'purple' }), { stopReason: 'toolUse' }),
      fauxAssistantMessage('好'),
    ]);
    await agent.send('试试');
    expect(text(results(agent, 'demo_status')[0])).toMatch(/not found/);
    expect(results(agent, 'demo_make_card')[0].isError).toBe(true);
  });

  it('会话从磁盘重开：照记录里 tool_search 的结果恢复已加载的工具；开新对话是空的', async () => {
    const first = await make({ session: 'new' });
    useFaux(first, script({}));
    await first.send('做一张卡片');
    const file = first.session.sessionFile!;
    expect(loadedFromBranch(first.session.sessionManager.getBranch())).toEqual(['demo_make_card']);
    first.dispose();

    const reopened = await make({ session: { open: file } });
    expect(reopened.session.getActiveToolNames()).toContain('demo_make_card');
    const seen: { tools?: string[] } = {};
    const core = createFauxCore({ provider: 'deepseek' });
    core.setResponses([
      context => {
        seen.tools = getCurrentTools(context.messages).map(t => t.name);
        return fauxAssistantMessage(fauxToolCall('demo_make_card', CARD_ARGS), { stopReason: 'toolUse' });
      },
      fauxAssistantMessage('又做了一张。'),
    ]);
    reopened.session.agent.streamFunction = core.streamSimple;
    await reopened.send('再做一张');
    expect(seen.tools).toContain('demo_make_card');
    expect(results(reopened, 'demo_make_card').every(r => !r.isError)).toBe(true);

    const fresh = await make({ session: 'new' });
    expect(fresh.session.getActiveToolNames()).not.toContain('demo_make_card');
  });
});

describe('实测脚本', () => {
  it('假模型跑通两种接法：记到调用、参数、缓存', async () => {
    const { records, summary } = await runToolLoadEval({ faux: true, repeats: 1 });
    expect(records).toHaveLength(8);
    expect(records.every(r => r.called && r.argsOk && r.loadedFirst && !r.error)).toBe(true);
    expect(summary.map(s => s.mode)).toEqual(['activate', 'inline']);
    expect(records[0].requests.some(q => q.afterLoad)).toBe(true);
  });
});
