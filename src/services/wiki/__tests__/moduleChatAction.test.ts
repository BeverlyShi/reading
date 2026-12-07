// @vitest-environment node
/**
 * moduleChatAction.test.ts — assistant.chat / assistant.open（学习计划改版批 2）：参数校验、技能词、附带数据、
 * 结果去处（先写 running、开好补 session、不盖掉先交回的结果）、助手忙时拒绝、只回到会话列表里有的对话
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModuleCallContext } from '../moduleActions';

const disk = vi.hoisted(() => ({ files: new Map<string, string>() }));
const agent = vi.hoisted(() => {
  class AgentBusyError extends Error {}
  const state = {
    busy: false,
    sessionPath: null as string | null,
    sessions: [] as Array<{ path: string }>,
    startChat: vi.fn(),
    refreshSessions: vi.fn(async () => {}),
    openSession: vi.fn(async (path: string) => { state.sessionPath = path; }),
    setPanelOpen: vi.fn(),
  };
  return { state, AgentBusyError };
});

vi.mock('@/services/env', () => ({ isDesktop: () => false }));
vi.mock('@/stores/agentStore', () => ({ useAgentStore: { getState: () => agent.state }, AgentBusyError: agent.AgentBusyError }));
vi.mock('@/services/wiki/wikiService', () => ({
  statPaths: async (_root: string, rels: string[]) => rels.map(rel => ({ rel, kind: disk.files.has(rel) ? 'file' : null, size: null, mtimeMs: null })),
  readFile: async (_root: string, rel: string) => {
    const text = disk.files.get(rel);
    if (text === undefined) throw new Error(`读取 ${rel} 失败`);
    return text;
  },
  ensureDir: async () => {},
  writeFile: async (_root: string, rel: string, content: string) => { disk.files.set(rel, content); },
}));

const { assistantChatAction, assistantOpenAction } = await import('../moduleChatAction');
const { __resetTopicData, writeTopicData } = await import('../topicData');
const { writeBoundResult } = await import('@/services/agent/boundResults');

const REL = 'AI/.data/progress-p1.json';
const stored = () => JSON.parse(disk.files.get(REL) ?? 'null') as Record<string, Record<string, unknown>> | null;

function ctx(patch: Partial<ModuleCallContext> = {}): ModuleCallContext {
  return {
    root: '/r', page: 'AI/计划/第 2 单元.md', topic: 'AI', id: 'deliverable', title: '交付',
    permissions: ['assistant', 'data'], readOnly: false, openPage: vi.fn(), ...patch,
  };
}

const bind = { data: 'progress-p1', key: 'grade-u2', kind: 'grade' };

beforeEach(() => {
  __resetTopicData();
  disk.files.clear();
  agent.state.busy = false;
  agent.state.sessionPath = null;
  agent.state.sessions = [];
  agent.state.startChat.mockReset().mockResolvedValue('/s/new.jsonl');
  agent.state.openSession.mockClear();
  agent.state.setPanelOpen.mockClear();
});

describe('assistant.chat', () => {
  it('参数不对都拒绝，不开对话', async () => {
    const bad = [
      { text: '  ' },
      { text: 'x'.repeat(2001) },
      { text: 'x', skill: 'nope' },
      { text: 'x', context: { data: 1 } },
      { text: 'x', context: { label: 'x'.repeat(81), data: 1 } },
      { text: 'x', context: { label: 'a', data: 'x'.repeat(64 * 1024) } },
      { text: 'x', bind: { ...bind, kind: 'essay' } },
      { text: 'x', bind: { ...bind, data: 'Bad' } },
      { text: 'x', bind: { ...bind, key: '' } },
    ];
    for (const p of bad) await expect(assistantChatAction.run(ctx(), p)).rejects.toThrow();
    await expect(assistantChatAction.run(ctx({ topic: null }), { text: 'x', bind })).rejects.toThrow();
    expect(agent.state.startChat).not.toHaveBeenCalled();
  });

  it('技能换成当前语言的技能词，附带数据原样交给对话，返回会话', async () => {
    const context = { label: '第 2 单元的题目和回答', data: { answers: { q1: 'a' } } };
    expect(await assistantChatAction.run(ctx(), { skill: 'learning-plan', text: ' 展开阶段二 ', context })).toEqual({ session: '/s/new.jsonl' });
    expect(agent.state.startChat).toHaveBeenCalledWith({ text: '/学习计划 展开阶段二', context, bind: null });
    expect(disk.files.size).toBe(0);
  });

  it('带去处：先写 running，开好补 session；结果先交回也不被盖掉', async () => {
    await writeTopicData('/r', 'AI', 'progress-p1', { 'answers-u2': { q1: 'a' } });
    agent.state.startChat.mockImplementation(async () => {
      expect(stored()?.['grade-u2']).toEqual({ status: 'running', startedAt: expect.any(Number) });
      await writeBoundResult('/r', { topic: 'AI', ...bind } as never, { verdict: 'pass', summary: '好', comments: [] });
      return '/s/new.jsonl';
    });
    await assistantChatAction.run(ctx(), { text: '批改第 2 单元', bind });
    expect(agent.state.startChat.mock.calls[0][0].bind).toEqual({ topic: 'AI', ...bind });
    expect(stored()).toEqual({
      'answers-u2': { q1: 'a' },
      'grade-u2': { status: 'done', startedAt: expect.any(Number), result: { verdict: 'pass', summary: '好', comments: [] }, finishedAt: expect.any(Number), session: '/s/new.jsonl' },
    });
  });

  it('助手正在回答：拒绝，不写槽位', async () => {
    agent.state.busy = true;
    await expect(assistantChatAction.run(ctx(), { text: 'x', bind })).rejects.toThrow(/忙/);
    expect(disk.files.size).toBe(0);
  });

  it('声明：assistant 权限、写动作', () => {
    expect(assistantChatAction.permission).toBe('assistant');
    expect(assistantChatAction.writes).toBe(true);
    expect(assistantChatAction.describe({ text: '批改' })).toContain('批改');
  });
});

describe('assistant.open', () => {
  it('回到会话列表里有的那段对话并打开面板；没有就报错', async () => {
    agent.state.sessions = [{ path: '/s/a.jsonl' }];
    expect(await assistantOpenAction.run(ctx(), { session: '/s/a.jsonl' })).toBeNull();
    expect(agent.state.openSession).toHaveBeenCalledWith('/s/a.jsonl');
    expect(agent.state.setPanelOpen).toHaveBeenCalledWith(true);
    await expect(assistantOpenAction.run(ctx(), { session: '/etc/passwd' })).rejects.toThrow();
    await expect(assistantOpenAction.run(ctx(), {})).rejects.toThrow();
  });

  it('已经是当前对话：只打开面板', async () => {
    agent.state.sessionPath = '/s/a.jsonl';
    await assistantOpenAction.run(ctx(), { session: '/s/a.jsonl' });
    expect(agent.state.openSession).not.toHaveBeenCalled();
    expect(agent.state.setPanelOpen).toHaveBeenCalledWith(true);
  });
});
