/**
 * tools/pending.ts — 还没实现的工具统一报「在开发中」。
 *
 * 工具面 V2 的六件一次性注册进清单（Claude 桌面版装一次 .mcpb 就能看全），实现分五批落地。
 * 中间这段时间模型会看到一件尚未接线的工具并调它——不给话就只能拿到一句技术错误，它会转头
 * 去试别的工具凑答案。这里给一句人话：说清在哪一批、别拿别的工具替代。
 *
 * **每批实现一件就从 PENDING_TOOLS 删一行**，表空了本文件随之删掉。
 */

import { McpToolError } from './types.js';

/** 工具名 → 它排在第几批（见 docs/需求-MCP工具面V2-PRD-20260921.md §九） */
export const PENDING_TOOLS: Record<string, number> = {
  check_feeds: 1,
  manage_feeds: 1,
  browse_topics: 2,
  manage_topics: 3,
  edit_page: 4,
  get_relation_map: 5,
};

/** 还没实现的工具被调到时说的那句话（批次号取自 PENDING_TOOLS，名字不在表里按批 0 说） */
export function pendingToolError(tool: string): McpToolError {
  const batch = PENDING_TOOLS[tool] ?? 0;
  return new McpToolError(
    `工具「${tool}」还在开发中（MCP 工具面 V2 · 批 ${batch}），本版本暂不可用；`
    + '请如实告诉用户，不要改用别的工具替代。',
  );
}
