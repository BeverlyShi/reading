/**
 * TopicWorkspaceHeader — 主题工作区头部（一行，高 48，横跨整宽）。
 *
 * 左：面包屑「主题 / 主题名」+ 研究状态胶囊。面包屑只到主题，不管当前标签是什么都不变；
 * 切换 / 新建总结在标签条末尾的「+」菜单里。状态胶囊点开是状态单选。
 * 专注态（整屏阅读）时标签条藏了，面包屑接「/ 书名」+ 按下态的 ⤢ +「Esc 退出」；主题名变成可点，点了也是退出专注。
 * 右：「地图」开关（给了 onToggleMap 才出）与「⋯」——固定 / 取消固定、重命名主题、
 * 删除当前这篇总结（焦点在本主题总结上才出）、删除主题。动作都由调用方给。
 */

import { Map as MapIcon, Maximize2, MoreHorizontal, Pencil, Pin, PinOff, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { topicOutputs } from '@/services/topics/topicStats';
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { BTN_SM_GHOST } from '@/components/materials/MaterialActions';
import { MENU_ITEM, TopicStatusRadioGroup } from './TopicActionsMenu';
import { useTranslation } from 'react-i18next';

/** .icon-btn */
const ICON_BTN = 'flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring';

/** 胶囊里的状态色点：待研究 = 灰描边空心，研究中 = 琥珀半实心，阶段完成 = 绿实心 */
function StatusPillDot({ status }: { status: QuestionStatus }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 8 8"
      data-status-dot={status}
      className={cn(
        'size-2 shrink-0',
        // i18n-exception: 状态值比较
        status === '已回答' ? 'text-success' : status === '部分回答' ? 'text-warning' : 'text-muted-foreground/70',
      )}
    >
      {/* i18n-exception: 状态值比较 */}
      {status === '已回答' ? (
        <circle cx="4" cy="4" r="4" fill="currentColor" />
      ) : (
        <>
          {/* design-token-exception: 自绘状态点的描边，不是 lucide 图标 */}
          <circle cx="4" cy="4" r="3.4" fill="none" stroke="currentColor" strokeWidth="1.2" />
          {/* i18n-exception: 状态值比较 */}
          {status === '部分回答' && <path d="M4 1.6a2.4 2.4 0 0 1 0 4.8z" fill="currentColor" />}
        </>
      )}
    </svg>
  );
}

export function TopicWorkspaceHeader({
  title, topicRel, index, activeRel, status, pinned, editable, mapOpen = false, focus,
  onOpenTopicsRoot, onSetStatus, onToggleMap, onTogglePin, onRename, onDelete, onDeleteOutput,
}: {
  title: string;
  /** 这个主题的 rel：认出焦点标签是不是本主题的总结（「⋯」里的删除这篇总结） */
  topicRel: string;
  index: WikiIndex;
  /** 聚焦栏当前那一页（停在主标签时为 null） */
  activeRel: string | null;
  status: QuestionStatus;
  pinned: boolean;
  /** 文档还在读 / 审查锁定时，改状态暂不可用 */
  editable: boolean;
  /** 地图开着：「地图」按钮是按下态 */
  mapOpen?: boolean;
  /** 专注态：正在整屏读的那本书与退出动作 */
  focus?: { title: string; onExit: () => void } | null;
  onOpenTopicsRoot: () => void;
  onSetStatus: (status: QuestionStatus) => void;
  /** 不给就不出「地图」按钮 */
  onToggleMap?: () => void;
  onTogglePin: () => void;
  onRename: () => void;
  onDelete: () => void;
  /** 删除焦点所在的这篇总结（走调用方的确认流程） */
  onDeleteOutput?: (output: { rel: string; title: string }) => void;
}) {
  const { t } = useTranslation('topics');
  const current = activeRel ? topicOutputs(index, topicRel).find(output => output.rel === activeRel) : undefined;

  return (
    <div data-tauri-drag-region="deep" className="flex h-12 shrink-0 items-center gap-2 border-b border-border pr-4 pl-[18px]">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <Breadcrumb aria-label={t('header.navLabel')} className="min-w-0">
          <BreadcrumbList className="flex-nowrap gap-1.5 text-sm">
            <BreadcrumbItem className="shrink-0">
              <button
                type="button"
                onClick={onOpenTopicsRoot}
                className="h-7 -mx-1.5 rounded-md px-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                {t('header.topics')}
              </button>
            </BreadcrumbItem>
            <BreadcrumbSeparator className="shrink-0 text-muted-foreground/50">/</BreadcrumbSeparator>
            <BreadcrumbItem className="min-w-0 shrink">
              {focus ? (
                <h1 className="min-w-0">
                  <button
                    type="button"
                    title={title}
                    onClick={focus.onExit}
                    className="h-7 -mx-1.5 max-w-full truncate rounded-md px-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                  >
                    {title}
                  </button>
                </h1>
              ) : (
                <h1 title={title} aria-current="page" className="truncate text-sm font-semibold text-foreground">{title}</h1>
              )}
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>

        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={t('header.statusFor', { status: STATUS_LABEL[status] })}
            disabled={!editable}
            className="inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full border border-border px-2 text-[11px] text-foreground/70 outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <StatusPillDot status={status} />
            {STATUS_LABEL[status]}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-auto min-w-[196px]">
            <TopicStatusRadioGroup status={status} label={t('header.status')} onSetStatus={onSetStatus} />
          </DropdownMenuContent>
        </DropdownMenu>

        {focus && (
          <>
            <span aria-hidden="true" className="shrink-0 text-sm text-muted-foreground/50">/</span>
            <span title={focus.title} aria-current="page" className="min-w-0 truncate text-sm font-semibold text-foreground">{focus.title}</span>
            <button
              type="button"
              aria-label={t('header.exitFocus')}
              aria-pressed="true"
              title={t('header.exitFocusEsc')}
              onClick={focus.onExit}
              className={cn(ICON_BTN, 'bg-muted text-foreground')}
            >
              <Maximize2 className="size-3" />
            </button>
            <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground/70">{t('header.escToExit')}</span>
          </>
        )}
      </div>

      {onToggleMap && (
        <Button
          variant="ghost"
          aria-pressed={mapOpen}
          onClick={onToggleMap}
          className={cn(BTN_SM_GHOST, 'gap-1.5', mapOpen && 'bg-primary/10 text-primary hover:bg-primary/10 hover:text-primary')}
        >
          <MapIcon aria-hidden="true" className="size-3" />{t('header.map')}
        </Button>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger aria-label={t('actionsFor', { title })} title={t('more')} className={ICON_BTN}>
          <MoreHorizontal className="size-3" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-[196px]">
          <DropdownMenuItem className={MENU_ITEM} onClick={onTogglePin}>
            {pinned ? <PinOff className="size-3" /> : <Pin className="size-3" />}
            <span className="flex-1">{pinned ? t('menu.unpin') : t('menu.pin')}</span>
          </DropdownMenuItem>
          <DropdownMenuItem className={MENU_ITEM} onClick={onRename}>
            <Pencil className="size-3" />
            <span className="flex-1">{t('renameDialog.title')}</span>
          </DropdownMenuItem>
          {current && onDeleteOutput && (
            <DropdownMenuItem className={MENU_ITEM} onClick={() => onDeleteOutput({ rel: current.rel, title: current.title })}>
              <Trash2 className="size-3" />
              <span className="flex-1">{t('header.deleteOutput')}</span>
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" className={MENU_ITEM} onClick={onDelete}>
            <Trash2 className="size-3" />
            <span className="flex-1">{t('menu.delete')}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

