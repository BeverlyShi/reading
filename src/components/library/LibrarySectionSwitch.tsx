/**
 * LibrarySectionSwitch — 资料库内容区顶部的胶囊分段控件（书架 / 订阅）。
 *
 * 两档等宽，选中的那档是一块白胶囊：滑块单独一层，切档时滑过去，文字只做颜色过渡。
 * 「订阅」右上角那颗红点说「还有没看的条目」，口径与左栏每行那颗一致（见 unseenFeedIds）。
 */
import { cn } from '@/lib/utils';
import type { LibrarySection } from '@/stores/librarySectionStore';

const SECTIONS: Array<{ value: LibrarySection; label: string }> = [
  { value: 'shelf', label: '书架' },
  { value: 'subscriptions', label: '订阅' },
];

export function LibrarySectionSwitch({ section, hasUnseen, onSelect }: {
  section: LibrarySection;
  /** 订阅档还有没看的条目 */
  hasUnseen: boolean;
  onSelect: (section: LibrarySection) => void;
}) {
  return (
    <div role="tablist" aria-label="资料库分区" className="relative inline-flex h-10 shrink-0 items-center rounded-full bg-muted p-1">
      <span
        aria-hidden="true"
        className={cn(
          'absolute top-1 left-1 h-8 w-24 rounded-full bg-background shadow-xs ring-1 ring-foreground/5 transition-transform duration-200 ease-out',
          section === 'subscriptions' && 'translate-x-24',
        )}
      />
      {SECTIONS.map(item => (
        <button
          key={item.value}
          type="button"
          role="tab"
          aria-selected={section === item.value}
          onClick={() => onSelect(item.value)}
          className={cn(
            'relative z-10 inline-flex h-8 w-24 items-center justify-center gap-1.5 rounded-full text-sm whitespace-nowrap transition-colors',
            section === item.value ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground hover:text-foreground',
          )}
        >
          {item.label}
          {item.value === 'subscriptions' && hasUnseen && (
            <span role="img" aria-label="有未看内容" className="size-1.5 rounded-full bg-red-500" />
          )}
        </button>
      ))}
    </div>
  );
}
