import { cn } from '@/lib/utils';

type LayoutType = 'tree' | 'flow' | 'bubble';

const LAYOUT_OPTIONS: { value: LayoutType; label: string; title: string }[] = [
  { value: 'tree',   label: '树形', title: '树形图（论证类）' },
  { value: 'flow',   label: '流程', title: '流程图（说明/叙事类）' },
  { value: 'bubble', label: '气泡', title: '气泡图（混合类）' },
];

interface LayoutSwitcherProps {
  current: LayoutType;
  loading: boolean;
  onChange: (type: LayoutType) => void;
}

export function LayoutSwitcher({ current, loading, onChange }: LayoutSwitcherProps) {
  return (
    <div className="flex items-center gap-0.5 bg-white/80 backdrop-blur-sm border border-border/40 rounded-md p-0.5 shadow-sm">
      {LAYOUT_OPTIONS.map(opt => (
        <button
          key={opt.value}
          title={opt.title}
          disabled={loading}
          onClick={() => onChange(opt.value)}
          className={cn(
            'px-2 py-0.5 text-[11px] rounded transition-colors',
            current === opt.value
              ? 'bg-primary text-primary-foreground font-medium'
              : 'text-muted-foreground hover:text-foreground hover:bg-muted',
            loading && 'opacity-50 cursor-not-allowed',
          )}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}
