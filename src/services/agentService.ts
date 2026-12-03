/**
 * agentService.ts — 内置助手的界面这一端：调主进程的 agent_* 命令、收 agent-event 事件。
 *
 * 助手只在 Electron 版里有（主进程起助手子进程，见 packages/desktop/src/agentHost.ts）；Tauri 版没有这些命令。
 * 两个偏好（上次选的模型、「执行命令」开关）存在 settings 表。
 */

import type { AgentAttachment, AgentContext, AgentModelId, AgentQuote, AgentSessionInfo, AgentStarted, AskAnswer, WenjiEvent } from '@reading/core/agent';
import type { ResultBinding } from '@reading/core/assessment';
import { AGENT_MODEL_IDS } from '@reading/core/agent';
import { invoke, listen } from '@/platform';
import { getDb } from './db';

export const agentAvailable = (): boolean => typeof window !== 'undefined' && 'wenji' in window;

export const DEFAULT_AGENT_MODEL: AgentModelId = 'deepseek-flash';

/** 下拉显示名（产品名，不翻译） */
export const AGENT_MODEL_LABELS: Record<AgentModelId, string> = {
  'deepseek-flash': 'V4.1 Flash',
  'deepseek-v4-pro': 'V4 Pro',
};

/** 主进程报「缺 key」时错误消息带的前缀 */
const MISSING_KEY_PREFIX = 'missing_key:';

export class AgentMissingKeyError extends Error {}

function rethrow(e: unknown): never {
  const message = e instanceof Error ? e.message : String(e);
  if (message.includes(MISSING_KEY_PREFIX)) throw new AgentMissingKeyError(message);
  throw e instanceof Error ? e : new Error(message);
}

async function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (e) {
    rethrow(e);
  }
}

/** 对话里默认就能写代码、执行命令（macOS 上关在沙箱里，命令直接执行不逐条问），不设开关 */
/** bind：新对话的结果去处（模块打开的对话，见 @reading/core/assessment 的 ResultBinding） */
export function startAgent(opts: { open?: string; model: AgentModelId; bind?: ResultBinding }): Promise<AgentStarted> {
  return call<AgentStarted>('agent_start', { ...opts, allowBash: true });
}
export const sendToAgent = (text: string, attachments: AgentAttachment[] = [], quote?: AgentQuote | null, context?: AgentContext | null) =>
  call<void>('agent_send', { text, attachments, ...(quote ? { quote } : {}), ...(context ? { context } : {}) });
export const stopAgent = () => call<void>('agent_stop');
export const answerAgent = (id: string, value: boolean | 'session' | AskAnswer[] | null) => call<void>('agent_answer', { id, value });
export const setAgentModel = (model: AgentModelId) => call<void>('agent_set_model', { model });
export const closeAgent = () => call<void>('agent_close');
export const listAgentSessions = () => call<AgentSessionInfo[]>('agent_list_sessions');
export const renameAgentSession = (path: string, name: string) => call<void>('agent_rename_session', { path, name });
export const deleteAgentSession = (path: string) => call<void>('agent_delete_session', { path });

export function onAgentEvent(handler: (event: WenjiEvent) => void): Promise<() => void> {
  return listen<WenjiEvent>('agent-event', e => handler(e.payload));
}

// ── 偏好 ────────────────────────────────────────────────────────────────

const MODEL_KEY = 'agent_model';

async function readSetting(key: string): Promise<string | undefined> {
  if (!agentAvailable()) return undefined;
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>('SELECT value FROM settings WHERE key = ?', [key]);
  return rows[0]?.value;
}

async function writeSetting(key: string, value: string): Promise<void> {
  if (!agentAvailable()) return;
  const db = await getDb();
  await db.execute(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value],
  );
}

export async function getAgentModel(): Promise<AgentModelId> {
  const v = await readSetting(MODEL_KEY).catch(() => undefined);
  return (AGENT_MODEL_IDS as readonly string[]).includes(v ?? '') ? (v as AgentModelId) : DEFAULT_AGENT_MODEL;
}
export const saveAgentModel = (model: AgentModelId) => writeSetting(MODEL_KEY, model);

