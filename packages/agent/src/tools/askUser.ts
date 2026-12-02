/**
 * askUser.ts — ask_user：模型需要用户做选择时问一下，界面出问卷卡，答完收起。
 *
 * 只在对话里有人能答时才有这件工具（后台任务、评测里没有）：模型这时应把问题写在回复里。
 */

import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

import type { Lang } from '../prompt.js';

import type { AskAnswer, AskQuestion } from '@reading/core/agent';

export type { AskAnswer, AskQuestion };

export type AskHandler = (questions: AskQuestion[], signal?: AbortSignal) => Promise<AskAnswer[] | null>;

export const ASK_USER_TOOL = 'ask_user';

const DESCRIPTION: Record<Lang, string> = {
  zh: '向用户提问，让用户做选择或补充信息。只在真的要用户决定时用：比如几个同名主题拿不准是哪个、要写进哪个主题、要不要覆盖。能自己查到的先查，不要为了确认用户已经说清楚的事来问。一次最多 4 个问题，每题给 2–5 个简短选项；用户也可以不选、自己写，或者跳过。几个选项可以同时成立时（比如要写进哪几个主题、要导入哪几篇、要保留哪几项）把 multiple 设成 true 让用户多选，不要拆成几道是非题；只能选一个时才用单选。',
  en: 'Ask the user to choose or fill in something. Use it only when the user really has to decide: several Topics with the same name, which Topic to write into, whether to overwrite. Look things up yourself first, and don\'t ask to confirm what the user already said. At most 4 questions, each with 2–5 short options; the user may also type their own answer or skip. When several options can apply at once (which Topics to write into, which items to import or keep), set multiple: true so the user can pick several, instead of splitting it into yes/no questions; use single choice only when exactly one answer makes sense.',
};

const parameters = Type.Object({
  questions: Type.Array(
    Type.Object({
      question: Type.String({ description: '问题，一句话' }),
      options: Type.Optional(Type.Array(Type.String(), { description: '2–5 个简短选项' })),
      multiple: Type.Optional(Type.Boolean({ description: '选项可以同时成立时设 true，让用户多选；默认单选' })),
    }),
    { minItems: 1, maxItems: 4 },
  ),
});

export function askUserTool(ask: AskHandler, lang: Lang): ToolDefinition {
  return {
    name: ASK_USER_TOOL,
    label: ASK_USER_TOOL,
    description: DESCRIPTION[lang],
    parameters,
    executionMode: 'sequential',
    async execute(_toolCallId, params, signal) {
      const questions = ((params as { questions?: AskQuestion[] }).questions ?? []).slice(0, 4);
      if (questions.length === 0) throw new Error('questions 不能为空');
      const answers = await ask(questions, signal);
      if (!answers) {
        return { content: [{ type: 'text', text: lang === 'en' ? 'The user dismissed the questions without answering.' : '用户没有回答，关掉了问题。' }], details: { questions, answers: null } };
      }
      const pairs = questions.map((q, i) => ({ question: q.question, answer: answers[i] ?? null }));
      return { content: [{ type: 'text', text: JSON.stringify(pairs) }], details: { questions, answers } };
    },
  } as ToolDefinition;
}
