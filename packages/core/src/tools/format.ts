/**
 * tools/format.ts — 读工具的精简 / 详细两档（贯穿六件工具的规矩之一）。
 *
 * 默认精简：模型多数时候只要名字和一行摘要，详细档是需要 ID、摘要、块 id 做后续操作时才要的。
 * 归一放这一层，工具函数只面对两个字面值。
 */

import { asString } from './args.js';

export type ToolFormat = 'concise' | 'detailed';

/** 只有明写 detailed（大小写不敏感）才是详细档，别的写法一律当精简 */
export function formatArg(args: Record<string, unknown>): ToolFormat {
  return asString(args.format).trim().toLowerCase() === 'detailed' ? 'detailed' : 'concise';
}
