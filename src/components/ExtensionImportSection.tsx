import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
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
  const { t } = useTranslation(['settings', 'common']);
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
      <p className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">{t('extension.heading')}</p>
      {endpoint ? (
        <>
          <div className="flex gap-1.5 items-center">
            <div className="flex-1 h-7 px-2 rounded-md bg-muted/30 text-[11px] font-mono flex items-center gap-2 min-w-0">
              <span className="text-muted-foreground shrink-0">:{endpoint.port}</span>
              <span className="truncate">{endpoint.token.slice(0, 8)}……</span>
            </div>
            <button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(endpoint.token);
                  toast.success(t('extension.tokenCopied'));
                } catch {
                  toast.error(t('extension.copyFailed'));
                }
              }}
              className="h-7 px-2 rounded-md text-[11px] shrink-0 bg-primary text-primary-foreground"
            >
              {t('common:copy')}
            </button>
          </div>
          <p className="text-[11px] text-muted-foreground mt-1.5 leading-relaxed">
            {t('extension.help')}
          </p>
        </>
      ) : (
        <p className="text-[11px] text-muted-foreground leading-relaxed">
          {error ? t('extension.unavailable', { error }) : t('extension.loading')}
        </p>
      )}
    </div>
  );
}
