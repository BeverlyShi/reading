/**
 * LoadingVeil — 统一的「正在加载」遮罩（照原型「加载遮罩」方案 A）。
 *
 * 盖在正在加载的那块区域上（父元素要 relative）：白色半透明 + 背景模糊，中间三个呼吸点 + 一行 12px 灰字。
 * 后面有旧内容时就是一层模糊的白；后面是空的就是一张白页加提示。
 * - 延迟出现：show 之后 200ms 还没加载完才淡入（180ms），快的加载不闪；这 200ms 里只留一份读屏文字。
 * - 收起：淡出 180ms 再卸载。
 * - 样式在 loadingVeil.css（呼吸点与淡入淡出，reduced-motion 下静止）。
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import './loadingVeil.css';

const FADE_MS = 180;

/** 三个呼吸点（启动页 index.html 里是同一套造型） */
export function LoadingDots({ className }: { className?: string }) {
  return (
    <span aria-hidden="true" className={cn('loading-dots inline-flex gap-1', className)}>
      <i /><i /><i />
    </span>
  );
}

export function LoadingVeil({ show = true, label, delay = 200, className }: {
  show?: boolean;
  /** 提示文案，默认「正在加载…」 */
  label?: string;
  /** 加载超过这么久才出白层（ms） */
  delay?: number;
  className?: string;
}) {
  const { t } = useTranslation('common');
  const [phase, setPhase] = useState<'off' | 'wait' | 'on' | 'leaving'>(show ? 'wait' : 'off');

  useEffect(() => {
    if (show) {
      setPhase(prev => (prev === 'on' ? prev : 'wait'));
      const timer = setTimeout(() => setPhase('on'), delay);
      return () => clearTimeout(timer);
    }
    setPhase(prev => (prev === 'on' ? 'leaving' : 'off'));
    return undefined;
  }, [show, delay]);

  useEffect(() => {
    if (phase !== 'leaving') return undefined;
    const timer = setTimeout(() => setPhase('off'), FADE_MS);
    return () => clearTimeout(timer);
  }, [phase]);

  const text = label ?? t('loading');
  if (phase === 'off') return null;
  if (phase === 'wait') return <div role="status" className="sr-only">{text}</div>;
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        'loading-veil absolute inset-0 z-20 flex items-center justify-center gap-2 bg-background/60 backdrop-blur-[8px]',
        phase === 'leaving' && 'loading-veil--leaving',
        className,
      )}
    >
      <LoadingDots />
      <span className="text-xs text-muted-foreground">{text}</span>
    </div>
  );
}
