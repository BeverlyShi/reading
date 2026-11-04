/**
 * ModuleToolbar — 可编辑文档里模块的工具条：拖动 ｜ 左 / 中 / 右 ｜ 宽度 ｜ 模块自己的按钮 ｜ 删除。
 *
 * 自定义模块、照片模块共用一条。悬停或选中时浮在模块上沿之外（不挤动正文），靠右排版时贴右；
 * 只读文档不画（照片集、音视频这类不可编辑的文档里，模块只有外框与名称行）。
 * 外层 NodeViewWrapper 用 moduleWrapperClass：带 group 让工具条跟着悬停出，选中是一圈灰描边（蓝色只给 AI）。
 */

import { useState, type ReactNode } from 'react';
import { AlignCenter, AlignLeft, AlignRight, ChevronDown, GripVertical, Trash2 } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

export type ModuleLayout = 'block' | 'left' | 'right';

const WIDTH_PRESETS = [25, 33, 40, 50, 60, 75, 100];
const LAYOUTS = [
  { value: 'left', icon: AlignLeft, label: 'module.layoutLeft' },
  { value: 'block', icon: AlignCenter, label: 'module.layoutBlock' },
  { value: 'right', icon: AlignRight, label: 'module.layoutRight' },
] as const;

/** 换排版：从整块改成靠边时，整宽 100 顺手缩到 50，否则文字没地方绕 */
export function layoutPatch(layout: ModuleLayout, width: number): { layout: ModuleLayout; width: number } {
  return { layout, width: layout !== 'block' && width === 100 ? 50 : width };
}

/** 模块 NodeView 外层：pinned（选中 / 正在改文字）时一圈灰描边，工具条常亮 */
export function moduleWrapperClass(pinned: boolean): string {
  return cn('group not-prose relative rounded-xl', pinned && 'ring-2 ring-foreground/15');
}

export function ModuleToolbar({ pinned, layout, width, onChange, onDelete, children }: {
  /** 选中或正在改文字：常亮；否则悬停 / 焦点在模块里才出 */
  pinned: boolean;
  layout: ModuleLayout;
  width: number;
  onChange: (patch: { layout: ModuleLayout; width: number }) => void;
  onDelete: () => void;
  /** 模块自己的按钮，排在宽度与删除之间 */
  children?: ReactNode;
}) {
  const { t } = useTranslation('editor');
  // 宽度菜单开着时工具条不能跟着悬停消失（菜单在 portal 里，鼠标移过去就离开了模块）
  const [menuOpen, setMenuOpen] = useState(false);
  const shown = pinned || menuOpen;
  const widthOptions = [...new Set([...WIDTH_PRESETS, width])].sort((a, b) => a - b);
  return (
    // 浮在模块上沿之外；用下内边距而不是外边距留缝，鼠标从模块移上去途中不会断开悬停
    <div className={cn(
      'absolute bottom-full z-10 pb-1.5 transition-opacity',
      layout === 'right' ? 'right-0' : 'left-0',
      shown
        ? 'opacity-100'
        : 'pointer-events-none opacity-0 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100',
    )}>
      <div role="toolbar" aria-label={t('module.toolbar')}
        className="flex items-center gap-0.5 whitespace-nowrap rounded-lg border border-border bg-background p-1 shadow-lg">
        <span data-drag-handle className="flex cursor-grab items-center px-0.5 text-muted-foreground" title={t('module.drag')}><GripVertical className="size-3.5" /></span>
        <span className="mx-0.5 h-4 w-px bg-border" />
        {LAYOUTS.map(({ value, icon: Icon, label }) => (
          <Button key={value} variant="ghost" size="icon-xs" aria-label={t(label)} title={t(label)} aria-pressed={layout === value}
            className={layout === value ? 'bg-accent text-foreground' : 'text-muted-foreground'} onClick={() => onChange(layoutPatch(value, width))}><Icon /></Button>
        ))}
        {/* 不用原生 select：它的弹层在编辑器里点了不生效（选中模块时 NodeView 重绘，选项落空） */}
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger aria-label={t('module.widthLabel')} title={t('module.widthLabel')} onMouseDown={event => event.stopPropagation()}
            className="flex h-6 items-center gap-0.5 rounded-md px-1.5 text-meta text-muted-foreground tabular-nums hover:bg-accent hover:text-foreground focus:outline-none data-popup-open:bg-accent">
            {width}%<ChevronDown className="size-2.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-auto min-w-20">
            <DropdownMenuRadioGroup value={String(width)} onValueChange={(value: string) => onChange({ layout, width: Number(value) })}>
              {widthOptions.map(option => (
                <DropdownMenuRadioItem key={option} value={String(option)} closeOnClick className="tabular-nums">{option}%</DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <span className="mx-0.5 h-4 w-px bg-border" />
        {children}
        <Button variant="ghost" size="icon-xs" aria-label={t('module.delete')} title={t('module.delete')} className="text-muted-foreground" onClick={onDelete}><Trash2 className="size-3" /></Button>
      </div>
    </div>
  );
}
