/**
 * taskRunner.ts — 后台任务（模块请助手做事，学习路线批 2）的排队与执行。
 *
 * 每个任务一个独立的只读会话（由 create 开），和聊天的会话互不相干：同时最多跑 TASK_MAX_CONCURRENT 个，多的排队；
 * 到 TASK_TIMEOUT_MS 中止算失败。结果是助手用 submit_result 交回的最后一份（create 收到的 submit 回调记下它），
 * 跑完没交回算失败；会话随即关掉。
 * run 的 Promise 一直挂到任务结束，任务失败也 resolve（ok: false），不 reject。
 */

import type { AgentTaskOptions, AgentTaskResult } from '@reading/core/agent';

import type { Lang } from './prompt.js';
import { buildTaskPrompt, finalAssistant, TASK_MAX_CONCURRENT, TASK_TIMEOUT_MS, taskErrorText, type TaskSkill } from './taskPrompt.js';

/** 任务要用到的那点会话能力（WenjiAgent 的子集，测试好替） */
export interface TaskAgent {
  session: { messages: readonly unknown[] };
  send(text: string): Promise<void>;
  stop(): Promise<void>;
  dispose(): void;
}

export interface TaskRunnerOptions {
  /** 开任务会话：会话里的 submit_result 交回结果时调 submit（可以多次，以最后一次为准） */
  create: (options: AgentTaskOptions, submit: (value: unknown) => void) => Promise<TaskAgent>;
  maxConcurrent?: number;
  timeoutMs?: number;
  /** 任务点名了技能时读它（白名单由调用方把关）；读不到返回 null，任务按失败结束 */
  loadSkill?: (name: string) => Promise<TaskSkill | null>;
}

export interface TaskRunner {
  run(options: AgentTaskOptions): Promise<AgentTaskResult>;
  /** 取消排队中或运行中的任务；没有这个任务返回 false */
  cancel(id: string): Promise<boolean>;
  /** 运行中的任务号 */
  running(): string[];
}

interface Job {
  options: AgentTaskOptions;
  lang: Lang;
  resolve(result: AgentTaskResult): void;
  agent: TaskAgent | null;
  cancelled: boolean;
}

export function createTaskRunner(opts: TaskRunnerOptions): TaskRunner {
  const max = opts.maxConcurrent ?? TASK_MAX_CONCURRENT;
  const timeoutMs = opts.timeoutMs ?? TASK_TIMEOUT_MS;
  const queue: Job[] = [];
  const active = new Map<string, Job>();

  const execute = async (job: Job): Promise<AgentTaskResult> => {
    const { lang } = job;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let agent: TaskAgent | null = null;
    let submitted: { value: unknown } | null = null;
    try {
      const skill = job.options.skill ? await opts.loadSkill?.(job.options.skill).catch(() => null) ?? null : null;
      if (job.options.skill && !skill) return { ok: false, error: taskErrorText('noSkill', lang) };
      agent = await opts.create(job.options, value => {
        submitted = { value };
      });
      job.agent = agent;
      if (job.cancelled) return { ok: false, error: taskErrorText('cancelled', lang) };
      const current = agent;
      timer = setTimeout(() => {
        timedOut = true;
        void current.stop().catch(() => { /* 中止失败也按超时算 */ });
      }, timeoutMs);
      await agent.send(buildTaskPrompt(job.options, lang, skill));
      if (timedOut) return { ok: false, error: taskErrorText('timeout', lang) };
      if (job.cancelled) return { ok: false, error: taskErrorText('cancelled', lang) };
      // 交回过就算完成（交完之后的收尾出错不影响结果）
      const result = submitted as { value: unknown } | null;
      if (result) return { ok: true, value: result.value };
      const last = finalAssistant(agent.session.messages);
      if (last?.error) return { ok: false, error: last.error };
      if (last?.aborted) return { ok: false, error: taskErrorText('cancelled', lang) };
      return { ok: false, error: taskErrorText('noResult', lang) };
    } catch (e) {
      if (timedOut) return { ok: false, error: taskErrorText('timeout', lang) };
      return { ok: false, error: (e as Error)?.message ?? String(e) };
    } finally {
      if (timer) clearTimeout(timer);
      try {
        agent?.dispose();
      } catch {
        // 关会话失败不影响结果
      }
    }
  };

  const pump = () => {
    while (active.size < max && queue.length > 0) {
      const job = queue.shift()!;
      active.set(job.options.id, job);
      void execute(job).then(result => {
        active.delete(job.options.id);
        job.resolve(result);
        pump();
      });
    }
  };

  return {
    run(options) {
      const lang: Lang = options.lang === 'en' ? 'en' : 'zh';
      if (active.has(options.id) || queue.some(job => job.options.id === options.id)) {
        return Promise.resolve({ ok: false, error: taskErrorText('duplicate', lang) });
      }
      return new Promise<AgentTaskResult>(resolve => {
        queue.push({ options, lang, resolve, agent: null, cancelled: false });
        pump();
      });
    },
    async cancel(id) {
      const index = queue.findIndex(job => job.options.id === id);
      if (index >= 0) {
        const [job] = queue.splice(index, 1);
        job.resolve({ ok: false, error: taskErrorText('cancelled', job.lang) });
        return true;
      }
      const job = active.get(id);
      if (!job) return false;
      job.cancelled = true;
      await job.agent?.stop().catch(() => { /* 中止失败也按取消算 */ });
      return true;
    },
    running: () => [...active.keys()],
  };
}
