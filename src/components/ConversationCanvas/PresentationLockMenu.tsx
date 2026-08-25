import { useEffect, useRef, useState } from 'react';
import { LockKeyhole, ShieldCheck } from 'lucide-react';
import type { PresentationLockAspect } from '@/services/presentation';

export interface PresentationLockMenuProps {
  layout?: boolean;
  presentation?: boolean;
  variant?: 'card' | 'region';
  onChange: (aspect: PresentationLockAspect, expected: boolean, locked: boolean) => void | Promise<void>;
}

const LABELS: Record<PresentationLockAspect, string> = {
  layout: '布局锁',
  presentation: '呈现锁',
};

export function PresentationLockMenu({
  layout,
  presentation,
  variant = 'card',
  onChange,
}: PresentationLockMenuProps) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState<PresentationLockAspect | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const available = layout !== undefined || presentation !== undefined;

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close, true);
    return () => document.removeEventListener('pointerdown', close, true);
  }, [open]);

  if (!available) return null;
  const locked = layout === true || presentation === true;
  const toggle = async (aspect: PresentationLockAspect, current: boolean) => {
    setPending(aspect);
    try {
      await onChange(aspect, current, !current);
    } finally {
      setPending(null);
    }
  };

  return (
    <div ref={rootRef} className="relative nodrag nowheel" data-testid="presentation-lock-menu">
      <button
        type="button"
        className={variant === 'region'
          ? 'tpl-region-btn nodrag nopan flex items-center justify-center'
          : 'writing-card-head-btn nodrag'}
        title="AI 布局与呈现保护"
        aria-label="AI 布局与呈现保护"
        aria-expanded={open}
        onPointerDown={event => event.stopPropagation()}
        onClick={event => { event.stopPropagation(); setOpen(value => !value); }}
      >
        {locked ? <LockKeyhole className="h-3.5 w-3.5" /> : <ShieldCheck className="h-3.5 w-3.5" />}
      </button>
      {open && (
        <div
          role="menu"
          className="absolute right-0 top-full z-50 mt-1 min-w-28 rounded-md border border-[var(--canvas-node-bd)] bg-[var(--canvas-node)] p-1 shadow-lg"
          onPointerDown={event => event.stopPropagation()}
        >
          {(['layout', 'presentation'] as const).map(aspect => {
            const value = aspect === 'layout' ? layout : presentation;
            if (value === undefined) return null;
            return (
              <button
                key={aspect}
                type="button"
                role="menuitemcheckbox"
                aria-checked={value}
                disabled={pending !== null}
                className="flex w-full items-center justify-between gap-3 rounded px-2 py-1.5 text-xs hover:bg-[var(--canvas-accent-tint)] disabled:opacity-50"
                onClick={() => { void toggle(aspect, value); }}
              >
                <span>{LABELS[aspect]}</span>
                <span>{value ? '已锁定' : '未锁定'}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
