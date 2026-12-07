/**
 * 哪些工具调用在知识库服务进程里执行（任务 14b），以及调用方怎么经 tools.call 交给服务。
 *
 * 主题与页面那四件（browse_topics / manage_topics / manage_files / edit_page）整件在服务里跑：
 * 读走服务里的索引，写走服务的写入命令（撞写防护、按发起方记 AI 改动、意图日志）。
 * 发起方由连接认定：内置助手经自己的端口（agent），本地 MCP 与云端中转由主进程分别用 mcp、relay 的连接转交。
 * 例外：edit_page 写速递（kind=速递）还归界面（订阅与速递任务 16 才进服务）。
 *
 * 选路是纯函数，助手、主进程、界面共用这一份；参数用工具的原名（助手独有的 import_file / check_maps 先经 baseToolCall 换名）。
 */
import { ApiError } from '../api/protocol.js';
import type { ApiClient } from '../api/client.js';
import { asString } from './args.js';
import { McpToolError } from './types.js';

/** 在服务里执行的工具 */
export const SERVICE_TOOLS = ['browse_topics', 'manage_topics', 'manage_files', 'edit_page'] as const;

/** 服务回「工具层面的失败」时 details.reason 的值：调用方据此还原成给模型看的 McpToolError */
export const TOOL_ERROR_REASON = 'tool';

/** 同 editPage.isDigestKind（那边牵着整份 edit_page，这里只要这一条口径） */
function isDigestKindArg(kind: unknown): boolean {
  return /速递|digest|briefing/i.test(asString(kind));
}

/** 这次调用交给服务执行吗 */
export function runsInService(tool: string, args: Record<string, unknown>): boolean {
  if (!(SERVICE_TOOLS as readonly string[]).includes(tool)) return false;
  // 写速递：订阅页靠界面里的速递实现刷新，等订阅与速递进服务（任务 16）再挪
  if (tool === 'edit_page' && isDigestKindArg(args.kind)) return false;
  return true;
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
