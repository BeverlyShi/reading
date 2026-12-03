/**
 * moduleAssistantAction — 模块动作 assistant.run：请助手在后台做一件事，结果写进主题共享数据（学习路线 · 批 2）。
 *
 * 调用 `{ task, input?, writeTo: { data, key }, result?, skill? }`（skill：按哪个技能做，只认 AGENT_TASK_SKILLS，
 * 宿主把技能正文拼进任务说明）：
 *   · 立即把 `writeTo.data` 这份数据的 `writeTo.key` 写成 `{ status: 'running', taskId, startedAt }`，返回 `{ taskId }`；
 *   · 后台请助手做（只读会话，见 services/agent/assistantTask.ts），结束后重新读盘再合并，写成
 *     `{ status: 'done', taskId, result, startedAt, finishedAt }` 或 `{ status: 'failed', taskId, error, startedAt, finishedAt }`。
 *     这个键已经被同一模块更新的任务占了（taskId 不同）就不写，免得旧结果盖掉新任务。
 *   · 助手用 submit_result 交回结果，格式按 `result`（quiz / notes-prompts / grade，见 @reading/core/assessment；
 *     不给 = json，任意 JSON）。写之前按同一份校验再查一遍，不合格记失败。
 * 任务挂在这一层（不挂在 iframe 上），用户切走页面不丢；app 关掉就丢了（组件按 startedAt 判断超时）。
 * 时间都是毫秒时间戳。限流：同一模块 1 分钟最多 ASSISTANT_RATE_LIMIT 个任务。
 */
import i18n from '@/i18n';
import { runAssistantTask } from '@/services/agent/assistantTask';
import { isAgentTaskSkill, type AgentTaskSkill } from '@reading/core/agent';
import { isResultKind, validateResult, type ResultKind } from '@reading/core/assessment';
import { isModuleJsonObject, MODULE_ID_RE } from '@reading/core/wikiModuleSpec';
import { ModuleCallError } from './moduleCallError';
import type { ModuleAction, ModuleActionParams } from './moduleActions';
import { moduleGrantKey } from './modulePermissions';
import { updateTopicData, type TopicDataValue } from './topicData';

/** 任务说明最多这么多字 */
export const ASSISTANT_TASK_MAX = 2000;
/** input 序列化后最多这么多字节 */
export const ASSISTANT_INPUT_LIMIT = 64 * 1024;
/** writeTo.key 最多这么多字 */
export const ASSISTANT_KEY_MAX = 100;
/** 限流：同一模块在这么长的窗口里最多这么多个任务 */
export const ASSISTANT_RATE_WINDOW_MS = 60_000;
export const ASSISTANT_RATE_LIMIT = 5;

/** 描述里的任务说明最多带这么多字 */
const DESCRIBE_TASK_MAX = 60;

/** 模块（授权键）→ 最近开任务的时间 */
const recent = new Map<string, number[]>();
/** 还没结束的任务：任务号 → 收尾的 Promise */
const pending = new Map<string, Promise<void>>();

/** 仅测试用 */
export function __resetAssistantTasks(): void {
  recent.clear();
  pending.clear();
}

/** 还没结束的任务号 */
export function pendingAssistantTasks(): string[] {
  return [...pending.keys()];
}

/** 等某个任务收尾（写完结果）；没有这个任务立即返回 */
export function waitAssistantTask(taskId: string): Promise<void> {
  return pending.get(taskId) ?? Promise.resolve();
}

type ErrorKey = 'badTask' | 'badInput' | 'badWriteTo' | 'badResult' | 'badTaskSkill' | 'notInTopic' | 'rateLimited';

const fail = (key: ErrorKey, options: Record<string, unknown> = {}): never => {
  throw new ModuleCallError(i18n.t(`editor:module.call.${key}`, options));
};

interface AssistantRunParams {
  task: string;
  input: unknown;
  data: string;
  key: string;
  kind: ResultKind;
  skill: AgentTaskSkill | null;
}

/** input 必须是 JSON 值（对象、数组、字符串、数字、布尔、null），序列化后不超上限；没给当 null */
function isTaskInput(value: unknown): boolean {
  if (value === undefined) return true;
  // 借对象的校验：包一层，多出来的 `{"v":}` 记进上限
  return isModuleJsonObject({ v: value }, ASSISTANT_INPUT_LIMIT + 6);
}

function parseParams(params: ModuleActionParams): AssistantRunParams {
  const task = typeof params.task === 'string' ? params.task.trim() : '';
  if (!task || task.length > ASSISTANT_TASK_MAX) fail('badTask', { max: ASSISTANT_TASK_MAX });
  if (!isTaskInput(params.input)) fail('badInput');
  const writeTo = params.writeTo;
  const target = writeTo && typeof writeTo === 'object' && !Array.isArray(writeTo) ? writeTo as Record<string, unknown> : null;
  const data = target?.data;
  const key = target?.key;
  if (typeof data !== 'string' || !MODULE_ID_RE.test(data)
    || typeof key !== 'string' || !key.trim() || key.length > ASSISTANT_KEY_MAX || key === '__proto__') {
    return fail('badWriteTo');
  }
  const kind = params.result ?? 'json';
  if (!isResultKind(kind)) return fail('badResult');
  const skill = params.skill ?? null;
  if (skill !== null && !isAgentTaskSkill(skill)) return fail('badTaskSkill');
  return { task, input: params.input ?? null, data, key, kind, skill };
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const newTaskId = (): string => globalThis.crypto.randomUUID();

function taskIdOf(entry: unknown): string | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const id = (entry as Record<string, unknown>).taskId;
  return typeof id === 'string' ? id : null;
}

/** 把结果合进这一键：键被别的任务占了就原样不动 */
function settle(current: TopicDataValue | null, key: string, taskId: string, entry: Record<string, unknown>): TopicDataValue {
  const base = current ?? {};
  const owner = taskIdOf(base[key]);
  if (owner !== null && owner !== taskId) return base;
  return { ...base, [key]: entry };
}

export const assistantRunAction: ModuleAction = {
  name: 'assistant.run',
  permission: 'assistant',
  writes: true,
  describe: params => {
    const task = typeof params.task === 'string' ? params.task.trim().replace(/\s+/g, ' ') : '';
    const short = task.length > DESCRIBE_TASK_MAX ? `${task.slice(0, DESCRIBE_TASK_MAX)}…` : task;
    return i18n.t('editor:module.action.assistantRun', { task: short });
  },
  run: async (ctx, params) => {
    const { task, input, data, key, kind, skill } = parseParams(params);
    if (!ctx.root || !ctx.topic) return fail('notInTopic');
    const root = ctx.root;
    const topic = ctx.topic;

    const moduleKey = moduleGrantKey(ctx.page, ctx.id, ctx.title);
    const now = Date.now();
    const times = (recent.get(moduleKey) ?? []).filter(time => now - time < ASSISTANT_RATE_WINDOW_MS);
    if (times.length >= ASSISTANT_RATE_LIMIT) {
      recent.set(moduleKey, times);
      return fail('rateLimited');
    }
    recent.set(moduleKey, [...times, now]);

    const taskId = newTaskId();
    const startedAt = now;
    await updateTopicData(root, topic, data, current => ({
      ...(current ?? {}),
      [key]: { status: 'running', taskId, startedAt },
    }));

    const write = (entry: Record<string, unknown>) =>
      updateTopicData(root, topic, data, current => settle(current, key, taskId, entry));

    const finish = async () => {
      let entry: Record<string, unknown>;
      try {
        const result = await runAssistantTask({ id: taskId, task, input, topic, bind: { topic, data, key, kind }, ...(skill ? { skill } : {}) });
        // 助手那边已经校验过；跨进程来的值再查一遍再写
        const checked = validateResult(kind, result);
        if (!checked.ok) throw new Error(i18n.t('editor:module.assistant.badValue', { errors: checked.errors.join('; ') }));
        entry = { status: 'done', taskId, result: checked.value ?? null, startedAt, finishedAt: Date.now() };
      } catch (e) {
        entry = { status: 'failed', taskId, error: errorText(e), startedAt, finishedAt: Date.now() };
      }
      try {
        await write(entry);
      } catch (e) {
        // 结果写不进去（太大、不是 JSON、数据坏了）：改记失败
        if (entry.status === 'failed') throw e;
        await write({ status: 'failed', taskId, error: errorText(e), startedAt, finishedAt: Date.now() });
      }
    };
    const job = finish()
      .catch(e => console.warn('[assistant.run] failed to write result:', e))
      .finally(() => pending.delete(taskId));
    pending.set(taskId, job);

    return { taskId };
  },
};
