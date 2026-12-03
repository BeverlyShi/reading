/**
 * submitResult.ts — submit_result：把结果交回给 app（学习计划改版批 1）。
 *
 * 只在绑定了结果去处的会话里有（后台任务、模块打开的对话）；平时聊天的工具清单里没有。
 * 参数格式就是结果格式（@reading/core/assessment 的 RESULT_SCHEMAS），执行时再用 validateResult 查一遍，
 * 不合格把逐条错误交回模型改。合格就交给 submit 回调（后台任务记下来当任务结果；对话发 result 事件给界面），
 * 本工具不写任何文件：数据只由 app 写。同一会话可以多次调用，以最后一次为准。
 */

import type { ToolDefinition } from '@earendil-works/pi-coding-agent';
import { RESULT_SCHEMAS, resultFromParams, validateResult, type ResultKind } from '@reading/core/assessment';

import type { Lang } from '../prompt.js';

export const SUBMIT_RESULT_TOOL = 'submit_result';

const WHAT: Record<ResultKind, Record<Lang, string>> = {
  quiz: {
    zh: '这次要交的是自测题：questions 按顺序，单选题写 options / answer（正确选项下标，从 0 起）/ explain，简答题只写题目；每题尽量写 source（出处）。',
    en: 'This result is a self-check quiz: questions in order; choice questions need options / answer (index of the correct option, from 0) / explain, short-answer questions only the question; give a source for each where you can.',
  },
  'notes-prompts': {
    zh: '这次要交的是笔记题：prompts 按顺序，每题写题目和 hint（写作提示），尽量写 source（出处）。',
    en: 'This result is a set of note prompts: prompts in order, each with the question and a hint on what to write; give a source where you can.',
  },
  grade: {
    zh: '这次要交的是批改结论：verdict（pass 通过 / revise 需要修改）、summary（一句话结论）、comments（每题一句意见，ref 写题号）。用户申辩后改判就再调一次，以最后一次为准。',
    en: 'This result is a grading verdict: verdict (pass / revise), summary (one sentence), comments (one per question, ref = question id). If you change the verdict after the user disputes it, call again; the last call counts.',
  },
  json: {
    zh: '这次的结果没有固定格式：把要交给模块的结果放进 result（任意 JSON 值）。',
    en: 'This result has no fixed shape: put whatever the module needs into result (any JSON value).',
  },
};

const LEAD: Record<Lang, string> = {
  zh: '把结果交回给 app：这次对话 / 任务的结果只能用它交，写在回复里 app 收不到。参数格式就是结果格式，格式不对会报错，照错误改了再交。可以多次调用，以最后一次为准。',
  en: "Hand the result back to the app: this is the only way to deliver this conversation's or task's result; the app can't read results written in your reply. The parameters are the result format; if they don't fit, you get an error, fix it and call again. You may call more than once; the last call counts.",
};

const DONE: Record<Lang, string> = {
  zh: '已记录。',
  en: 'Recorded.',
};

/** submit：收下一份已校验、整理过的结果 */
export function submitResultTool(kind: ResultKind, lang: Lang, submit: (value: unknown) => void): ToolDefinition {
  return {
    name: SUBMIT_RESULT_TOOL,
    label: SUBMIT_RESULT_TOOL,
    description: `${LEAD[lang]}${lang === 'en' ? ' ' : ''}${WHAT[kind][lang]}`,
    parameters: RESULT_SCHEMAS[kind],
    executionMode: 'sequential',
    async execute(_toolCallId, params) {
      const checked = validateResult(kind, resultFromParams(kind, params), lang);
      if (!checked.ok) {
        const head = lang === 'en' ? 'The result was not recorded. Fix these and call again:' : '结果没有记下。改好这些再交：';
        throw new Error(`${head}\n- ${checked.errors.join('\n- ')}`);
      }
      submit(checked.value);
      return { content: [{ type: 'text', text: DONE[lang] }], details: { kind } };
    },
  } as ToolDefinition;
}
