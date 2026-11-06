/**
 * topicVisuals — 主题首页各零件共用的小件：状态点、资料类型色块、截断、一闪高亮。
 * 视觉照原型 base.css / views.css 的 `.st-dot .tile .flash`。
 */

import { Book as BookIcon, File, Globe, Images, type LucideIcon, Play } from '@/components/ui/icons';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { Book } from '@/types/book';
import { cn } from '@/lib/utils';
import { STATUS_DOT } from '@/components/wiki/wikiVisuals';

/** 状态的展示顺序（首页筛选、状态菜单、选择对话框）：研究中 → 待研究 → 阶段完成 */
// i18n-exception: 主题状态是落盘的 frontmatter 值，显示名走 STATUS_LABEL
export const HOME_STATUS_ORDER: QuestionStatus[] = ['部分回答', '未解答', '已回答'];

export function StatusDot({ status, className }: { status: QuestionStatus; className?: string }) {
  return <span aria-hidden="true" className={cn('inline-block size-[7px] shrink-0 rounded-full', STATUS_DOT[status], className)} />;
}

/**
 * 状态的前景色（与 STATUS_DOT 同一组语义色），给 StatusRing 的 currentColor 用。
 * 2026-11-04 照设计规范 §1.2：研究中 = warning（进行中）、待研究 = 中性灰（还没开始）、阶段完成 = success。
 */
const STATUS_TEXT: Record<QuestionStatus, string> = {
  // i18n-exception: 状态值做键
  '未解答': 'text-fg-4',
  // i18n-exception: 状态值做键
  '部分回答': 'text-warning',
  // i18n-exception: 状态值做键
  '已回答': 'text-success',
};

/**
 * 状态进度圈（14px，Linear 式）：待研究 = 空心圈，研究中 = 空心圈 + 右半实心，阶段完成 = 实心圈 + 白对勾。
 */
export function StatusRing({ status, className }: { status: QuestionStatus; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 14 14"
      data-status-ring={status}
      className={cn('size-3.5 shrink-0', STATUS_TEXT[status], className)}
    >
      {/* i18n-exception: 状态值比较 */}
      {status === '已回答' ? (
        <>
          <circle cx="7" cy="7" r="7" fill="currentColor" />
          {/* design-token-exception: 自绘状态圈的描边，不是 lucide 图标 */}
          <path d="M4.3 7.2 6.1 9l3.6-3.8" fill="none" className="stroke-background" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </>
      ) : (
        <>
          {/* design-token-exception: 自绘状态圈的描边，不是 lucide 图标 */}
          <circle cx="7" cy="7" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.5" />
          {/* i18n-exception: 状态值比较 */}
          {status === '部分回答' && <path d="M7 4a3 3 0 0 1 0 6z" fill="currentColor" />}
        </>
      )}
    </svg>
  );
}

/** 资料格式 → 类型色（transcript 归音视频）。类名写全，Tailwind 才扫得到 */
const FORMAT_VISUAL: Record<Book['format'], { tile: string; cssVar: string; Icon: LucideIcon }> = {
  article: { tile: 'bg-type-article/12 text-type-article', cssVar: 'var(--type-article)', Icon: Globe },
  epub: { tile: 'bg-type-epub/12 text-type-epub', cssVar: 'var(--type-epub)', Icon: BookIcon },
  transcript: { tile: 'bg-type-video/12 text-type-video', cssVar: 'var(--type-video)', Icon: Play },
  pdf: { tile: 'bg-type-pdf/12 text-type-pdf', cssVar: 'var(--type-pdf)', Icon: File },
  photos: { tile: 'bg-type-epub/12 text-type-epub', cssVar: 'var(--type-epub)', Icon: Images },
  image: { tile: 'bg-type-epub/12 text-type-epub', cssVar: 'var(--type-epub)', Icon: Images },
  file: { tile: 'bg-muted text-muted-foreground', cssVar: 'var(--muted-foreground)', Icon: File },
};

/** 类型色块：sm = 22px（.tile.sm），md = 32px（.tile） */
export function FormatTile({ format, size = 'sm' }: { format: Book['format']; size?: 'sm' | 'md' }) {
  const { tile, Icon } = FORMAT_VISUAL[format] ?? FORMAT_VISUAL.article;
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex shrink-0 items-center justify-center',
        size === 'md' ? 'size-8 rounded-lg' : 'size-[22px] rounded-md',
        tile,
      )}
    >
      <Icon className={size === 'md' ? 'size-3.5' : 'size-2.5'} />
    </span>
  );
}

/** 类型色块的配色类名（底色 + 前景色），给自定尺寸的色块用 */
export function formatTileClass(format: Book['format']): string {
  return (FORMAT_VISUAL[format] ?? FORMAT_VISUAL.article).tile;
}

/** 资料格式的图标（左栏「原文」等处用） */
export function FormatIcon({ format, className }: { format: Book['format']; className?: string }) {
  const { Icon } = FORMAT_VISUAL[format] ?? FORMAT_VISUAL.article;
  return <Icon aria-hidden="true" className={className} />;
}

export function truncateTitle(title: string, max: number): string {
  return title.length > max ? `${title.slice(0, max)}…` : title;
}

/**
 * 给页面上的某一块打一次高亮（2px 品牌色外描边，2.4s 渐隐；主题文件夹卡上是链接蓝浅托），顺手滚进视野。
 * 等一拍再找：调用时往往刚刷新完索引，新卡片还没渲染出来。
 */
export function flashElement(find: () => Element | null | undefined) {
  setTimeout(() => {
    const el = find();
    if (!(el instanceof HTMLElement)) return;
    el.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    el.classList.remove('topic-flash');
    void el.offsetWidth;
    el.classList.add('topic-flash');
  }, 80);
}
