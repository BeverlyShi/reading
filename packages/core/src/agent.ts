/**
 * agent.ts — 内置助手对外的纯类型：界面事件、问卷、页面卡片、子进程消息约定。
 *
 * 放在 core 是因为三方都要认：助手子进程（packages/agent）、Electron 主进程（packages/desktop）、
 * 界面（src/）。这里只有类型和常量，不带任何运行时依赖。
 */

export type PageChangeAction = 'create' | 'edit' | 'delete';

export interface PageChange {
  action: PageChangeAction;
  /** wiki 根目录下的相对路径，界面用它打开页面 */
  path: string;
  title: string;
  /** 页面类型：总结 / 概念 / 实体 / 速递 / 主题 */
  kind?: string;
  /** 改了哪儿：界面打开页面后滚到这段文字并高亮（整页重写、改模块时没有） */
  anchor?: string;
}

export interface AskQuestion {
  question: string;
  /** 给几个选项；用户也可以不选、自己写 */
  options?: string[];
  /** 可以多选 */
  multiple?: boolean;
}

/** 每题一个答案：单选/自己写是字符串，多选是数组；null = 用户跳过了这题 */
export type AskAnswer = string | string[] | null;

export type WenjiErrorKind = 'missing_key' | 'invalid_key' | 'quota' | 'network' | 'other';

export type WenjiEvent =
  /** 回复逐字出现 */
  | { type: 'text'; delta: string }
  /** 可折叠的「思考」 */
  | { type: 'thinking'; delta: string }
  /** 活动行：「正在查订阅…」 */
  | { type: 'tool_start'; id: string; tool: string; args: Record<string, unknown> }
  /** 活动行：完成或报错 */
  | { type: 'tool_end'; id: string; tool: string; ok: boolean; error?: string }
  /** 回复末尾的页面卡片（建了或改了一页；删除不出卡） */
  | { type: 'page_change'; change: PageChange }
  /** 执行命令前的确认条 */
  | { type: 'confirm_request'; id: string; command: string }
  /** 问卷卡 */
  | { type: 'question'; id: string; questions: AskQuestion[] }
  /** 「正在整理较早内容…」 */
  | { type: 'compaction_start' }
  /** 分隔线「较早内容已整理」 */
  | { type: 'compaction_end'; ok: boolean; error?: string }
  /** 一行小字「正在重试」 */
  | { type: 'retry'; attempt: number; maxAttempts: number; error: string }
  /** 缺 key / key 无效出「填 key」卡，其余出报错行 */
  | { type: 'error'; kind: WenjiErrorKind; message: string }
  /** Pi 不会再自动继续：停止按钮变回发送 */
  | { type: 'done'; aborted: boolean; tokens: number; cost: number };

export const AGENT_MODEL_IDS = ['deepseek-flash', 'deepseek-v4-pro'] as const;
export type AgentModelId = (typeof AGENT_MODEL_IDS)[number];

// ── 打开老会话时回放给界面的记录 ───────────────────────────────────────────

export type AgentHistoryItem =
  | { kind: 'user'; text: string }
  | { kind: 'assistant'; text: string; thinking?: string }
  | { kind: 'tool'; id: string; tool: string; args: Record<string, unknown>; ok: boolean; error?: string }
  | { kind: 'page'; change: PageChange }
  | { kind: 'compaction' };

export interface AgentSessionInfo {
  path: string;
  title: string;
  /** 毫秒时间戳 */
  modified: number;
}

// ── Electron 主进程 ↔ 助手子进程 ──────────────────────────────────────────

export interface AgentStartOptions {
  /** 新对话，或打开某个会话文件 */
  session: 'new' | { open: string };
  model: AgentModelId;
  apiKey?: string;
  allowBash: boolean;
}

export type AgentHostRequest =
  | { op: 'start'; options: AgentStartOptions }
  | { op: 'send'; text: string }
  | { op: 'stop' }
  | { op: 'answer'; id: string; value: boolean | AskAnswer[] | null }
  | { op: 'setModel'; model: AgentModelId }
  | { op: 'close' }
  | { op: 'list' }
  | { op: 'rename'; path: string; name: string }
  | { op: 'delete'; path: string };

/** start 的回复 */
export interface AgentStarted {
  sessionPath: string | null;
  model: AgentModelId;
  history: AgentHistoryItem[];
}

export type AgentHostMessage =
  | { type: 'ready' }
  | { type: 'reply'; reqId: number; ok: true; result: unknown }
  | { type: 'reply'; reqId: number; ok: false; error: string; code?: string }
  | { type: 'event'; event: WenjiEvent };
