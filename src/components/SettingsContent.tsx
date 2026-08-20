import { X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SheetClose } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { THEME_COLORS } from '@/hooks/useEpub';
import { READER_FONTS, READER_FONT_SIZES } from '@/types/book';
import type { ReaderTheme } from '@/types/book';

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

      </div>
    </>
  );
}
