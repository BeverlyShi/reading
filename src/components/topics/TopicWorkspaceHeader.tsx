/**
 * TopicWorkspaceHeader — 主题工作区头部（照原型 topic.js 的 `.ws-head`，高 56，横跨左栏与标签区）。
 *
 * 左：面包屑「主题 › 主题标题」（「主题」回主题首页）。右：目录开关、状态胶囊（.status-btn，下拉改状态）、添加资料、
 * 新建文档、图钉切换、「⋯」（与首页主题卡同一套菜单）。动作都由调用方给。主题没有正文，不出目录开关（只有还没迁过正文的存量主题才出）。
 */

import { ChevronDown, ChevronRight, List, MoreHorizontal, PenLine, Pin, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { BTN_SM_GHOST } from '@/components/materials/MaterialActions';
import { StatusDot } from './topicVisuals';
import { TopicMenuContent, TopicStatusRadioGroup } from './TopicActionsMenu';

/** .crumbs button */
const CRUMB = 'rounded-md px-1.5 py-[3px] whitespace-nowrap hover:bg-muted hover:text-foreground';
/** .icon-btn */
const ICON_BTN = 'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';

export function TopicWorkspaceHeader({
  title, status, pinned, outlineOpen, editable, showOutline = true,
  onOpenTopicsRoot, onToggleOutline, onSetStatus, onAddMaterial, onNewOutput, onTogglePin, onRename, onDelete,
}: {
  title: string;
  status: QuestionStatus;
  pinned: boolean;
  outlineOpen: boolean;
  /** 文档还在读 / 审查锁定时，改状态与添加资料暂不可用 */
  editable: boolean;
  /** 还没迁过正文的存量主题才有目录可开 */
  showOutline?: boolean;
  onOpenTopicsRoot: () => void;
  onToggleOutline: () => void;
  onSetStatus: (status: QuestionStatus) => void;
  onAddMaterial: () => void;
  onNewOutput: () => void;
  onTogglePin: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  const pinTitle = pinned ? '已固定到侧栏，点击取消' : '固定到侧栏';
  return (
    <div data-tauri-drag-region className="flex min-h-14 shrink-0 items-center gap-2 border-b border-border pt-3 pr-4 pb-2.5 pl-[18px]">
      <nav aria-label="主题导航" className="flex min-w-0 flex-1 items-center gap-0.5 text-[13px] text-muted-foreground">
        <button type="button" onClick={onOpenTopicsRoot} className={CRUMB}>主题</button>
        <ChevronRight aria-hidden="true" className="size-3 shrink-0" />
        <span aria-current="page" title={title} className="truncate px-1.5 py-[3px] font-semibold text-foreground">{title}</span>
      </nav>

      {showOutline && (
        <Button variant="ghost" aria-expanded={outlineOpen} onClick={onToggleOutline} className={cn(BTN_SM_GHOST, 'gap-1.5')}>
          <List className="size-[13px]" />目录
        </Button>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger
          aria-label={`研究状态：${STATUS_LABEL[status]}`}
          disabled={!editable}
          className="inline-flex h-[26px] shrink-0 items-center gap-1.5 rounded-full border border-border px-[9px] text-xs text-foreground/70 outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        >
          <StatusDot status={status} />
          {STATUS_LABEL[status]}
          <ChevronDown aria-hidden="true" className="size-3" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-[196px]">
          <TopicStatusRadioGroup status={status} label="研究状态" onSetStatus={onSetStatus} />
        </DropdownMenuContent>
      </DropdownMenu>

      <Button variant="outline" disabled={!editable} onClick={onAddMaterial} className="h-7 gap-1.5 rounded-md px-2.5 text-xs font-medium">
        <Plus className="size-[13px]" />添加资料
      </Button>
      <Button onClick={onNewOutput} className="h-7 gap-1.5 rounded-md px-2.5 text-xs font-medium">
        <PenLine className="size-[13px]" />新建主题页
      </Button>

      <button
        type="button"
        aria-pressed={pinned}
        aria-label={pinTitle}
        title={pinTitle}
        onClick={onTogglePin}
        className={cn(ICON_BTN, pinned && 'bg-primary/10 text-primary hover:bg-primary/10 hover:text-primary')}
      >
        <Pin className="size-[15px]" />
      </button>

      <DropdownMenu>
        <DropdownMenuTrigger aria-label={`主题操作：${title}`} title="更多" className={ICON_BTN}>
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
    </div>
  );
}
