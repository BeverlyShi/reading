/**
 * DigestOnboardingDialog — 开启信息速递的三步引导（信息速递 · 批 3，PRD §3.8）。
 *
 * 速递由 Claude 桌面版的定时任务通过 MCP 工具生成，app 不内置 agent，所以「开启」= 教用户在 Claude 那边
 * 建一个每天跑的任务：① 装好 Reading 扩展 ② 复制任务说明 ③ 新建定时任务粘进去。
 * 任务说明全文只有一份来源：仓库 docs/recipes/订阅信息速递.md，构建时内联进来。
 */

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';
import recipe from '../../../docs/recipes/订阅信息速递.md?raw'; // i18n-exception: 文件路径；任务说明是给 LLM 的提示词
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { BTN, DIALOG, FOOT, SUB, TITLE } from '@/components/topics/TopicDialogs';

export const DIGEST_RECIPE = recipe.trim();

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold text-foreground/70">{n}</span>
      <div className="min-w-0 flex-1">
        <p className="text-xs font-semibold text-foreground">{title}</p>
        <div className="mt-1 text-xs leading-[1.65] text-muted-foreground">{children}</div>
      </div>
    </li>
  );
}

export function DigestOnboardingDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { t } = useTranslation('digest');
  const [copied, setCopied] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(DIGEST_RECIPE);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error(t('onboarding.copyFailed'));
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <DialogContent showCloseButton={false} className={cn(DIALOG, 'w-[480px] max-w-[calc(100%-2rem)]')}>
          <DialogTitle className={TITLE}>{t('onboarding.title')}</DialogTitle>
          <DialogDescription className={SUB}>
            {t('onboarding.description')}
          </DialogDescription>
          <ol className="flex flex-col gap-4 px-5 pt-1 pb-4">
            <Step n={1} title={t('onboarding.step1Title')}>
              {t('onboarding.step1Body')}
            </Step>
            <Step n={2} title={t('onboarding.step2Title')}>
              <Button variant="outline" className="mt-1 h-7 gap-1.5 px-2.5 text-xs text-foreground" onClick={() => void copy()}>
                {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
                {copied ? t('onboarding.copied') : t('onboarding.step2Title')}
              </Button>
            </Step>
            <Step n={3} title={t('onboarding.step3Title')}>
              {t('onboarding.step3Body')}
            </Step>
          </ol>
          <p className="px-5 pb-3 text-[11px] leading-[1.6] text-muted-foreground/80">
            {t('onboarding.footnote')}
          </p>
          <div className={FOOT}>
            <Button className={BTN} onClick={() => onOpenChange(false)}>{t('onboarding.gotIt')}</Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}
