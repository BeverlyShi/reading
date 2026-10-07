/**
 * TopicActionsMenu — 主题「⋯」菜单的内容：固定 / 取消固定、状态单选、重命名、删除。
 * 首页文件夹卡与主题工作区头部共用，触发按钮各自出。
 * 首页的「重命名」是原地改名（renameInline）：选它时菜单关闭不把焦点还给「⋯」，免得刚聚焦的输入框立刻失焦。
 */

import { useRef } from 'react';
import { Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import {
  DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { HOME_STATUS_ORDER, StatusRing } from './topicVisuals';

/** .menu .opt */
export const MENU_ITEM = 'min-h-8 gap-2.5 px-2 py-1.5 text-[13px]';

export function TopicStatusRadioGroup({ status, label, onSetStatus }: {
  status: QuestionStatus;
  label: string;
  onSetStatus: (status: QuestionStatus) => void;
}) {
  return (
    <DropdownMenuGroup>
      <DropdownMenuLabel className="px-2 pt-1.5 pb-0.5 text-[11px] font-normal">{label}</DropdownMenuLabel>
      <DropdownMenuRadioGroup
        value={status}
        onValueChange={value => { if (value !== status) onSetStatus(value as QuestionStatus); }}
      >
        {HOME_STATUS_ORDER.map(s => (
          <DropdownMenuRadioItem key={s} value={s} closeOnClick className={cn(MENU_ITEM, 'pr-8')}>
            <StatusRing status={s} />
            <span className="flex-1">{STATUS_LABEL[s]}</span>
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </DropdownMenuGroup>
  );
}

export function TopicMenuContent({ pinned, status, onTogglePin, onSetStatus, onRename, onDelete, renameInline = false }: {
  pinned: boolean;
  status: QuestionStatus;
  onTogglePin: () => void;
  onSetStatus: (status: QuestionStatus) => void;
  onRename: () => void;
  onDelete: () => void;
  /** 重命名走原地输入框：选「重命名」后关菜单不还焦点 */
  renameInline?: boolean;
}) {
  const renamingRef = useRef(false);
  return (
    <DropdownMenuContent
      align="end"
      className="w-auto min-w-[196px]"
      finalFocus={() => {
        if (!renamingRef.current) return true;
        renamingRef.current = false;
        return false;
      }}
    >
      <DropdownMenuItem className={MENU_ITEM} onClick={onTogglePin}>
        {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
        <span className="flex-1">{pinned ? '从侧栏取消固定' : '固定到侧栏'}</span>
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <TopicStatusRadioGroup status={status} label="状态" onSetStatus={onSetStatus} />
      <DropdownMenuSeparator />
      <DropdownMenuItem
        className={MENU_ITEM}
        onClick={() => {
          renamingRef.current = renameInline;
          onRename();
        }}
      >
        <Pencil className="size-3.5" />
        <span className="flex-1">重命名</span>
      </DropdownMenuItem>
      <DropdownMenuItem variant="destructive" className={MENU_ITEM} onClick={onDelete}>
        <Trash2 className="size-3.5" />
        <span className="flex-1">删除主题</span>
      </DropdownMenuItem>
    </DropdownMenuContent>
  );
}
