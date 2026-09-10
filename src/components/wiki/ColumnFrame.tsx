/**
 * ColumnFrame — 一栏里那一页的内容体（标签页 · 主题标签与预览标签同款）
 *
 * 卡片的边框圆角现在归「栏」所有：标签条与内容合在同一张 `rounded-xl border` 卡片里（外壳里
 * 那层 pane 容器），这里只剩内容本身。栏头也一并撤了——标题、类型、在本页打开、钉住全在标签
 * 与标签右键菜单上，卡片里再来一条 38px 栏头就是同一件事说两遍。
 *
 * 留下的只有三件：`data-peek` 定位标记、聚焦回传（分屏时右栏元信息跟着聚焦栏走）、以及那只
 * 滚动容器（细滚动条，别在卡片右缘杵一根粗灰条）。
 */

import { type ReactNode, type Ref } from 'react';
import { cn } from '@/lib/utils';

export function ColumnFrame({ onFocusIn, bodyClassName, bodyRef, dataPeek, className, children }: {
  /** 卡片内一有鼠标按下或焦点进来就认作聚焦：右栏跟着换页 */
  onFocusIn?: () => void;
  /** 内容区内边距由调用方给（主题页比预览页宽松） */
  bodyClassName?: string;
  bodyRef?: Ref<HTMLDivElement>;
  /** 测试与定位用的标记 */
  dataPeek?: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      data-peek={dataPeek}
      onMouseDownCapture={onFocusIn}
      onFocusCapture={onFocusIn}
      className={cn('h-full flex flex-col', className)}
    >
      <div ref={bodyRef} className={cn('flex-1 min-h-0 overflow-y-auto scrollbar-thin', bodyClassName)}>{children}</div>
    </section>
  );
}
