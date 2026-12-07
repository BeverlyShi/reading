// @vitest-environment node
/**
 * moduleAssistantAction.test.ts — assistant.run：参数校验、先写 running 再后台跑、结果（重新读盘后）合并写回、
 * 失败写 failed、结果写不进去改记失败、旧任务不盖新任务、同一模块 1 分钟 5 个（学习路线 · 批 2）
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModuleCallContext } from '../moduleActions';

const disk = vi.hoisted(() => ({ files: new Map<string, string>() }));
const task = vi.hoisted(() => ({ run: vi.fn() }));

vi.mock('@/services/env', () => ({ isDesktop: () => false }));
vi.mock('@/services/agent/assistantTask', () => ({ runAssistantTask: task.run }));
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

const { __resetAssistantTasks, ASSISTANT_RATE_LIMIT, ASSISTANT_RATE_WINDOW_MS, assistantRunAction, pendingAssistantTasks, waitAssistantTask } = await import('../moduleAssistantAction');
const { __resetTopicData, writeTopicData } = await import('../topicData');

const REL = 'AI/.data/route.json';
const stored = () => JSON.parse(disk.files.get(REL) ?? 'null') as Record<string, Record<string, unknown>> | null;

function ctx(patch: Partial<ModuleCallContext> = {}): ModuleCallContext {
  return {
    root: '/r', page: 'AI/路线.md', topic: 'AI', id: 'route', title: '学习路线',
    permissions: ['assistant', 'data'], readOnly: false, openPage: vi.fn(), ...patch,
  };
}

const params = (patch: Record<string, unknown> = {}) => ({
  task: '给第一周出 3 道题', input: { week: 1 }, writeTo: { data: 'route', key: 'quiz-1' }, ...patch,
});

/** 让 runAssistantTask 挂着，手动决定结果 */
function deferred() {
  let resolve!: (value: unknown) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  __resetAssistantTasks();
  __resetTopicData();
  disk.files.clear();
  task.run.mockReset();
  vi.useRealTimers();
});

describe('声明', () => {
  it('assistant 权限、算写动作、说明带任务开头', () => {
    expect(assistantRunAction.name).toBe('assistant.run');
    expect(assistantRunAction.permission).toBe('assistant');
    expect(assistantRunAction.writes).toBe(true);
    expect(assistantRunAction.describe(params({ task: '批改'.repeat(100) }))).toContain('批改批改');
  });
});

describe('参数校验', () => {
  it('任务说明为空或太长、输入不是 JSON 或太大、writeTo 不对、不在主题里：都拒绝且不跑', async () => {
    const bad = [
      params({ task: '  ' }),
      params({ task: 'x'.repeat(2001) }),
      params({ input: () => 1 }),
      params({ input: { big: 'x'.repeat(64 * 1024) } }),
      params({ writeTo: { data: 'Bad Name', key: 'k' } }),
      params({ writeTo: { data: 'route', key: '' } }),
      params({ writeTo: 'route' }),
      params({ result: 'essay' }),
    ];
    for (const p of bad) await expect(assistantRunAction.run(ctx(), p)).rejects.toThrow();
    await expect(assistantRunAction.run(ctx({ topic: null }), params())).rejects.toThrow();
    expect(task.run).not.toHaveBeenCalled();
    expect(disk.files.size).toBe(0);
  });

  it('input 可以不给、可以是数组或字符串', async () => {
    task.run.mockResolvedValue(1);
    for (const input of [undefined, [1, 2], '文本']) {
      const { taskId } = await assistantRunAction.run(ctx(), params({ input })) as { taskId: string };
      await waitAssistantTask(taskId);
    }
    expect(task.run.mock.calls.map(call => call[0].input)).toEqual([null, [1, 2], '文本']);
  });
});

describe('执行', () => {
  it('先写 running（合进已有数据）并返回任务号；跑完重新读盘再合并写 done', async () => {
    await writeTopicData('/r', 'AI', 'route', { goals: ['a'] });
    const d = deferred();
    task.run.mockReturnValue(d.promise);
    const { taskId } = await assistantRunAction.run(ctx(), params()) as { taskId: string };
    expect(typeof taskId).toBe('string');
    expect(stored()).toEqual({ goals: ['a'], 'quiz-1': { status: 'running', taskId, startedAt: expect.any(Number) } });
    expect(task.run).toHaveBeenCalledWith({
      id: taskId, task: '给第一周出 3 道题', input: { week: 1 }, topic: 'AI',
      bind: { topic: 'AI', data: 'route', key: 'quiz-1', kind: 'json' },
    });
    expect(pendingAssistantTasks()).toEqual([taskId]);

    // 任务跑着的时候别的模块改了数据：结果合并进去，不丢别人的改动
    await writeTopicData('/r', 'AI', 'route', { ...stored(), goals: ['a', 'b'] });
    d.resolve({ questions: [1, 2, 3] });
    await waitAssistantTask(taskId);
    expect(stored()).toEqual({
      goals: ['a', 'b'],
      'quiz-1': { status: 'done', taskId, result: { questions: [1, 2, 3] }, startedAt: expect.any(Number), finishedAt: expect.any(Number) },
    });
    expect(pendingAssistantTasks()).toEqual([]);
  });

  it('助手失败写 failed 带原因', async () => {
    task.run.mockRejectedValue(new Error('助手做这件事超过了 5 分钟，已停止'));
    const { taskId } = await assistantRunAction.run(ctx(), params()) as { taskId: string };
    await waitAssistantTask(taskId);
    expect(stored()?.['quiz-1']).toEqual({
      status: 'failed', taskId, error: '助手做这件事超过了 5 分钟，已停止', startedAt: expect.any(Number), finishedAt: expect.any(Number),
    });
  });

  it('结果太大写不进去：改记失败', async () => {
    task.run.mockResolvedValue({ big: 'x'.repeat(256 * 1024) });
    const { taskId } = await assistantRunAction.run(ctx(), params()) as { taskId: string };
    await waitAssistantTask(taskId);
    expect(stored()?.['quiz-1']).toMatchObject({ status: 'failed', taskId });
  });

  it('带结果格式：去处与格式交给助手；交回的值写之前再校验，整理过再写，不合格记失败', async () => {
    const quiz = { questions: [{ id: 'q1', type: 'short', q: ' 说说看 ', extra: 1 }] };
    task.run.mockResolvedValueOnce(quiz).mockResolvedValueOnce({ questions: [] });
    const a = await assistantRunAction.run(ctx(), params({ result: 'quiz' })) as { taskId: string };
    expect(task.run.mock.calls[0][0].bind).toEqual({ topic: 'AI', data: 'route', key: 'quiz-1', kind: 'quiz' });
    await waitAssistantTask(a.taskId);
    expect(stored()?.['quiz-1']).toMatchObject({ status: 'done', result: { questions: [{ id: 'q1', type: 'short', q: '说说看' }] } });

    const b = await assistantRunAction.run(ctx(), params({ result: 'quiz' })) as { taskId: string };
    await waitAssistantTask(b.taskId);
    expect(stored()?.['quiz-1']).toMatchObject({ status: 'failed', taskId: b.taskId, error: expect.stringContaining('questions') });
  });

  it('同一个键上开了新任务：旧任务的结果不盖掉新任务', async () => {
    const first = deferred();
    const second = deferred();
    task.run.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const a = await assistantRunAction.run(ctx(), params()) as { taskId: string };
    const b = await assistantRunAction.run(ctx(), params()) as { taskId: string };
    first.resolve('旧');
    await waitAssistantTask(a.taskId);
    expect(stored()?.['quiz-1']).toMatchObject({ status: 'running', taskId: b.taskId });
    second.resolve('新');
    await waitAssistantTask(b.taskId);
    expect(stored()?.['quiz-1']).toMatchObject({ status: 'done', taskId: b.taskId, result: '新' });
  });
});

describe('限流', () => {
  it('同一模块 1 分钟最多 5 个，别的模块不受影响，过了窗口又能开', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    task.run.mockResolvedValue(null);
    for (let i = 0; i < ASSISTANT_RATE_LIMIT; i++) await assistantRunAction.run(ctx(), params());
    await expect(assistantRunAction.run(ctx(), params())).rejects.toThrow();
    await expect(assistantRunAction.run(ctx({ id: 'other' }), params())).resolves.toBeTruthy();
    vi.setSystemTime(Date.now() + ASSISTANT_RATE_WINDOW_MS);
    await expect(assistantRunAction.run(ctx(), params())).resolves.toBeTruthy();
    await Promise.all(pendingAssistantTasks().map(waitAssistantTask));
  });
});
