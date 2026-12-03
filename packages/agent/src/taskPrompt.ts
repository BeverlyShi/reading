/**
 * taskPrompt.ts — 后台任务（模块请助手做事，学习路线批 2）的提示词与结果解析，纯函数便于单测。
 *
 * 任务是只读的：助手只读需要的文件、网页，最后只输出一个 ```json 代码块交回结果。
 * 解析口径：取最后一条助手消息里最后一个 json 代码块；没有代码块就整段试解析；解析不了算失败。
 */

import type { AgentTaskResult } from '@reading/core/agent';

import type { Lang } from './prompt.js';

export interface TaskPromptInput {
  task: string;
  input?: unknown;
  /** 主题目录（相对 wiki 根）；不在主题里为 null */
  topic: string | null;
}

/** 超时：到点就中止，算失败 */
export const TASK_TIMEOUT_MS = 5 * 60_000;
/** 同时最多跑几个任务，多的排队 */
export const TASK_MAX_CONCURRENT = 2;

/** 解析失败时带出的原文最多这么多字 */
const SNIPPET_MAX = 200;

export type TaskErrorKind = 'timeout' | 'cancelled' | 'empty' | 'notJson' | 'duplicate';

const ERRORS: Record<Lang, Record<TaskErrorKind, string>> = {
  zh: {
    timeout: '助手做这件事超过了 5 分钟，已停止',
    cancelled: '任务已取消',
    empty: '助手没有给出结果',
    notJson: '助手的结果不是 JSON',
    duplicate: '同一个任务号的任务已经在跑了',
  },
  en: {
    timeout: 'The assistant took longer than 5 minutes and was stopped',
    cancelled: 'The task was cancelled',
    empty: "The assistant didn't return a result",
    notJson: "The assistant's result isn't JSON",
    duplicate: 'A task with the same id is already running',
  },
};

export function taskErrorText(kind: TaskErrorKind, lang: Lang = 'zh'): string {
  return ERRORS[lang][kind];
}

/** 比内容里最长的一串反引号再多一个（至少三个），代码块不会被内容截断 */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map(m => m[0].length));
  return '`'.repeat(Math.max(3, longest + 1));
}

function jsonBlock(value: unknown): string {
  const json = JSON.stringify(value, null, 2);
  const fence = fenceFor(json);
  return `${fence}json\n${json}\n${fence}`;
}

/** 发给助手的那一句：固定说明 + 任务 + 输入 */
export function buildTaskPrompt(req: TaskPromptInput, lang: Lang = 'zh'): string {
  const hasInput = req.input !== undefined && req.input !== null;
  if (lang === 'en') {
    return [
      'You are working in the background on behalf of an interactive module on a page. Nobody is watching and you cannot ask the user anything.',
      '',
      req.topic
        ? `- The module's topic folder is \`${req.topic}/\` (relative to the wiki root). Read only the files you need for this task; don't read through the whole topic.`
        : '- The module is not inside any topic.',
      '- This is a read-only task: you cannot write files, change the library or run commands. Use fetch_url to read web pages when needed.',
      '- When you are done, output exactly one ```json code block containing the result for the module (any JSON value), and nothing outside it.',
      '',
      '## Task',
      '',
      req.task.trim(),
      '',
      '## Input',
      '',
      hasInput ? jsonBlock(req.input) : '(none)',
    ].join('\n');
  }
  return [
    '你在后台替页面里的一个交互模块做一件事，没有人看着，也不能向用户提问。',
    '',
    req.topic
      ? `- 模块所在的主题目录：\`${req.topic}/\`（相对 wiki 根目录）。只读和这件事相关的文件，不要通读整个主题。`
      : '- 这个模块不在任何主题里。',
    '- 这是只读任务：不能写文件、不能改资料库、不能执行命令。需要读网页用 fetch_url。',
    '- 做完后只输出一个 ```json 代码块，里面是交回给模块的结果（任意 JSON），代码块外面不要写别的。',
    '',
    '## 任务',
    '',
    req.task.trim(),
    '',
    '## 输入',
    '',
    hasInput ? jsonBlock(req.input) : '（没有）',
  ].join('\n');
}

const JSON_BLOCK_RE = /(`{3,})[ \t]*json[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*\1(?!`)/gi;

function snippet(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > SNIPPET_MAX ? `${flat.slice(0, SNIPPET_MAX)}…` : flat;
}

/** 从助手的最后一段话里取结果：最后一个 json 代码块；没有代码块就整段试解析 */
export function extractTaskJson(text: string, lang: Lang = 'zh'): AgentTaskResult {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, error: taskErrorText('empty', lang) };
  const blocks = [...trimmed.matchAll(JSON_BLOCK_RE)];
  const source = blocks.length > 0 ? blocks[blocks.length - 1][2] : trimmed;
  try {
    return { ok: true, value: JSON.parse(source) as unknown };
  } catch {
    const sep = lang === 'en' ? ': ' : '：';
    return { ok: false, error: `${taskErrorText('notJson', lang)}${sep}${snippet(trimmed)}` };
  }
}

interface RawPart {
  type?: string;
  text?: string;
}

/** 会话里最后一条助手消息：正文与（出错时的）错误；没有助手消息返回 null */
export function finalAssistant(messages: readonly unknown[]): { text: string; error?: string; aborted?: boolean } | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const raw = messages[i] as Record<string, unknown> | null;
    if (!raw || raw.role !== 'assistant') continue;
    const parts = Array.isArray(raw.content) ? (raw.content as RawPart[]) : [];
    const text = typeof raw.content === 'string'
      ? raw.content
      : parts.filter(p => p.type === 'text').map(p => p.text ?? '').join('');
    return {
      text,
      ...(raw.stopReason === 'error' ? { error: typeof raw.errorMessage === 'string' && raw.errorMessage ? raw.errorMessage : 'error' } : {}),
      ...(raw.stopReason === 'aborted' ? { aborted: true } : {}),
    };
  }
  return null;
}
