/**
 * TopicFolderCard — 主题首页的文件夹卡（照原型 home.js 的 folderCard）。
 *
 * 文件夹造型用 TopicFolderVisual（Rare UI 白色磨砂文件夹）：纸张露出前两份资料，卡片上不写数量，悬停 / 聚焦翻盖、右上角「⋯」淡入。
 * 标题下不再挂状态 / 时间行；已固定时标题文字左边带一枚小图钉；不分组显示时（showStatus）标题前带状态圈。
 * 卡片可按 TOPIC_DRAG_TYPE 拖进侧栏固定。「⋯」菜单（TopicMenuContent，工作区头部共用）：固定 / 取消固定、状态单选、重命名、删除。
 */

import { useState } from 'react';
import { MoreHorizontal, Pin } from 'lucide-react';
import { TOPIC_DRAG_TYPE } from '@/lib/dragTypes';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { TopicFolderVisual } from './TopicFolderVisual';
import { TopicMenuContent } from './TopicActionsMenu';
import { StatusRing } from './topicVisuals';
import './topicHome.css';

export function TopicFolderCard({
  page, materials, pinned, showStatus = false,
  onOpen, onTogglePin, onSetStatus, onRename, onDelete,
}: {
  page: WikiPage;
  /** 该主题的资料（已按归属口径去重、过滤），纸张取前两份 */
  materials: Book[];
  pinned: boolean;
  /** 标题前显示状态圈（不按状态分组时用） */
  showStatus?: boolean;
  onOpen: () => void;
  onTogglePin: () => void;
  onSetStatus: (status: QuestionStatus) => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const [dragging, setDragging] = useState(false);
  const status = page.status ?? '未解答';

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
      className={cn('topic-card topic-folder-trigger relative flex min-w-0 flex-col gap-2 text-left', dragging && 'topic-card--dragging')}
    >
      <div className="cursor-pointer" onClick={onOpen}>
        <TopicFolderVisual materials={materials} />
      </div>

      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`主题操作：${page.title}`}
          title="更多"
          className="topic-card__menu absolute top-[18px] right-1.5 z-[2] flex size-7 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <MoreHorizontal className="size-[15px]" />
        </DropdownMenuTrigger>
        <TopicMenuContent
          pinned={pinned}
          status={status}
          onTogglePin={onTogglePin}
          onSetStatus={onSetStatus}
          onRename={onRename}
          onDelete={onDelete}
        />
      </DropdownMenu>

      <button
        type="button"
        title={page.title}
        onClick={onOpen}
        className="line-clamp-2 cursor-pointer px-0.5 text-left text-[13px] leading-[1.35] font-semibold outline-hidden focus-visible:underline"
      >
        {showStatus && <StatusRing status={status} className="mr-1.5 inline-block align-[-2px]" />}
        {pinned && (
          <span role="img" aria-label="已固定到侧栏" title="已固定到侧栏" className="mr-1 inline-flex align-[-1px] text-muted-foreground">
            <Pin className="size-[11px]" />
          </span>
        )}
        {page.title}
      </button>
    </div>
  );
}
