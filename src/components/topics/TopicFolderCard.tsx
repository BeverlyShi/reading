/**
 * TopicFolderCard — 主题首页的文件夹卡（照原型 home.js 的 folderCard）。
 *
 * 文件夹造型用 TopicFolderVisual（Rare UI 白色磨砂文件夹）：纸张露出前两份资料，卡片上不写数量，悬停 / 聚焦翻盖、右上角「⋯」淡入。
 * 标题下不再挂状态 / 时间行；已固定时标题文字左边带一枚小图钉；传 showStatus 时标题前带状态圈（首页一律带）。
 * 点文件夹造型 = 打开主题；点标题 = 原地改名（InlineTopicTitle，两行省略照旧），改名中卡片不可拖。
 * 卡片可按 TOPIC_DRAG_TYPE 拖进侧栏固定。「⋯」菜单（TopicMenuContent，工作区头部共用）：固定 / 取消固定、状态单选、重命名（进原地改名）、删除。
 *
 * 多选（传了 onSelect 才有）：左上角外溢一枚圆形勾选框，悬停卡片时出现、页面有选中时常驻；
 * Cmd/Ctrl+点击切换、Shift+点击区间，已有选中时点文件夹 / 标题也是切换（不打开、不改名）。
 * 选中时文件夹造型外层容器加品牌色描边与浅底（不碰 TopicFolderVisual 本身，翻盖动画照旧）。
 */

import { useState } from 'react';
import { MoreHorizontal, Pin } from 'lucide-react';
import { TOPIC_DRAG_TYPE } from '@/lib/dragTypes';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { InlineTopicTitle } from './InlineTopicTitle';
import { TopicCheckbox } from './TopicCheckbox';
import { TopicFolderVisual } from './TopicFolderVisual';
import { TopicMenuContent } from './TopicActionsMenu';
import { StatusRing } from './topicVisuals';
import { selectionCapture } from './topicsLayout';
import './topicHome.css';
import { useTranslation } from 'react-i18next';
import { isTriageTopic } from '@/services/topics/triageTopic';

export function TopicFolderCard({
  page, materials, pinned, showStatus = false, editing = false, selected = false, selecting = false, onSelect,
  onOpen, onTogglePin, onSetStatus, onDelete,
  onStartRename, validateRename, onCommitRename, onCancelRename,
}: {
  page: WikiPage;
  /** 该主题的资料（已按归属口径去重、过滤），纸张取前两份 */
  materials: Book[];
  pinned: boolean;
  /** 标题前显示状态圈 */
  showStatus?: boolean;
  /** 标题正在原地改名 */
  editing?: boolean;
  /** 已选中 */
  selected?: boolean;
  /** 页面有任何选中：勾选框常驻、普通点击变切换 */
  selecting?: boolean;
  /** 切换选中；range = Shift 区间。不传就没有多选 */
  onSelect?: (range: boolean) => void;
  onOpen: () => void;
  onTogglePin: () => void;
  onSetStatus: (status: QuestionStatus) => void;
  onDelete: () => void;
  onStartRename: () => void;
  validateRename: (title: string) => string | null;
  onCommitRename: (title: string) => Promise<string | null>;
  onCancelRename: () => void;
}) {
  const { t } = useTranslation('topics');
  const [dragging, setDragging] = useState(false);
  // i18n-exception: 缺省状态是落盘的 frontmatter 值
  const status = page.status ?? '未解答';
  const capture = onSelect ? selectionCapture({ selecting, editing, onSelect }) : null;
  // 固定主题「待整理」不能改名、不能删
  const locked = isTriageTopic(page.rel);

  return (
    <div
      data-topic-card={page.rel}
      data-selected={selected || undefined}
      onMouseDownCapture={capture?.onMouseDownCapture}
      onClickCapture={capture?.onClickCapture}
      draggable={!editing}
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
      className={cn('topic-card topic-folder-trigger group/folder relative flex min-w-0 flex-col gap-2 text-left', dragging && 'topic-card--dragging')}
    >
      <div
        className={cn('cursor-pointer rounded-[14px] transition-[background-color,box-shadow]', selected && 'bg-primary/5 ring-2 ring-primary')}
        onClick={onOpen}
      >
        <TopicFolderVisual materials={materials} />
      </div>

      {onSelect && (
        <TopicCheckbox
          checked={selected}
          label={t('selectItem', { title: page.title })}
          shape="round"
          shown={selecting}
          revealClassName="group-hover/folder:opacity-100"
          onToggle={event => onSelect(event.shiftKey)}
          className="absolute -top-2 -left-2 z-[3]"
        />
      )}

      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={t('actionsFor', { title: page.title })}
          title={t('more')}
          data-select-ignore=""
          className="topic-card__menu absolute top-[18px] right-1.5 z-[2] flex size-7 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        >
          <MoreHorizontal className="size-3" />
        </DropdownMenuTrigger>
        <TopicMenuContent
          pinned={pinned}
          status={status}
          onTogglePin={onTogglePin}
          onSetStatus={onSetStatus}
          renameInline
          onRename={locked ? undefined : onStartRename}
          onDelete={locked ? undefined : onDelete}
        />
      </DropdownMenu>

      <InlineTopicTitle
        title={page.title}
        editing={editing}
        onStartEdit={locked ? undefined : onStartRename}
        validate={validateRename}
        onCommit={onCommitRename}
        onCancel={onCancelRename}
        className="-mx-1 line-clamp-2 w-fit max-w-[calc(100%+8px)] text-[13px] leading-[1.35] font-semibold"
        editClassName="text-[13px] leading-[1.35] font-semibold"
        inputClassName="h-[26px]"
      >
        {showStatus && <StatusRing status={status} className="mr-1.5 inline-block shrink-0 align-[-2px]" />}
        {pinned && (
          <span role="img" aria-label={t('pinned')} title={t('pinned')} className="mr-1 inline-flex shrink-0 align-[-1px] text-muted-foreground">
            <Pin className="size-2.5" />
          </span>
        )}
      </InlineTopicTitle>
    </div>
  );
}
