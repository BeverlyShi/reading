/**
 * tools/lang.ts — 工具层的中英取值（不引入 i18next：core 里要换语言的只是固定文字与给模型的规则）。
 *
 * 语言由宿主注入（McpToolDeps.uiLanguage，即 app 的界面语言）；同一处文字写成 `{ zh, en }` 两份，
 * 用时按语言取一份。
 */

import type { McpToolDeps, McpUiLanguage } from './types.js';

/** 一处文字的中英两份 */
export interface Bilingual<T = string> {
  zh: T;
  en: T;
}

/** 设置值 → 界面语言：只认 'en'，其余（读不到、写坏了）一律中文 */
export function normalizeUiLanguage(raw: unknown): McpUiLanguage {
  return raw === 'en' ? 'en' : 'zh';
}

/** 按语言取一份 */
export function pick<T>(lang: McpUiLanguage, text: Bilingual<T>): T {
  return lang === 'en' ? text.en : text.zh;
}

/** 现取宿主的界面语言再取一份（只要一处文字时省一行 await） */
export async function tr<T>(deps: Pick<McpToolDeps, 'uiLanguage'>, text: Bilingual<T>): Promise<T> {
  return pick(await deps.uiLanguage(), text);
}
