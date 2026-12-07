/**
 * 服务反向问界面的事（ops/ui.ts）：主题工具在服务里执行后（任务 14b），看图、画 PDF 无字页、导入还要界面做——
 * 服务进程没有 canvas，导入管线（抓取、解析、去重、收录订阅条目）也还在界面。
 * 实现原样借 mcpBridge/importDeps 那几件（界面执行工具时用的同一份）。
 */
import type { McpImportSource } from '@reading/core/tools';
import type { ServiceBridge } from '@reading/core/service';

type UiHandler = (args: unknown) => Promise<unknown>;

export function serveUiHandlers(bridge: ServiceBridge): void {
  const serve = (bridge as ServiceBridge & { serveUi?: (handlers: Record<string, UiHandler>) => void }).serveUi;
  if (!serve) return;
  const deps = async () => (await import('../mcpBridge/importDeps')).importMcpToolDeps;
  serve({
    'ui.imagePreview': async args => {
      const { bookId, maxEdge } = args as { bookId: string; maxEdge: number };
      return (await (await deps()).readImagePreview(bookId, maxEdge)) ?? null;
    },
    'ui.renderPdfPage': async args => {
      const { bookId, page, maxEdge } = args as { bookId: string; page: number; maxEdge: number };
      return (await (await deps()).renderPdfPage(bookId, page, maxEdge)) ?? null;
    },
    'ui.importInto': async args => {
      const { sources, destDir } = args as { sources: McpImportSource[]; destDir: string };
      return (await deps()).importInto(sources, destDir);
    },
  });
}
