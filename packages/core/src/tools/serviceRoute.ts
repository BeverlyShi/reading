/**
 * 工具调用在知识库服务进程里执行（任务 14b 起主题与页面四件，架构 v2 任务 B5 起全部工具），以及调用方怎么经 tools.call 交给服务。
 *
 * 读走服务里的索引与库，写走服务的写入命令（撞写防护、按发起方记 AI 改动、意图日志）。
 * 发起方由连接认定：内置助手经自己的端口（agent），本地 MCP 与云端中转由主进程分别用 mcp、relay 的连接转交。
 * 只有界面做得了的几步（看图、画 PDF 页、导入、转写的准备步骤、现场、订阅目录与现抓全文）由服务反向问界面（ops/ui.ts）。
 *
 * 选路是纯函数，助手、主进程共用这一份；参数用工具的原名（助手独有的 import_file / check_maps 先经 baseToolCall 换名）。
 */
import { ApiError } from '../api/protocol.js';
import type { ApiClient } from '../api/client.js';
import { MCP_TOOLS } from './defs.js';
import { McpToolError } from './types.js';

/** 在服务里执行的工具：对外的全部工具 */
export const SERVICE_TOOLS: readonly string[] = MCP_TOOLS;

/** 服务回「工具层面的失败」时 details.reason 的值：调用方据此还原成给模型看的 McpToolError */
export const TOOL_ERROR_REASON = 'tool';

/** 这次调用交给服务执行吗（不认识的工具名留给调用方自己报错） */
export function runsInService(tool: string, _args?: Record<string, unknown>): boolean {
  return SERVICE_TOOLS.includes(tool);
}

/**
 * 经服务执行一件工具：工具层面的失败（参数不对、找不到页、撞写）还原成 McpToolError，文字原样给模型；
 * 其余错误（服务没起来、超时）照抛。
 */
export async function callServiceTool(
  client: Pick<ApiClient, 'call'>,
  tool: string,
  args: Record<string, unknown>,
  opts?: { signal?: AbortSignal },
): Promise<unknown> {
  try {
    return await client.call('tools.call', { name: tool, args }, opts);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'precondition_failed' && e.details?.reason === TOOL_ERROR_REASON) {
      throw new McpToolError(e.message);
    }
    throw e;
  }
}
