import { useEffect, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { getSiliconflowKey } from '@/services/embeddingService';
import { hasProviderKey } from '@/services/llm/llmClient';

/**
 * 首次启动引导（BYOK）：两把必填 Key 一把都没有时弹一次，告诉用户「这个 app 不带 AI 账号」。
 * 「看过」标记落 localStorage——settings 表没有通用 kv，而这只是个一次性提示，
 * 丢了大不了再弹一次（填上任意一把必填 Key 后也不再弹）。
 */
const SEEN_KEY = 'wenji.onboarding.keys.seen';

/** 必填两把 + 可选三把，与 ApiKeySettingsDialog 的说明同一口径 */
const REQUIRED_KEYS = [
  { label: 'DeepSeek', desc: '对话、翻译、wiki 提炼' },
  { label: '硅基流动', desc: '向量检索与精排' },
];
const OPTIONAL_KEYS = [
  { label: '阿里云百炼', desc: '音频/视频转写' },
  { label: 'Tavily', desc: '网页搜索与网页正文提取' },
  { label: '博查', desc: '网页搜索，中文结果更好' },
];

export function OnboardingKeyDialog({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (localStorage.getItem(SEEN_KEY) === '1') return;
    let cancelled = false;

    // 探测放在启动之后异步跑：读钥匙串要走 invoke，不该挡住首屏
    const check = async () => {
      const [deepseek, siliconflow] = await Promise.all([
        hasProviderKey('deepseek').catch(() => false),
        getSiliconflowKey().then(k => !!k).catch(() => false),
      ]);
      if (cancelled || deepseek || siliconflow) return;
      setOpen(true);
    };

    void check();
    return () => { cancelled = true; };
  }, []);

  const dismiss = () => {
    localStorage.setItem(SEEN_KEY, '1');
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={o => { if (!o) dismiss(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>先填两把 key</DialogTitle>
          <DialogDescription>
            问集不带账号，AI 功能用你自己的 API key，费用直接付给服务商。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            {/* design-token-exception: main 原 10px，只缩不放 */}
            <p className="text-[10px] uppercase tracking-widest text-muted-foreground">必填</p>
            {REQUIRED_KEYS.map(k => (
              <div key={k.label} className="flex items-baseline gap-2">
                <span className="text-[11px] text-foreground">{k.label}</span>
                <span className="text-[11px] text-muted-foreground">{k.desc}</span>
              </div>
            ))}
          </div>

          <div className="space-y-2">
            {/* design-token-exception: main 原 10px，只缩不放 */}
            <p className="text-[10px] uppercase tracking-widest text-muted-foreground">可选</p>
            {OPTIONAL_KEYS.map(k => (
              <div key={k.label} className="flex items-baseline gap-2">
                <span className="text-[11px] text-foreground">{k.label}</span>
                <span className="text-[11px] text-muted-foreground">{k.desc}</span>
              </div>
            ))}
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={dismiss}>稍后</Button>
          <Button onClick={() => { dismiss(); onOpenSettings(); }}>去设置</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
