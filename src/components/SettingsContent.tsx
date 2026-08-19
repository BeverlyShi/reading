import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SheetClose } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { THEME_COLORS } from '@/hooks/useEpub';
import { isTauri } from '@/services/env';
import { READER_FONTS, READER_FONT_SIZES } from '@/types/book';
import type { ReaderTheme } from '@/types/book';

interface ExtensionEndpoint {
  token: string;
  port: number;
}

/**
 * 浏览器插件导入的连接信息（端口 + token）。Rust 侧首启生成 token 并落盘，这里只读，
 * 通道没起来（端口全被占）时命令报错，展示提示而不是空白。
 */
function ExtensionImportSection() {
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
            在 Chrome 里加载 extension/ 目录（安装步骤见 extension/README.md），把上面的 token 填进插件设置即可一键保存网页。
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

interface SettingsContentProps {
  fontFamily: string;
  fontSize: number;
  theme: ReaderTheme;
  apiKeyDraft: string;
  proxyTokenDraft: string;
  onFontFamily: (value: string) => void;
  onFontSize: (size: number) => void;
  onTheme: (t: ReaderTheme) => void;
  onApiKeyDraft: (value: string) => void;
  onSaveApiKey: () => void;
  onProxyTokenDraft: (value: string) => void;
  onSaveProxyToken: () => void;
}

export function SettingsContent({
  fontFamily,
  fontSize,
  theme,
  apiKeyDraft,
  proxyTokenDraft,
  onFontFamily,
  onFontSize,
  onTheme,
  onApiKeyDraft,
  onSaveApiKey,
  onProxyTokenDraft,
  onSaveProxyToken,
}: SettingsContentProps) {
  return (
    <>
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border/40 shrink-0">
        <span className="text-sm font-medium">设置</span>
        <SheetClose render={
          <Button variant="ghost" size="icon" className="h-7 w-7" />
        }>
          <X className="h-4 w-4" />
        </SheetClose>
      </div>

      <div className="p-4 space-y-4">

        {/* Font family */}
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-2">字体</p>
          <div className="grid grid-cols-2 gap-1.5">
            {READER_FONTS.map(f => (
              <button
                key={f.value}
                style={{ fontFamily: f.value }}
                onClick={() => onFontFamily(f.value)}
                className={cn(
                  'h-9 px-3 rounded-lg text-sm border transition-all text-left truncate',
                  fontFamily === f.value
                    ? 'border-primary/50 bg-primary/8 text-primary'
                    : 'border-border/40 bg-muted/30 hover:bg-muted/60 text-foreground/80'
                )}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        <div className="h-px bg-border/40" />

        {/* Font size */}
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-2">字号</p>
          <div className="flex gap-1">
            {READER_FONT_SIZES.map(size => (
              <button
                key={size}
                onClick={() => onFontSize(size)}
                className={cn(
                  'flex-1 h-7 rounded-md text-xs transition-all',
                  fontSize === size
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-muted/30 hover:bg-muted/60 text-foreground/70'
                )}
              >
                {size}
              </button>
            ))}
          </div>
        </div>

        <div className="h-px bg-border/40" />

        {/* Theme */}
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-2">主题</p>
          <div className="flex gap-1.5">
            {(['light', 'warm', 'dark'] as ReaderTheme[]).map(t => (
              <button
                key={t}
                onClick={() => onTheme(t)}
                className={cn(
                  'flex-1 flex items-center justify-center gap-1.5 h-8 rounded-lg border text-xs transition-all',
                  theme === t
                    ? 'border-primary/50 bg-primary/8 text-primary'
                    : 'border-border/40 bg-muted/30 hover:bg-muted/60 text-foreground/80'
                )}
              >
                <span
                  className="w-3 h-3 rounded-full border shrink-0"
                  style={{ backgroundColor: THEME_COLORS[t].bg, borderColor: THEME_COLORS[t].fg + '40' }}
                />
                {t === 'light' ? '浅色' : t === 'warm' ? '暖色' : '深色'}
              </button>
            ))}
          </div>
        </div>

        <div className="h-px bg-border/40" />

        {/* DeepSeek API Key */}
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-2">翻译 · DeepSeek Key</p>
          <div className="flex gap-1.5">
            <Input
              type="password"
              placeholder="sk-..."
              value={apiKeyDraft}
              onChange={e => onApiKeyDraft(e.target.value)}
              className="h-7 text-xs flex-1 dark:text-foreground"
            />
            <button
              onClick={() => {
                onSaveApiKey();
                toast.success('API Key 已保存');
              }}
              className="h-7 px-2 rounded-md text-xs shrink-0 bg-primary text-primary-foreground dark:bg-white/10 dark:text-foreground dark:border dark:border-white/20"
            >
              保存
            </button>
          </div>
        </div>

        <div className="h-px bg-border/40" />

        {/* SiliconFlow Proxy Token */}
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-widest text-muted-foreground mb-2">语义检索 · Proxy Token</p>
          <div className="flex gap-1.5">
            <Input
              type="password"
              placeholder="proxy token"
              value={proxyTokenDraft}
              onChange={e => onProxyTokenDraft(e.target.value)}
              className="h-7 text-xs flex-1 dark:text-foreground"
            />
            <button
              aria-label="保存 Proxy Token"
              onClick={async () => {
                try {
                  await onSaveProxyToken();
                  toast.success('Proxy Token 已保存');
                } catch {
                  toast.error('保存失败，请查看控制台');
                }
              }}
              className="h-7 px-2 rounded-md text-xs shrink-0 bg-primary text-primary-foreground dark:bg-white/10 dark:text-foreground dark:border dark:border-white/20"
            >
              保存
            </button>
          </div>
        </div>

        <div className="h-px bg-border/40" />

        {/* 浏览器插件导入 */}
        <ExtensionImportSection />

      </div>
    </>
  );
}
