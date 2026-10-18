/**
 * tools/truncate.ts — 截断与分页的尾行提示（贯穿六件工具的规矩之一）。
 *
 * 读工具一律有上限，但**截断必须说出来**：模型看不到「还有 N 条」就会把前 20 条当全部，
 * 转头告诉用户「库里就这些」。两个形状：条目清单按条数截（truncateList），长正文按字符分页
 * （paginateText），后者的字段名沿用 browse_library 第 3 档那套，模型已经会用了。
 */

import { countArg, spanArg } from './args.js';
import { pick } from './lang.js';
import type { McpUiLanguage } from './types.js';

export interface Truncated<T> {
  items: T[];
  total: number;
  note?: string;
}

/**
 * 按条数截断。hint 由调用方给，要写成「下一步怎么做」，例如「加 feed 或 period 缩小范围」（英文小写开头，如 "add feed or period to narrow it down"）；
 * lang 是尾行用哪种语言（hint 由调用方按同一语言给），不传按中文。
 */
export function truncateList<T>(
  items: readonly T[],
  limit: number,
  hint: string,
  lang: McpUiLanguage = 'zh',
): Truncated<T> {
  const total = items.length;
  if (total <= limit) return { items: [...items], total };
  return {
    items: items.slice(0, limit),
    total,
    note: pick(lang, {
      zh: `返回前 ${limit} 条，还有 ${total - limit} 条，${hint}`,
      en: `Showing the first ${limit}, ${total - limit} more; ${hint}`,
    }),
  };
}

export interface TextPage {
  text: string;
  offset: number;
  returned_chars: number;
  total_chars: number;
  has_more: boolean;
  next_offset?: number;
  note?: string;
}

/**
 * 长正文分页。offset / max_chars 从模型给的原始入参里归一（数字、数字字符串、越界都收），
 * 没读完就把下一段的起点摆出来并明说怎么接着读（lang 同 truncateList）。
 */
export function paginateText(
  full: string,
  args: { offset?: unknown; max_chars?: unknown },
  defaults: { maxChars: number; cap: number },
  lang: McpUiLanguage = 'zh',
): TextPage {
  const maxChars = countArg(args.max_chars, defaults.maxChars, defaults.cap);
  const offset = Math.min(spanArg(args.offset, 0, full.length), full.length);
  const slice = full.slice(offset, offset + maxChars);
  const end = offset + slice.length;
  const hasMore = end < full.length;
  return {
    text: slice,
    offset,
    returned_chars: slice.length,
    total_chars: full.length,
    has_more: hasMore,
    ...(hasMore
      ? {
        next_offset: end,
        note: pick(lang, {
          zh: `还没读完，把 next_offset=${end} 填进 offset 接着读`,
          en: `Not finished yet; pass next_offset=${end} as offset to keep reading`,
        }),
      }
      : {}),
  };
}

export type ListTier = 'full' | 'compact' | 'summary';

/** 按命中总数决定返回形态：≤full 平铺详情；≤compact 精简行；更多给分组概况 */
export function listTier(total: number, limits: { full: number; compact: number } = { full: 30, compact: 100 }): ListTier {
  if (total <= limits.full) return 'full';
  if (total <= limits.compact) return 'compact';
  return 'summary';
}
