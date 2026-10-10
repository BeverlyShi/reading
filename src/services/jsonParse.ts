/**
 * jsonParse.ts — LLM 返回 JSON 的多级容错解析（C1/C3 共用）
 *
 * 模型常把 JSON 包在 markdown 围栏里、或多写尾逗号、或夹带说明文字。
 * 解析顺序：剥围栏 → 直接 parse → 正则抓第一个 {...} → 去尾逗号再 parse。
 * 全部失败抛错，由调用方决定降级/提示。
 */

import i18n from '@/i18n';

/** 宽松解析 LLM 返回的 JSON 对象；彻底失败抛 Error。 */
export function parseJsonLoose<T>(text: string): T {
  let s = text.trim();
  // 1) 剥掉 markdown 代码围栏 ```json ... ``` / ``` ... ```
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) s = fence[1].trim();

  const tryParse = (str: string): T | null => {
    try { return JSON.parse(str) as T; } catch { return null; }
  };

  // 2) 直接 parse
  let parsed = tryParse(s);
  // 3) 正则抓取第一个 {...} JSON 块
  if (!parsed) {
    const match = s.match(/\{[\s\S]*\}/);
    if (match) parsed = tryParse(match[0]);
  }
  // 4) 去掉对象/数组里的尾逗号后再试（模型偶尔多写逗号）
  if (!parsed) {
    const match = s.match(/\{[\s\S]*\}/);
    if (match) parsed = tryParse(match[0].replace(/,(\s*[}\]])/g, '$1'));
  }

  if (!parsed) throw new Error(i18n.t('app:ai.jsonParseFailed'));
  return parsed;
}
