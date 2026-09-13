/**
 * TopicFolderCard — 主题首页的文件夹卡（照原型 home.js 的 folderCard）。
 *
 * 纸张露出前两份资料的类型色，磨砂前片写「N 份资料 · M 篇产出」，悬停翻盖、右上角「⋯」淡入。
 * 卡片可按 TOPIC_DRAG_TYPE 拖进侧栏固定。「⋯」菜单：固定 / 取消固定、状态单选、重命名、删除。
 */

import { useState, type ReactNode } from 'react';
import { MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import { TOPIC_DRAG_TYPE } from '@/lib/dragTypes';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel,
  DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { formatTint, HOME_STATUS_ORDER, StatusDot } from './topicVisuals';
import './topicHome.css';

/** .menu .opt */
const MENU_ITEM = 'min-h-8 gap-2.5 px-2 py-1.5 text-[13px]';

function Paper({ book, back = false }: { book?: Book; back?: boolean }) {
  return (
    <div className={cn('topic-fold__paper', back && 'topic-fold__paper--back')}>
      {book ? (
        <>
          <i className="topic-fold__type" style={{ background: formatTint(book.format) }} />
          <i />
          <i style={{ width: '55%' }} />
        </>
      ) : (
        <>
          <i style={{ marginTop: 12 }} />
          <i style={{ width: '60%' }} />
        </>
      )}
    </div>
  );
}

export function TopicFolderCard({
  page, materials, outputCount, pinned, edited,
  onOpen, onTogglePin, onSetStatus, onRename, onDelete,
}: {
  page: WikiPage;
  /** 该主题的资料（已按归属口径去重、过滤），纸张取前两份 */
  materials: Book[];
  outputCount: number;
  pinned: boolean;
  /** 编辑时间的相对文案；取不到时间就不传 */
  edited: string | null;
  onOpen: () => void;
  onTogglePin: () => void;
  onSetStatus: (status: QuestionStatus) => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const [dragging, setDragging] = useState(false);
  const status = page.status ?? '未解答';
  const sub: ReactNode = edited ? `${STATUS_LABEL[status]} · ${edited}` : STATUS_LABEL[status];

  return (
    <div
      data-topic-card={page.rel}
      draggable
      onDragStart={event => {
        setDragging(true);
        try {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData(TOPIC_DRAG_TYPE, page.rel);
        } catch {
          // 部分环境不给写 dataTransfer：拖不进侧栏，卡片本身不受影响
        }
      }}
      onDragEnd={() => setDragging(false)}
      className={cn('topic-card relative flex min-w-0 flex-col gap-2 text-left', dragging && 'topic-card--dragging')}
    >
      <div className="topic-fold" aria-hidden="true" onClick={onOpen}>
        <div className="topic-fold__tab" />
        <div className="topic-fold__back" />
        <Paper book={materials[1]} back />
        <Paper book={materials[0]} />
        <div className="topic-fold__front">
          <div className="topic-fold__meta">
            <span className="topic-fold__big">{materials.length}</span>份资料{outputCount > 0 && ` · ${outputCount} 篇产出`}
          </div>
        </div>
      </div>

      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`主题操作：${page.title}`}
          title="更多"
          className="topic-card__menu absolute top-[18px] right-1.5 z-[2] flex size-7 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <MoreHorizontal className="size-[15px]" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-[196px]">
          <DropdownMenuItem className={MENU_ITEM} onClick={onTogglePin}>
            {pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
            <span className="flex-1">{pinned ? '从侧栏取消固定' : '固定到侧栏'}</span>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuLabel className="px-2 pt-1.5 pb-0.5 text-[11px] font-normal">状态</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={status}
              onValueChange={value => { if (value !== status) onSetStatus(value as QuestionStatus); }}
            >
              {HOME_STATUS_ORDER.map(s => (
                <DropdownMenuRadioItem key={s} value={s} closeOnClick className={cn(MENU_ITEM, 'pr-8')}>
                  <StatusDot status={s} />
                  <span className="flex-1">{STATUS_LABEL[s]}</span>
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem className={MENU_ITEM} onClick={onRename}>
            <Pencil className="size-3.5" />
            <span className="flex-1">重命名</span>
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" className={MENU_ITEM} onClick={onDelete}>
            <Trash2 className="size-3.5" />
            <span className="flex-1">删除主题</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <button
        type="button"
        title={page.title}
        onClick={onOpen}
        className="line-clamp-2 cursor-pointer px-0.5 text-left text-[13px] leading-[1.35] font-semibold outline-hidden focus-visible:underline"
      >
        {page.title}
      </button>
      <div className="-mt-[5px] flex items-center gap-1.5 px-0.5 text-[11px] text-muted-foreground">
        <StatusDot status={status} />
        <span>{sub}</span>
        {pinned && (
          <span role="img" aria-label="已固定到侧栏" title="已固定到侧栏" className="ml-0.5 inline-flex">
            <Pin className="size-[11px]" />
          </span>
        )}
      </div>
    </div>
  );
}
