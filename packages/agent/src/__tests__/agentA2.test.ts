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
    expect((await make({ mode: 'background' })).tools).toContain('web_search');
  });
});

describe('执行命令开关', () => {
  it('默认关；打开后对话里有 bash，后台永远没有', async () => {
    expect((await make()).tools).not.toContain('bash');
    expect((await make({ allowBash: true })).tools).toContain('bash');
    expect((await make({ allowBash: true, mode: 'background' })).tools).not.toContain('bash');
  });

  it('write / edit 一直给、写 wiki 与工作区；bash 打开开关才给、在 wiki 根目录跑；后台没有 edit、write 只能新建', async () => {
    const off = await make();
    expect(off.tools).toContain('fetch_url');
    for (const name of ['write', 'edit']) expect(off.tools).toContain(name);
    expect(off.tools).not.toContain('bash');

    const agent = await make({ allowBash: true });
    for (const name of ['bash', 'write', 'edit', 'fetch_url']) expect(agent.tools).toContain(name);
    // 有 bash 就只给 read，看目录、找文件、搜内容都用 bash（同 Pi 默认的四件）；没有 bash 的会话照旧有 ls / find
    for (const name of ['ls', 'find', 'grep']) expect(agent.tools).not.toContain(name);
    const noBash = await make({ allowBash: true, mode: 'background' });
    for (const name of ['read', 'ls', 'find']) expect(noBash.tools).toContain(name);
    const ws = realpathSync(workspaceDir(dataDir));
    const tool = (name: string) => agent.session.agent.state.tools.find(t => t.name === name)!;

    // 相对路径按 wiki 根目录；写完页面出卡片；写进原来没有的文件夹 = 新建主题，主题也出一张卡片
    const page = await tool('write').execute('w1', { path: 'topic/hello.md', content: '你好' });
    expect(readFileSync(join(wiki, 'topic/hello.md'), 'utf8')).toBe('你好');
    expect((page.details as { pageChanges: unknown[] }).pageChanges).toEqual([
      { action: 'create', path: 'topic/主题.md', title: 'topic', kind: '主题' },
      { action: 'create', path: 'topic/hello.md', title: 'hello' },
    ]);
    // 同一个文件夹再写：不再算新建主题
    const again = await tool('write').execute('w1b', { path: 'topic/second.md', content: '再来' });
    expect((again.details as { pageChanges: unknown[] }).pageChanges).toEqual([{ action: 'create', path: 'topic/second.md', title: 'second' }]);
    // 工作区写绝对路径
    await tool('write').execute('w2', { path: join(ws, 'job/a.txt'), content: 'hi' });
    expect(readFileSync(join(ws, 'job/a.txt'), 'utf8')).toBe('hi');
    // .git 和外面都拦
    await expect(tool('write').execute('w3', { path: '.git/config', content: 'x' })).rejects.toThrow(/\.git/);
    await expect(tool('write').execute('w4', { path: join(base, 'outside.txt'), content: 'x' })).rejects.toThrow(/只能写 wiki 目录/);
    expect(existsSync(join(base, 'outside.txt'))).toBe(false);

    // edit：改已有页面，卡片带定位
    const edited = await tool('edit').execute('e1', { path: 'topic/hello.md', edits: [{ oldText: '你好', newText: '## 新的一节\n你好' }] });
    expect((edited.details as { pageChanges: unknown[] }).pageChanges).toEqual([
      { action: 'edit', path: 'topic/hello.md', title: 'hello', anchor: '新的一节' },
    ]);
    // 写后检查：开头和文件名同名的一级标题被指出来
    const dup = await tool('write').execute('w5', { path: 'topic/dup.md', content: '# dup\n\n正文' });
    expect((dup.content as Array<{ text?: string }>).map(c => c.text ?? '').join('')).toMatch(/一级标题和页面名/);

    const out = await tool('bash').execute('b1', { command: 'pwd && cat topic/hello.md' });
    const text = (out.content as Array<{ text?: string }>).map(c => c.text ?? '').join('');
    expect(text).toContain(realpathSync(wiki));
    expect(text).toContain('你好');

    // 进度条刷新给模型时只留最后一次
    const bar = await tool('bash').execute('b2', { command: "printf '10%%\\r50%%\\r100%%\\ndone\\n'" });
    expect((bar.content as Array<{ text?: string }>).map(c => c.text ?? '').join('')).toMatch(/^100%\ndone/);

    const bg = await make({ allowBash: true, mode: 'background' });
    expect(bg.tools).toContain('write');
    expect(bg.tools).not.toContain('edit');
    expect(bg.tools).not.toContain('bash');
    const bgWrite = bg.session.agent.state.tools.find(t => t.name === 'write')!;
    await expect(bgWrite.execute('w6', { path: 'topic/hello.md', content: 'x' })).rejects.toThrow(/只能新建文件/);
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

  it('标题：第一句点名了技能，用技能段后面的话，只点了技能就用技能名，不出现 <skill> 原文', () => {
    const block = '<skill name="learning-plan" location="/x/SKILL.md">\nReferences are relative to /x.\n\n# 学习计划\n</skill>';
    expect(sessionTitle(undefined, `${block}\n\n学 Rust`)).toBe('学 Rust');
    expect(sessionTitle(undefined, block)).toBe('learning-plan');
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

describe('重复失败熔断接在会话上', () => {
  it('同一个网站失败两次：第二次的结果后面附提醒，第三次调用前就被拦下', async () => {
    const agent = await make({ allowBash: true });
    // 走 Pi 真正的扩展钩子（模型发起的调用都经过它）；_extensionRunner 是 Pi 会话的内部字段
    const runner = (agent.session as unknown as { _extensionRunner: {
      emitToolResult(e: unknown): Promise<{ content?: Array<{ type: string; text?: string }> } | undefined>;
      emitToolCall(e: unknown): Promise<{ block?: boolean; reason?: string } | undefined>;
    } })._extensionRunner;
    const failed = (id: string, url: string) => runner.emitToolResult({
      type: 'tool_result', toolName: 'fetch_url', toolCallId: id, input: { url },
      content: [{ type: 'text', text: '读不到这个网页：本机读失败（HTTP 403）' }], details: undefined, isError: true,
    });
    expect(await failed('f1', 'https://drromie.com/blog/')).toBeUndefined();
    const second = await failed('f2', 'https://drromie.com/2026/11/');
    expect(second?.content?.at(-1)?.text).toMatch(/第 2 次出同样的失败/);
    const third = await runner.emitToolCall({ type: 'tool_call', toolName: 'fetch_url', toolCallId: 'f3', input: { url: 'https://drromie.com/' } });
    expect(third).toMatchObject({ block: true });
    expect(third?.reason).toMatch(/drromie\.com 已经失败 2 次/);
  });
});

describe('bash 跑完报告主题变化', () => {
  it('删掉主题文件夹：结果后面说主题介绍那一行 app 自动去掉；没变化不多说', async () => {
    const agent = await make({ allowBash: true });
    mkdirSync(join(wiki, '临时主题'), { recursive: true });
    writeFileSync(join(wiki, '临时主题', 'x.md'), '正文');
    const bash = agent.session.agent.state.tools.find(t => t.name === 'bash')!;
    const removed = await bash.execute('b1', { command: 'rm -rf 临时主题' });
    expect(JSON.stringify(removed.content)).toContain('删掉了主题「临时主题」');
    const quiet = await bash.execute('b2', { command: 'echo hi' });
    expect(JSON.stringify(quiet.content)).not.toContain('主题');
  });
});
