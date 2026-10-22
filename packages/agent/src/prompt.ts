/**
 * prompt.ts — 深读助手的系统提示词开头段。
 *
 * 换掉的是 Pi 默认的开头段（它讲的是「写代码的助手」，还带一段 Pi 自己的文档路径）。换掉后 Pi 不再列它的
 * 工具规则，所以工具怎么用要在开头段里写全。Pi 仍会在后面接上：wiki 根目录的 CLAUDE.md（project_context）、
 * 可用的 skill 清单、当前目录。
 *
 * 开头段的正文放在配置目录的 SYSTEM.md / SYSTEM.en.md（见 config.ts），这里只拼上运行信息那一行。
 */

import { readSystemPromptBase } from './config.js';

export type Lang = 'zh' | 'en';

function today(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** 系统提示词开头段 + 运行信息（日期、时区、界面语言：check_feeds 判「今天」靠它） */
export function systemPrompt(lang: Lang, now: Date = new Date()): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const info = lang === 'en'
    ? `Today is ${today(now)} (local time zone ${zone}). Interface language: English.`
    : `今天是 ${today(now)}（本机时区 ${zone}）。界面语言：中文。`;
  return `${readSystemPromptBase(lang)}\n\n${info}`;
}
