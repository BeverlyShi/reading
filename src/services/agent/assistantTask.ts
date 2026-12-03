/**
 * assistantTask — 请助手在后台做一件事（学习路线批 2）：调主进程的 agent_task，跑完拿回助手用 submit_result 交回的结果。
 *
 * 助手另开一个只读会话（不进聊天记录，见 packages/agent/src/taskRunner.ts），同时最多跑 2 个、多的排队，5 分钟超时。
 * 只有 Electron 版有助手；别的环境直接报「用不了」。
 */
import i18n from '@/i18n';
import { invoke } from '@/platform';
import { agentAvailable, getAgentModel } from '@/services/agentService';
import type { AgentModelId, AgentTaskResult, AgentTaskSkill } from '@reading/core/agent';
import type { ResultBinding } from '@reading/core/assessment';

export interface AssistantTaskRequest {
  /** 要助手做的事 */
  task: string;
  /** 交给助手的数据（任意 JSON） */
  input?: unknown;
  /** 所在主题目录（相对 wiki 根）；不在主题里为 null */
  topic: string | null;
  /** 任务号；默认随机生成 */
  id?: string;
  /** 默认用户在助手里选的模型 */
  model?: AgentModelId;
  /** 结果去处与格式（submit_result 的参数按 kind 约束）；不给按任意 JSON */
  bind?: ResultBinding;
  /** 按哪个技能做：宿主把技能正文拼进任务说明 */
  skill?: AgentTaskSkill;
}

const newTaskId = (): string => globalThis.crypto.randomUUID();

/** 跑完 resolve 助手交回的值；失败 reject（错误是给人看的短句） */
export async function runAssistantTask(request: AssistantTaskRequest): Promise<unknown> {
  if (!agentAvailable()) throw new Error(i18n.t('editor:module.assistant.unavailable'));
  const model = request.model ?? await getAgentModel();
  const result = await invoke<AgentTaskResult>('agent_task', {
    id: request.id ?? newTaskId(),
    task: request.task,
    input: request.input,
    topic: request.topic,
    model,
    lang: i18n.language?.startsWith('en') ? 'en' : 'zh',
    ...(request.bind ? { bind: request.bind } : {}),
    ...(request.skill ? { skill: request.skill } : {}),
  });
  if (!result || typeof result !== 'object') throw new Error(i18n.t('editor:module.assistant.noResult'));
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

/** 取消排队中或运行中的任务（那个任务按失败结束）；没有这个任务返回 false */
export async function cancelAssistantTask(id: string): Promise<boolean> {
  if (!agentAvailable()) return false;
  return Boolean(await invoke<boolean>('agent_task_cancel', { id }));
}
