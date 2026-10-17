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

// ── 读工具的 action（工具面 V3：七件统一显式选档）────────────────────────────

/** 读工具的一个 action：名字 + 一句「怎么调」（缺了或写错时整张列给模型，一次改对） */
export interface ReadAction {
  action: string;
  usage: { zh: string; en: string };
}

/** 整张 action 表的一行一行写法：`overview（…）/ list（…）` */
function actionTable(actions: readonly ReadAction[], lang: McpUiLanguage): string {
  return actions
    .map(item => (lang === 'en' ? `${item.action} (${item.usage.en})` : `${item.action}（${item.usage.zh}）`))
    .join(lang === 'en' ? '; ' : '；');
}

/**
 * action 入参 → 表里的一项。缺失或不在表里一律报错并列出全部 action 与各自要传什么——
 * 不猜：中转缓存着旧的工具清单，老对话会调出不带 action 的请求，报错要让它照着一次改对。
 */
export function readActionArg(
  tool: string,
  args: Record<string, unknown>,
  actions: readonly ReadAction[],
  lang: McpUiLanguage,
): string {
  const raw = asString(args.action).trim();
  const action = raw.toLowerCase();
  if (actions.some(item => item.action === action)) return action;
  const table = actionTable(actions, lang);
  throw new McpToolError(raw
    ? pick(lang, {
      zh: `${tool} 的 action「${raw}」认不出来。action 必传，可选：${table}。`,
      en: `Unrecognized ${tool} action "${raw}". action is required; options: ${table}.`,
    })
    : pick(lang, {
      zh: `${tool} 缺少 action 参数（必传），可选：${table}。`,
      en: `${tool} is missing the action parameter (required); options: ${table}.`,
    }));
}

/** 缺了必传参数：说清 action 要传什么，附一条照着就能调对的示例（没有示例就只说缺了谁） */
export function missingArgError(action: string, name: string, example: string, lang: McpUiLanguage): McpToolError {
  return new McpToolError(pick(lang, {
    zh: `action=${action} 要传 ${name}${example ? `，例如 ${example}` : ''}。`,
    en: `action=${action} needs ${name}${example ? `, for example ${example}` : ''}.`,
  }));
}

/** 这次 action 用不上、却传了值的参数名（action 与 format 不算：前者是选档，后者各档通用） */
export function unusedArgs(args: Record<string, unknown>, used: readonly string[]): string[] {
  const keep = new Set(['action', 'format', ...used]);
  return Object.entries(args)
    .filter(([name, value]) => !keep.has(name) && value !== undefined && value !== null && value !== '')
    .map(([name]) => name);
}

/** 「这次忽略了：xxx」——静默忽略会让模型以为答的是它问的那一问 */
export function ignoredArgsText(action: string, names: readonly string[], lang: McpUiLanguage): string | undefined {
  if (names.length === 0) return undefined;
  return pick(lang, {
    zh: `action=${action} 用不上这些参数，这次忽略了：${names.join('、')}。`,
    en: `action=${action} does not use these parameters; ignored this time: ${names.join(', ')}.`,
  });
}

/** 把「忽略了谁」作为 ignored 字段挂到返回对象上；没有可说的就原样返回 */
export async function withIgnored(result: Promise<unknown>, note?: string): Promise<unknown> {
  const value = await result;
  if (!note || !value || typeof value !== 'object') return value;
  return { ...(value as Record<string, unknown>), ignored: note };
}
