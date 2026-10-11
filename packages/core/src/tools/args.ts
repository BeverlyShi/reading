/**
 * tools/args.ts — 工具入参归一与出参裁剪（从 mcpBridgeService.ts 搬）。
 *
 * 模型给的参数什么形状都有：数字写成字符串、snake_case 抄成 camelCase、该给数组给了单值。
 * 归一在这一层做完，工具函数只面对干净的值。
 */

import { McpToolError, type McpUiLanguage } from './types.js';
import { pick } from './lang.js';

/** 单条正文上限：书内 chunk 最长千余字，2000 足够容下整段，又拦得住整本书被拖回去 */
export const TEXT_MAX_CHARS = 2000;

export function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map(asString).map(item => item.trim()).filter(Boolean);
}

/** 条数：认数字也认数字字符串，缺省/非数字取默认值，越界夹回 [1, max]（同 toolRuntime 的口径） */
export function countArg(value: unknown, fallback: number, max: number): number {
  const text = typeof value === 'number' ? value : asString(value).trim();
  const raw = text === '' ? Number.NaN : Number(text);
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(1, Math.min(Math.floor(raw), max));
}

/** 跨度：与 countArg 同口径，只是下限放到 0（前后各取 0 块 = 只要命中块本身，是个合法要求） */
export function spanArg(value: unknown, fallback: number, max: number): number {
  const text = typeof value === 'number' ? value : asString(value).trim();
  const raw = text === '' ? Number.NaN : Number(text);
  if (!Number.isFinite(raw)) return fallback;
  return Math.max(0, Math.min(Math.floor(raw), max));
}

/** 布尔参数：JSON 的 true 之外，模型也会给 'true' / 1 / 'yes'，都当真 */
export function boolArg(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1;
  return ['true', '1', 'yes'].includes(asString(value).trim().toLowerCase());
}

/** 必填字符串参数：两种写法都收（薄桥用 snake_case，模型偶尔会抄成 camelCase） */
export function requiredArg(args: Record<string, unknown>, snake: string, camel: string, lang: McpUiLanguage = 'zh'): string {
  const value = asString(args[snake]).trim() || asString(args[camel]).trim();
  if (!value) throw new McpToolError(pick(lang, { zh: `缺少 ${snake} 参数`, en: `Missing the ${snake} argument` }));
  return value;
}

export function clip(text: string, max = TEXT_MAX_CHARS): string {
  const trimmed = text.trim();
  return trimmed.length > max ? `${trimmed.slice(0, max)}…` : trimmed;
}

export function isoTime(ms: number | undefined): string | undefined {
  if (!ms || !Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}
