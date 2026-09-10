/**
 * LibrarySectionSwitch — 资料库内容区顶部的胶囊分段控件（书架 / 订阅）。
 *
 * 两档等宽，选中的那档是一块白胶囊：滑块单独一层，切档时用 translateX 滑过去
 * （不动 left/width，免得逐帧重排），文字只做颜色过渡。整体高度与右侧那两个动作按钮
 * 齐平（h-8），字号也一样是 13px。
 *
 * 「订阅」右上角那颗红点说「还有没看的条目」，口径与左栏每行那颗一致（见 unseenFeedIds）；
 * 它绝对定位在文字之上，出现与消失都不撑动两档的宽度。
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
    <div role="tablist" aria-label="资料库分区" className="relative inline-flex h-8 shrink-0 items-center rounded-full bg-muted p-0.5">
      <span
        aria-hidden="true"
        className={cn(
          'absolute top-0.5 left-0.5 h-7 w-[68px] rounded-full bg-background shadow-xs ring-1 ring-foreground/5',
          'transition-transform duration-200 ease-out motion-reduce:transition-none',
          section === 'subscriptions' && 'translate-x-[68px]',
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
            'relative z-10 inline-flex h-7 w-[68px] items-center justify-center rounded-full text-[13px] whitespace-nowrap',
            'transition-colors motion-reduce:transition-none',
            section === item.value ? 'font-semibold text-foreground' : 'font-medium text-muted-foreground hover:text-foreground',
          )}
        >
          <span className="relative">
            {item.label}
            {item.value === 'subscriptions' && hasUnseen && (
              <span
                role="img"
                aria-label="有未看内容"
                className="absolute -top-0.5 -right-2 size-[5px] rounded-full bg-red-500"
              />
            )}
          </span>
        </button>
      ))}
    </div>
  );
}
