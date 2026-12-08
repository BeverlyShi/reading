/**
 * dateRollover.ts — 跨天的对话补报日期。
 *
 * 系统提示词里的「今天是 …」在开会话时定下，整段对话不变（改了会让模型服务的前缀缓存整段失效）。
 * 对话开着过了零点，check_feeds 判「今天」、写速递日期就会差一天。所以每轮发问前比一下：
 * 日期和上次告诉模型的不一样，就在这一轮附一句「今天已经是 …」，之后以它为准。没变就什么都不加。
 */

import type { ExtensionFactory } from '@earendil-works/pi-coding-agent';

import { localDate, type Lang } from '../prompt.js';

export const DATE_NOTE_TYPE = 'wenji_date';

/** 日期变了返回那一句，没变返回 null（纯函数，便于单测） */
export function dateNote(announced: string, now: Date, lang: Lang): string | null {
  const today = localDate(now);
  if (today === announced) return null;
  return lang === 'en'
    ? `[The date has changed since this chat started: today is now ${today}. Use this date from now on.]`
    : `[对话开始后日期变了：今天已经是 ${today}，之后以这个日期为准。]`;
}

/** startedAt：系统提示词里写的那一天对应的时刻 */
export function dateRolloverExtension(lang: Lang, startedAt: Date, now: () => Date = () => new Date()): ExtensionFactory {
  let announced = localDate(startedAt);
  return pi => {
    pi.on('before_agent_start', () => {
      const at = now();
      const note = dateNote(announced, at, lang);
      if (!note) return undefined;
      announced = localDate(at);
      return { message: { customType: DATE_NOTE_TYPE, content: note, display: false } };
    });
  };
}
