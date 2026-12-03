/**
 * taskPrompt.ts — 后台任务（模块请助手做事，学习路线批 2）的提示词与错误文案，纯函数便于单测。
 *
 * 任务是只读的：助手只读需要的文件、网页，结果用 submit_result 交回（格式由工具参数约束，见 tools/submitResult.ts），
 * 不从回复文字里解析。没调过 submit_result 就结束算失败。
 */

import type { Lang } from './prompt.js';

export interface TaskPromptInput {
  task: string;
  input?: unknown;
  /** 主题目录（相对 wiki 根）；不在主题里为 null */
  topic: string | null;
}

/** 任务点名的技能：正文（去掉 frontmatter）与所在目录（附属文件按需读） */
export interface TaskSkill {
  name: string;
  body: string;
  dir: string;
}

/** 超时：到点就中止，算失败 */
export const TASK_TIMEOUT_MS = 5 * 60_000;
/** 同时最多跑几个任务，多的排队 */
export const TASK_MAX_CONCURRENT = 2;

export type TaskErrorKind = 'timeout' | 'cancelled' | 'noResult' | 'duplicate' | 'noSkill';

const ERRORS: Record<Lang, Record<TaskErrorKind, string>> = {
  zh: {
    timeout: '助手做这件事超过了 5 分钟，已停止',
    cancelled: '任务已取消',
    noResult: '助手没有交回结果',
    noSkill: '找不到任务要用的技能',
    duplicate: '同一个任务号的任务已经在跑了',
  },
  en: {
    timeout: 'The assistant took longer than 5 minutes and was stopped',
    cancelled: 'The task was cancelled',
    noResult: "The assistant didn't hand back a result",
    noSkill: "The skill this task needs can't be found",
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
export function buildTaskPrompt(req: TaskPromptInput, lang: Lang = 'zh', skill?: TaskSkill | null): string {
  const hasInput = req.input !== undefined && req.input !== null;
  const skillPart = skill
    ? (lang === 'en'
      ? ['', `## Skill: ${skill.name}`, '', `Follow this skill. Its folder is \`${skill.dir}\`; read the files it mentions there when needed.`, '', skill.body.trim()]
      : ['', `## 技能：${skill.name}`, '', `照这个技能做。技能目录是 \`${skill.dir}\`，里面提到的附属文件按需读。`, '', skill.body.trim()])
    : [];
  if (lang === 'en') {
    return [
      'You are working in the background on behalf of an interactive module on a page. Nobody is watching and you cannot ask the user anything.',
      '',
      req.topic
        ? `- The module's topic folder is \`${req.topic}/\` (relative to the wiki root). Read only the files you need for this task; don't read through the whole topic.`
        : '- The module is not inside any topic.',
      '- This is a read-only task: you cannot write files, change the library or run commands. Use fetch_url to read web pages when needed.',
      '- When you are done, hand the result back with submit_result (its parameters are the result format). The task only counts as done once you have called it; anything written in your reply does not reach the module. Afterwards just say one short line.',
      ...skillPart,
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
    '- 做完后用 submit_result 交回结果（参数格式就是结果格式）。调过它才算完成，写在回复里的内容模块收不到；交完简短说一句即可。',
    ...skillPart,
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
