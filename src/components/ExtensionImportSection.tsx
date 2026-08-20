import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { isTauri } from '@/services/env';

interface ExtensionEndpoint {
  token: string;
  port: number;
}

/**
 * 本机接入的连接信息（端口 + token），浏览器插件与 Claude 桌面版的 MCP 扩展共用同一个 token。
 * Rust 侧首启生成 token 并落盘，这里只读，
 * 通道没起来（端口全被占）时命令报错，展示提示而不是空白。
 */
export function ExtensionImportSection() {
  const [endpoint, setEndpoint] = useState<ExtensionEndpoint | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!isTauri()) return;
    let cancelled = false;
    invoke<string>('get_extension_import_token')
      .then(json => {
        if (!cancelled) setEndpoint(JSON.parse(json) as ExtensionEndpoint);
      })
      .catch(err => {
        if (!cancelled) setError(String(err));
      });
    return () => { cancelled = true; };
  }, []);

  return (
    <div>
      <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-2">浏览器插件 · 连接信息</p>
      {endpoint ? (
        <>
          <div className="flex gap-1.5 items-center">
            <div className="flex-1 h-7 px-2 rounded-md bg-muted/30 text-xs font-mono flex items-center gap-2 min-w-0">
              <span className="text-muted-foreground shrink-0">:{endpoint.port}</span>
              <span className="truncate">{endpoint.token.slice(0, 8)}……</span>
            </div>
            <button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(endpoint.token);
                  toast.success('Token 已复制');
                } catch {
                  toast.error('复制失败，请手动选取');
                }
              }}
              className="h-7 px-2 rounded-md text-xs shrink-0 bg-primary text-primary-foreground dark:bg-white/10 dark:text-foreground dark:border dark:border-white/20"
            >
              复制
            </button>
          </div>
          <p className="text-[11px] text-muted-foreground mt-1.5 leading-relaxed">
            这个 token 供浏览器插件与 Claude 桌面版的 MCP 扩展连接本应用使用：插件见 extension/README.md，MCP 扩展见 docs/mcp桥安装指南.md，把上面的 token 填进对应的配置即可。
          </p>
        </>
      ) : (
        <p className="text-[11px] text-muted-foreground leading-relaxed">
          {error ? `连接信息不可用：${error}` : '读取中……'}
        </p>
      )}
    </div>
  );
}
