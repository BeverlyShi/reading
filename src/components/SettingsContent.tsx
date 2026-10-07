import { X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SheetClose } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { READER_FONTS, READER_FONT_SIZES } from '@/types/book';

interface SettingsContentProps {
  fontFamily: string;
  fontSize: number;
  apiKeyDraft: string;
  proxyTokenDraft: string;
  onFontFamily: (value: string) => void;
  onFontSize: (size: number) => void;
  onApiKeyDraft: (value: string) => void;
  onSaveApiKey: () => void;
  onProxyTokenDraft: (value: string) => void;
  onSaveProxyToken: () => void;
}

export function SettingsContent({
  fontFamily,
  fontSize,
  apiKeyDraft,
  proxyTokenDraft,
  onFontFamily,
  onFontSize,
  onApiKeyDraft,
  onSaveApiKey,
  onProxyTokenDraft,
  onSaveProxyToken,
}: SettingsContentProps) {
  return (
    <>
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border/40 shrink-0">
        <span className="text-sm font-semibold">设置</span>
        <SheetClose render={
          <Button variant="ghost" size="icon" className="size-6" />
        }>
          <X className="size-3" />
        </SheetClose>
      </div>

      <div className="p-4 space-y-4">

        {/* Font family */}
        <div>
          {/* design-token-exception: main 原 10px，只缩不放 */}
          <p className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">字体</p>
          <div className="grid grid-cols-2 gap-1.5">
            {READER_FONTS.map(f => (
              <button
                key={f.value}
                style={{ fontFamily: f.value }}
                onClick={() => onFontFamily(f.value)}
                className={cn(
                  'h-8 px-3 rounded-lg text-[13px] border transition-all text-left truncate',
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
          {/* design-token-exception: main 原 10px，只缩不放 */}
          <p className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">字号</p>
          <div className="flex gap-1">
            {READER_FONT_SIZES.map(size => (
              <button
                key={size}
                onClick={() => onFontSize(size)}
                className={cn(
                  'flex-1 h-6 rounded-md text-[11px] transition-all',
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

        {/* DeepSeek API Key */}
        <div>
          {/* design-token-exception: main 原 10px，只缩不放 */}
          <p className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">翻译 · DeepSeek Key</p>
          <div className="flex gap-1.5">
            <Input
              type="password"
              placeholder="sk-..."
              value={apiKeyDraft}
              onChange={e => onApiKeyDraft(e.target.value)}
              className="h-6 text-[11px] flex-1"
            />
            <button
              onClick={() => {
                onSaveApiKey();
                toast.success('API Key 已保存');
              }}
              className="h-6 px-2 rounded-md text-[11px] shrink-0 bg-primary text-primary-foreground"
            >
              保存
            </button>
          </div>
        </div>

        <div className="h-px bg-border/40" />

        {/* 硅基流动 API Key（向量检索与精排） */}
        <div>
          {/* design-token-exception: main 原 10px，只缩不放 */}
          <p className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">语义检索 · 硅基流动 Key</p>
          <div className="flex gap-1.5">
            <Input
              type="password"
              placeholder="sk-...（硅基流动）"
              value={proxyTokenDraft}
              onChange={e => onProxyTokenDraft(e.target.value)}
              className="h-6 text-[11px] flex-1"
            />
            <button
              aria-label="保存硅基流动 API Key"
              onClick={async () => {
                try {
                  await onSaveProxyToken();
                  toast.success('硅基流动 API Key 已保存');
                } catch {
                  toast.error('保存失败，请查看控制台');
                }
              }}
              className="h-6 px-2 rounded-md text-[11px] shrink-0 bg-primary text-primary-foreground"
            >
              保存
            </button>
          </div>
        </div>

      </div>
    </>
  );
}
