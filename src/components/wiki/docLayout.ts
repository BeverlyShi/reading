import { cn } from '@/lib/utils';

/**
 * 页面外壳的样式常量（照原型 views.css 的 .doc-wrap / .doc / .doc-card / .chip），单独一个轻模块：
 * 文章阅读器、订阅正文也要套同一张页面，不该为几个类名把 DocCard 背后的 bookStore / 解析器一起拖进来。
 * DocCard 原样再导出，老的引用不用改。
 */
/** .doc-wrap：滚动容器。标签条到页面标题的留白 = 这里的顶 12 + DOC_CARD 的顶 14 = 26（2026-11-04 从 52 减半） */
export const DOC_WRAP = 'h-full min-h-0 overflow-y-auto bg-background px-7 pt-3 pb-[110px]';
/** .doc */
/** 正文列不封顶：跟着可用宽度走，两侧只留 DOC_WRAP / DOC_CARD 的内边距（2026-10-19 拍板） */
export const DOC = 'mx-auto w-full';
/** .doc-card：只留版心内边距，不带外框 */
export const DOC_CARD = 'min-w-0 px-9 pt-3.5 pb-10';
/** .doc h1：页面名是整页最大的字，比正文一级标题（18，见 App.css .wiki-headings）大一档 */
// design-token-exception: 页面名 22，正文标题三级之上
export const DOC_H1 = 'mb-2.5 text-[22px] leading-[1.35] font-semibold break-words';
/** .doc .meta */
export const DOC_META = 'mb-5 flex flex-wrap items-center gap-1.5';
/** .chip */
export const CHIP = 'inline-flex h-[22px] max-w-[240px] shrink-0 items-center gap-[5px] rounded-full bg-muted px-2 text-meta whitespace-nowrap text-fg-2';
/** .chip.link */
export const CHIP_LINK = cn(CHIP, 'cursor-pointer hover:bg-foreground/8 hover:text-foreground');
/** .chip.brand */
export const CHIP_BRAND = cn(CHIP, 'bg-primary/10 text-primary');
