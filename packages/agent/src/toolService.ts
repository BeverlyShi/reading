/**
 * 内置助手的主题工具交给知识库服务执行（任务 14b）。
 *
 * 桌面 app 里助手子进程有自己的服务端口（origin = agent，见 host.connectModelService）：browse_topics / manage_topics /
 * manage_files / edit_page（runsInService）经它的 tools.call 在服务里跑，写入记成 AI 改的；其余工具照旧经本地端口交给 app。
 * 命令行、评测台没有服务端口，一律走原来那条路。
 */
import type { ApiClient } from '@reading/core/api';
import { callServiceTool, runsInService, type McpToolDeps } from '@reading/core/tools';

let client: Pick<ApiClient, 'call'> | null = null;

/** host 接上服务端口后登记；null = 撤掉（测试） */
export function setToolServiceClient(next: Pick<ApiClient, 'call'> | null): void {
  client = next;
}

/** 包一层 callApp：服务能执行的调用交给服务 */
export function routeToolCalls(
  callApp: (tool: string, args: Record<string, unknown>) => Promise<unknown>,
): (tool: string, args: Record<string, unknown>) => Promise<unknown> {
  return (tool, args) => (client && runsInService(tool, args) ? callServiceTool(client, tool, args) : callApp(tool, args));
}

/**
 * 本进程依赖里要写库的那几件改经服务：助手只读连库（架构 v2），识字回写逐页文字走 books.savePages。
 * 没有服务端口（命令行、评测台）时照旧调原来的实现（只读库上会被 SQLite 拒绝，调用方只记一句日志）。
 */
export function serviceDeps(deps: McpToolDeps): McpToolDeps {
  const local = deps.saveBookPages;
  return {
    ...deps,
    saveBookPages: async (bookId, pages) => {
      if (client) {
        await client.call('books.savePages', { id: bookId, pages: pages.map(p => ({ page: p.page, text: p.text })) });
        return;
      }
      if (local) await local(bookId, pages);
    },
  };
}
