import { describe, expect, it, vi } from 'vitest';

import type { AgentTaskOptions } from '@reading/core/agent';

import { createTaskRunner, type TaskAgent } from '../taskRunner.js';
import { taskErrorText } from '../taskPrompt.js';

/** 假会话：send 挂到 finish（或 stop）才结束，最后一条助手消息由 reply 给 */
function fakeAgent() {
  let finish: () => void = () => {};
  const agent = {
    session: { messages: [] as unknown[] },
    sent: [] as string[],
    disposed: false,
    stopped: false,
    send: vi.fn(async (text: string) => {
      agent.sent.push(text);
      await new Promise<void>(resolve => { finish = resolve; });
    }),
    stop: vi.fn(async () => {
      agent.stopped = true;
      agent.session.messages.push({ role: 'assistant', content: [], stopReason: 'aborted' });
      finish();
    }),
    dispose: vi.fn(() => { agent.disposed = true; }),
    reply(text: string) {
      agent.session.messages.push({ role: 'assistant', content: [{ type: 'text', text }] });
      finish();
    },
    error(message: string) {
      agent.session.messages.push({ role: 'assistant', content: [], stopReason: 'error', errorMessage: message });
      finish();
    },
  };
  return agent;
}

type Fake = ReturnType<typeof fakeAgent>;

const opts = (id: string, patch: Partial<AgentTaskOptions> = {}): AgentTaskOptions => ({ id, task: '出题', input: { n: 1 }, topic: 'AI', ...patch });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

function runnerWith(extra: { maxConcurrent?: number; timeoutMs?: number } = {}) {
  const agents: Fake[] = [];
  const create = vi.fn(async () => {
    const agent = fakeAgent();
    agents.push(agent);
    return agent as unknown as TaskAgent;
  });
  return { runner: createTaskRunner({ create, ...extra }), agents, create };
}

describe('createTaskRunner', () => {
  it('跑完取最后一个 json 代码块，会话随即关掉；提示词带任务与主题', async () => {
    const { runner, agents } = runnerWith();
    const done = runner.run(opts('a'));
    await tick();
    expect(agents[0].sent[0]).toContain('出题');
    expect(agents[0].sent[0]).toContain('`AI/`');
    agents[0].reply('好的\n```json\n{"q":[1]}\n```');
    expect(await done).toEqual({ ok: true, value: { q: [1] } });
    expect(agents[0].disposed).toBe(true);
    expect(runner.running()).toEqual([]);
  });

  it('同时最多 2 个，多的排队，前面的结束后接着跑', async () => {
    const { runner, agents, create } = runnerWith();
    const results = ['a', 'b', 'c'].map(id => runner.run(opts(id)));
    await tick();
    expect(create).toHaveBeenCalledTimes(2);
    expect(runner.running()).toEqual(['a', 'b']);
    agents[0].reply('1');
    await tick();
    await tick();
    expect(create).toHaveBeenCalledTimes(3);
    agents[1].reply('2');
    agents[2].reply('3');
    expect(await Promise.all(results)).toEqual([
      { ok: true, value: 1 }, { ok: true, value: 2 }, { ok: true, value: 3 },
    ]);
  });

  it('同一个任务号不能重复', async () => {
    const { runner, agents } = runnerWith();
    const first = runner.run(opts('a'));
    expect(await runner.run(opts('a'))).toEqual({ ok: false, error: taskErrorText('duplicate') });
    await tick();
    agents[0].reply('1');
    expect(await first).toEqual({ ok: true, value: 1 });
  });

  it('超时就中止，算失败', async () => {
    vi.useFakeTimers();
    try {
      const { runner, agents } = runnerWith({ timeoutMs: 1000 });
      const done = runner.run(opts('a', { lang: 'en' }));
      await vi.advanceTimersByTimeAsync(0);
      expect(agents).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1000);
      expect(agents[0].stopped).toBe(true);
      expect(await done).toEqual({ ok: false, error: taskErrorText('timeout', 'en') });
      expect(agents[0].disposed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('取消：排队中的直接结束，运行中的中止', async () => {
    const { runner, agents, create } = runnerWith({ maxConcurrent: 1 });
    const running = runner.run(opts('a'));
    const queued = runner.run(opts('b'));
    await tick();
    expect(await runner.cancel('b')).toBe(true);
    expect(await queued).toEqual({ ok: false, error: taskErrorText('cancelled') });
    expect(await runner.cancel('a')).toBe(true);
    expect(await running).toEqual({ ok: false, error: taskErrorText('cancelled') });
    expect(create).toHaveBeenCalledTimes(1);
    expect(agents[0].stopped).toBe(true);
    expect(await runner.cancel('zzz')).toBe(false);
  });

  it('开会话失败、模型出错、结果不是 JSON：都 resolve 失败，不 reject，并接着跑后面的', async () => {
    const create = vi.fn()
      .mockRejectedValueOnce(new Error('还没有设置 wiki 目录'))
      .mockImplementation(async () => {
        const agent = fakeAgent();
        setTimeout(() => agent.error('额度用完了'), 0);
        return agent as unknown as TaskAgent;
      });
    const runner = createTaskRunner({ create, maxConcurrent: 1 });
    const [a, b] = await Promise.all([runner.run(opts('a')), runner.run(opts('b'))]);
    expect(a).toEqual({ ok: false, error: '还没有设置 wiki 目录' });
    expect(b).toEqual({ ok: false, error: '额度用完了' });

    const bad = createTaskRunner({
      create: async () => {
        const agent = fakeAgent();
        setTimeout(() => agent.reply('做不了'), 0);
        return agent as unknown as TaskAgent;
      },
    });
    const c = await bad.run(opts('c'));
    expect(!c.ok && c.error).toContain('不是 JSON');
  });
});
