import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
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
  const { t } = useTranslation(['settings', 'common']);
  return (
    <>
      {/* Header */}
      <div className="flex items-center justify-between px-4 py-3 border-b border-border/40 shrink-0">
        <span className="text-sm font-semibold">{t('title')}</span>
        <SheetClose render={
          <Button variant="ghost" size="icon" className="h-7 w-7" />
        }>
          <X className="size-3.5" />
        </SheetClose>
      </div>

      <div className="p-4 space-y-4">

        {/* Font family */}
        <div>
          <p className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">{t('font')}</p>
          <div className="grid grid-cols-2 gap-1.5">
            {READER_FONTS.map(f => (
              <button
                key={f.value}
                style={{ fontFamily: f.value }}
                onClick={() => onFontFamily(f.value)}
                className={cn(
                  'h-9 px-3 rounded-lg text-[13px] border transition-all text-left truncate',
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
          <p className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">{t('fontSize')}</p>
          <div className="flex gap-1">
            {READER_FONT_SIZES.map(size => (
              <button
                key={size}
                onClick={() => onFontSize(size)}
                className={cn(
                  'flex-1 h-7 rounded-md text-[11px] transition-all',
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
          <p className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">{t('translationKey')}</p>
          <div className="flex gap-1.5">
            <Input
              type="password"
              placeholder="sk-..."
              value={apiKeyDraft}
              onChange={e => onApiKeyDraft(e.target.value)}
              className="h-7 text-[11px] flex-1"
            />
            <button
              onClick={() => {
                onSaveApiKey();
                toast.success(t('apiKeySaved'));
              }}
              className="h-7 px-2 rounded-md text-[11px] shrink-0 bg-primary text-primary-foreground"
            >
              {t('common:save')}
            </button>
          </div>
        </div>

        <div className="h-px bg-border/40" />

        {/* 硅基流动 API Key（向量检索与精排） */}
        <div>
          <p className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">{t('semanticSearchKey')}</p>
          <div className="flex gap-1.5">
            <Input
              type="password"
              placeholder={t('siliconflowPlaceholder')}
              value={proxyTokenDraft}
              onChange={e => onProxyTokenDraft(e.target.value)}
              className="h-7 text-[11px] flex-1"
            />
            <button
              aria-label={t('saveSiliconflowKey')}
              onClick={async () => {
                try {
                  await onSaveProxyToken();
                  toast.success(t('siliconflowKeySaved'));
                } catch {
                  toast.error(t('common:saveFailedSeeConsole'));
                }
              }}
              className="h-7 px-2 rounded-md text-[11px] shrink-0 bg-primary text-primary-foreground"
            >
              {t('common:save')}
            </button>
          </div>
        </div>

      </div>
    </>
  );
}
