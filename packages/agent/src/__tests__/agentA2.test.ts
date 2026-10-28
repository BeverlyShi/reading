/**
 * A2：会话库、提问、执行命令开关、后台模式、整理阈值。真建 Pi 会话，不发模型请求。
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { shouldCompact } from '@earendil-works/pi-coding-agent';
import type { McpToolDeps } from '@reading/core/tools';
import { afterAll, describe, expect, it } from 'vitest';

import { commandConfirmer, createWenjiAgent, type WenjiAgentOptions } from '../agent.js';
import { workspaceDir } from '../paths.js';
import type { WenjiEvent } from '../events.js';
import { deleteSession, listSessions, renameSession, sessionTitle } from '../sessions.js';
import { formatUserContext, userContextExtension } from '../extensions/userContext.js';

const base = mkdtempSync(join(tmpdir(), 'wenji-a2-'));
const dataDir = join(base, 'data');
const wiki = join(base, 'wiki');
mkdirSync(wiki, { recursive: true });
mkdirSync(dataDir, { recursive: true });
writeFileSync(join(wiki, 'a.md'), '# A');

const ports = {
  deps: { uiLanguage: async () => 'zh' } as unknown as McpToolDeps,
  isAppRunning: async () => false,
  callApp: async () => {
    throw new Error('app 没开');
  },
};

const opened: Array<{ dispose(): void }> = [];
async function make(extra: Partial<WenjiAgentOptions> = {}) {
  const agent = await createWenjiAgent({ dataDir, wikiRoot: wiki, apiKey: 'test-key', session: 'memory', ports, ...extra });
  opened.push(agent);
  return agent;
}

afterAll(() => {
  for (const a of opened) a.dispose();
  rmSync(base, { recursive: true, force: true });
});

describe('提问 ask_user', () => {
  it('对话里有这件工具；问题发成界面事件，answer 回来后工具拿到答案', async () => {
    const agent = await make();
    expect(agent.tools).toContain('ask_user');
    const events: WenjiEvent[] = [];
    agent.subscribe(e => {
      events.push(e);
      if (e.type === 'question') agent.answer(e.id, ['AI 生物医药']);
    });
    const tool = agent.session.agent.state.tools.find(t => t.name === 'ask_user')!;
    const res = await tool.execute('q1', { questions: [{ question: '写进哪个主题？', options: ['AI 生物医药', 'AI新闻'] }] });
    expect(events[0]).toMatchObject({ type: 'question', questions: [{ question: '写进哪个主题？' }] });
    expect(JSON.stringify(res.content)).toContain('AI 生物医药');
  });

  it('stop() 时没答的问题当作跳过', async () => {
    const agent = await make();
    const tool = agent.session.agent.state.tools.find(t => t.name === 'ask_user')!;
    const pending = tool.execute('q2', { questions: [{ question: '要覆盖吗？' }] });
    await agent.stop();
    expect(JSON.stringify((await pending).content)).toContain('用户没有回答');
  });

  it('没人能答（评测）或后台时没有这件工具', async () => {
    expect((await make({ interactive: false })).tools).not.toContain('ask_user');
    expect((await make({ mode: 'background' })).tools).not.toContain('ask_user');
  });
});

describe('执行命令开关', () => {
  it('默认关；打开后对话里有 bash，后台永远没有', async () => {
    expect((await make()).tools).not.toContain('bash');
    expect((await make({ allowBash: true })).tools).toContain('bash');
    expect((await make({ allowBash: true, mode: 'background' })).tools).not.toContain('bash');
  });

  it('打开后给 bash / write / edit，都关在工作区；fetch_url 对话里一直有', async () => {
    const off = await make();
    expect(off.tools).toContain('fetch_url');
    for (const name of ['write', 'edit']) expect(off.tools).not.toContain(name);

    const agent = await make({ allowBash: true });
    for (const name of ['bash', 'write', 'edit', 'fetch_url']) expect(agent.tools).toContain(name);
    const ws = realpathSync(workspaceDir(dataDir));
    const tool = (name: string) => agent.session.agent.state.tools.find(t => t.name === name)!;

    await tool('write').execute('w1', { path: 'job/hello.txt', content: 'hi' });
    expect(readFileSync(join(ws, 'job/hello.txt'), 'utf8')).toBe('hi');
    await expect(tool('write').execute('w2', { path: join(wiki, 'b.md'), content: 'x' })).rejects.toThrow(/只能在工作区里写文件/);
    expect(existsSync(join(wiki, 'b.md'))).toBe(false);

    const out = await tool('bash').execute('b1', { command: 'pwd && cat job/hello.txt' });
    const text = (out.content as Array<{ text?: string }>).map(c => c.text ?? '').join('');
    expect(text).toContain(ws);
    expect(text).toContain('hi');

    // 进度条刷新给模型时只留最后一次
    const bar = await tool('bash').execute('b2', { command: "printf '10%%\\r50%%\\r100%%\\ndone\\n'" });
    expect((bar.content as Array<{ text?: string }>).map(c => c.text ?? '').join('')).toMatch(/^100%\ndone/);

    expect((await make({ allowBash: true, mode: 'background' })).tools).not.toContain('write');
  });

  it('确认：选「本次对话都允许」后不再问；没套沙箱时这个选项不算数', async () => {
    const asked: string[] = [];
    const answers: Array<boolean | 'session'> = ['session'];
    const confirm = commandConfirmer(true, async c => { asked.push(c); return answers.shift() ?? false; });
    expect(await confirm('ls')).toBe(true);
    expect(await confirm('ffmpeg -i a.mp4 b.mp3')).toBe(true);
    expect(asked).toEqual(['ls']);

    const plain = commandConfirmer(false, async () => 'session');
    expect(await plain('ls')).toBe(false);
    const deny = commandConfirmer(true, async () => false);
    expect(await deny('rm -rf x')).toBe(false);
  });
});

describe('自动整理', () => {
  it('上下文过 10 万 token 才整理', async () => {
    for (const id of ['deepseek-flash', 'deepseek-v4-pro'] as const) {
      const agent = await make({ model: id });
      const model = agent.session.model!;
      const settings = agent.session.settingsManager.getCompactionSettings(model);
      expect(shouldCompact(99_000, model.contextWindow, settings)).toBe(false);
      expect(shouldCompact(101_000, model.contextWindow, settings)).toBe(true);
      expect(settings.keepRecentTokens).toBe(20_000);
    }
  });
});

describe('会话库', () => {
  it('标题：改过名用名字，没改过用第一句话', () => {
    expect(sessionTitle('我的会话', '你好')).toBe('我的会话');
    expect(sessionTitle(undefined, '  最近订阅\n有什么  ')).toBe('最近订阅 有什么');
    expect(sessionTitle(undefined, '')).toBe('新对话');
    expect(sessionTitle(undefined, '字'.repeat(50))).toBe(`${'字'.repeat(40)}…`);
  });

  it('落盘的会话能列出、改名、删除；会话目录外的文件拒绝', async () => {
    const agent = await make({ session: 'new' });
    const sm = agent.session.sessionManager;
    sm.appendMessage({ role: 'user', content: [{ type: 'text', text: '帮我看看最近的订阅' }], timestamp: Date.now() });
    sm.appendMessage({
      role: 'assistant', content: [{ type: 'text', text: '好的' }], api: 'openai-completions', provider: 'deepseek',
      model: 'deepseek-flash', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: 'stop', timestamp: Date.now(),
    } as never);
    const file = agent.session.sessionFile!;
    expect(existsSync(file)).toBe(true);

    let list = await listSessions(dataDir);
    expect(list.map(s => s.title)).toContain('帮我看看最近的订阅');

    await renameSession(file, '订阅巡检', dataDir);
    list = await listSessions(dataDir);
    expect(list.find(s => s.path === file)?.title).toBe('订阅巡检');

    await expect(deleteSession(join(wiki, 'a.md'), dataDir)).rejects.toThrow(/不是助手的会话文件/);
    await deleteSession(file, dataDir);
    expect(existsSync(file)).toBe(false);
  });
});

describe('「用户在哪」挂在 before_agent_start 上', () => {
  it('有现场时附一条不显示的消息，没有现场时不附', async () => {
    type Handler = () => Promise<unknown>;
    const run = async (ctx: unknown) => {
      let handler: Handler | undefined;
      const pi = { on: (_name: string, h: Handler) => { handler = h; } };
      (userContextExtension(async () => ctx as never, 'zh') as unknown as (p: typeof pi) => void)(pi);
      return handler!();
    };
    const ctx = { app_running: true, view: 'feeds' };
    expect(await run(ctx)).toEqual({
      message: { customType: 'wenji_user_context', content: formatUserContext(ctx as never, 'zh'), display: false },
    });
    expect(await run(null)).toBeUndefined();
  });
});
