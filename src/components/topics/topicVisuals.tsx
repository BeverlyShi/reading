/**
 * topicVisuals — 主题首页各零件共用的小件：状态点、资料类型色块、截断、一闪高亮。
 * 视觉照原型 base.css / views.css 的 `.st-dot .tile .flash`。
 */

import { Book as BookIcon, File, Globe, Play, type LucideIcon } from 'lucide-react';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { Book } from '@/types/book';
import { cn } from '@/lib/utils';
import { STATUS_DOT } from '@/components/wiki/wikiVisuals';

/** 首页的分组顺序：研究中 → 待研究 → 阶段完成 */
export const HOME_STATUS_ORDER: QuestionStatus[] = ['部分回答', '未解答', '已回答'];

export function StatusDot({ status, className }: { status: QuestionStatus; className?: string }) {
  return <span aria-hidden="true" className={cn('inline-block size-[7px] shrink-0 rounded-full', STATUS_DOT[status], className)} />;
}

/** 资料格式 → 类型色（transcript 归音视频）。类名写全，Tailwind 才扫得到 */
const FORMAT_VISUAL: Record<Book['format'], { tile: string; cssVar: string; Icon: LucideIcon }> = {
  article: { tile: 'bg-type-article/12 text-type-article', cssVar: 'var(--type-article)', Icon: Globe },
  epub: { tile: 'bg-type-epub/12 text-type-epub', cssVar: 'var(--type-epub)', Icon: BookIcon },
  transcript: { tile: 'bg-type-video/12 text-type-video', cssVar: 'var(--type-video)', Icon: Play },
  pdf: { tile: 'bg-type-pdf/12 text-type-pdf', cssVar: 'var(--type-pdf)', Icon: File },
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
      <Icon className={size === 'md' ? 'size-[15px]' : 'size-3'} />
    </span>
  );
}

/** 资料格式的图标（左栏「原文」等处用） */
export function FormatIcon({ format, className }: { format: Book['format']; className?: string }) {
  const { Icon } = FORMAT_VISUAL[format] ?? FORMAT_VISUAL.article;
  return <Icon aria-hidden="true" className={className} />;
}

/** 文件夹纸张上的类型色：类型色 30% 混白 */
export function formatTint(format: Book['format']): string {
  return `color-mix(in srgb, ${(FORMAT_VISUAL[format] ?? FORMAT_VISUAL.article).cssVar} 30%, #fff)`;
}

export function truncateTitle(title: string, max: number): string {
  return title.length > max ? `${title.slice(0, max)}…` : title;
}

/**
 * 给页面上的某一块打一次高亮（2px 品牌色外描边，2.4s 渐隐），顺手滚进视野。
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
