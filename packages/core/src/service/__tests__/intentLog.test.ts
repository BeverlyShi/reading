// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AtomicError, IntentLog, type AtomicPlan } from '../node/intentLog.js';

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'intent-test-'));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

/** 一个只动内存的「世界」：每步往里加一个标记，undo 删掉；可以指定某步出错或「崩溃」（抛一个不被回滚处理的信号） */
function world() {
  const state = new Set<string>();
  const failAt = new Set<string>();
  const crashAt = new Set<string>();
  const log: string[] = [];
  const recipe = (args: unknown): AtomicPlan => {
    const { names, commitAfter } = args as { names: string[]; commitAfter?: number };
    return {
      commitAfter,
      steps: names.map((n) => ({
        name: n,
        do: async () => {
          if (crashAt.has(n)) {
            state.add(n); // 做了一半就崩
            throw new Crash();
          }
          if (failAt.has(n)) throw new Error(`fail ${n}`);
          state.add(n);
          log.push(`do ${n}`);
        },
        undo: async () => {
          state.delete(n);
          log.push(`undo ${n}`);
        },
      })),
    };
  };
  return { state, failAt, crashAt, log, recipe };
}
class Crash extends Error {}

const quiet = () => {};

describe('意图日志', () => {
  it('全部做成：意图文件删掉', async () => {
    const w = world();
    const il = new IntentLog({ dir, log: quiet });
    il.register('op', w.recipe);
    await il.run('op', { names: ['a', 'b', 'c'] });
    expect([...w.state]).toEqual(['a', 'b', 'c']);
    expect(await il.pendingCount()).toBe(0);
  });

  it('提交点前出错：逆序回滚（含出错那步），抛 AtomicError(rolledBack)', async () => {
    const w = world();
    w.failAt.add('c');
    const il = new IntentLog({ dir, log: quiet });
    il.register('op', w.recipe);
    const err = await il.run('op', { names: ['a', 'b', 'c'] }).catch((e) => e);
    expect(err).toBeInstanceOf(AtomicError);
    expect(err.rolledBack).toBe(true);
    expect([...w.state]).toEqual([]);
    expect(w.log).toEqual(['do a', 'do b', 'undo c', 'undo b', 'undo a']);
    expect(await il.pendingCount()).toBe(0);
  });

  it('提交点后收尾出错：照样算成功，下次启动补完', async () => {
    const w = world();
    w.failAt.add('cleanup');
    const il = new IntentLog({ dir, log: quiet });
    il.register('op', w.recipe);
    await il.run('op', { names: ['a', 'b', 'cleanup'], commitAfter: 1 });
    expect(await il.pendingCount()).toBe(1);

    w.failAt.clear();
    const il2 = new IntentLog({ dir, log: quiet });
    il2.register('op', w.recipe);
    expect(await il2.recover()).toEqual([expect.objectContaining({ op: 'op', result: 'completed' })]);
    expect([...w.state].sort()).toEqual(['a', 'b', 'cleanup']);
    expect(await il2.pendingCount()).toBe(0);
  });

  it('崩在提交点前（进程没机会回滚）：下次启动按日志回滚，做了一半的那步也撤', async () => {
    const w = world();
    w.crashAt.add('b');
    const il = new IntentLog({ dir, log: quiet });
    il.register('op', w.recipe);
    // 模拟崩溃：让回滚本身也「来不及」——用一个 undo 会抛的 recipe 跑第一次
    const crashing = (args: unknown): AtomicPlan => {
      const plan = w.recipe(args);
      return { ...plan, steps: plan.steps.map((s) => ({ ...s, undo: async () => { throw new Crash(); } })) };
    };
    const il1 = new IntentLog({ dir, log: quiet });
    il1.register('op', crashing);
    const err = await il1.run('op', { names: ['a', 'b', 'c'] }).catch((e) => e);
    expect(err.rolledBack).toBe(false);
    expect([...w.state]).toEqual(['a', 'b']);
    expect(await il.pendingCount()).toBe(1);

    w.crashAt.clear();
    expect(await il.recover()).toEqual([expect.objectContaining({ result: 'rolledBack' })]);
    expect([...w.state]).toEqual([]);
    expect(await il.pendingCount()).toBe(0);
  });

  it('不认识的 op 留着文件；头行没写完的残片直接删', async () => {
    const w = world();
    const il = new IntentLog({ dir, log: quiet });
    il.register('op', w.recipe);
    w.failAt.add('z');
    await il.run('op', { names: ['a', 'z'], commitAfter: 0 });
    await fs.writeFile(path.join(dir, '000000000000001-broken.intent'), '{"id":', 'utf8');
    const il2 = new IntentLog({ dir, log: quiet });
    expect(await il2.recover()).toEqual([expect.objectContaining({ op: 'op', result: 'unknown' })]);
    expect(await il2.pendingCount()).toBe(1);
  });

  it('计划不合规：提交点前的步骤必须能撤销', async () => {
    const il = new IntentLog({ dir, log: quiet });
    il.register('bad', () => ({ steps: [{ name: 'a', do: async () => {} }] }));
    await expect(il.run('bad', {})).rejects.toThrow(/必须能撤销/);
    expect(await il.pendingCount()).toBe(0);
  });
});
