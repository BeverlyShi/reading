/**
 * TopicWorkspaceHeader — 主题工作区头部（一行，高 48，横跨左栏与标签区）。
 *
 * 左：面包屑「主题 / 主题名 / 当前总结 ▾」+ 研究状态胶囊。第三段是总结切换下拉：列这个主题的全部总结
 * （最近更新的在前，当前那篇打勾），末尾「新建总结」。第三段的标题：焦点在本主题某篇总结上就是它（加粗）；
 * 焦点在别的标签（原文、概念等）就是最近一篇（不加粗）；一篇都没有写淡色「还没有总结」。
 * 状态胶囊点开是状态单选。右：「地图」开关（给了 onToggleMap 才出）与「⋯」——固定 / 取消固定、重命名主题、
 * 删除当前这篇总结（焦点在本主题总结上才出）、删除主题。动作都由调用方给。
 */

import { Check, ChevronDown, Map as MapIcon, MoreHorizontal, Pencil, Pin, PinOff, Plus, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { formatMonthDayFromMs } from '@/services/wiki/pageView';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { topicOutputs } from '@/services/topics/topicStats';
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { BTN_SM_GHOST } from '@/components/materials/MaterialActions';
import { MENU_ITEM, TopicStatusRadioGroup } from './TopicActionsMenu';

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
        status === '已回答' ? 'text-success' : status === '部分回答' ? 'text-warning' : 'text-muted-foreground/70',
      )}
    >
      {status === '已回答' ? (
        <circle cx="4" cy="4" r="4" fill="currentColor" />
      ) : (
        <>
          {/* design-token-exception: 自绘状态点的描边，不是 lucide 图标 */}
          <circle cx="4" cy="4" r="3.4" fill="none" stroke="currentColor" strokeWidth="1.2" />
          {status === '部分回答' && <path d="M4 1.6a2.4 2.4 0 0 1 0 4.8z" fill="currentColor" />}
        </>
      )}
    </svg>
  );
}

export function TopicWorkspaceHeader({
  title, topicRel, index, activeRel, status, pinned, editable, mapOpen = false,
  onOpenTopicsRoot, onSetStatus, onOpenOutput, onNewOutput, onToggleMap, onTogglePin, onRename, onDelete, onDeleteOutput,
}: {
  title: string;
  /** 这个主题的 rel：列它的总结 */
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
  onOpenTopicsRoot: () => void;
  onSetStatus: (status: QuestionStatus) => void;
  /** 切到某篇总结（已开的标签激活，不重复开） */
  onOpenOutput: (rel: string) => void;
  onNewOutput: () => void;
  /** 不给就不出「地图」按钮 */
  onToggleMap?: () => void;
  onTogglePin: () => void;
  onRename: () => void;
  onDelete: () => void;
  /** 删除焦点所在的这篇总结（走调用方的确认流程） */
  onDeleteOutput?: (output: { rel: string; title: string }) => void;
}) {
  const outputs = topicOutputs(index, topicRel);
  const current = activeRel ? outputs.find(output => output.rel === activeRel) : undefined;
  const shown = current ?? outputs[0];

  return (
    <div data-tauri-drag-region className="flex h-12 shrink-0 items-center gap-2 border-b border-border pr-4 pl-[18px]">
      <div className="flex min-w-0 flex-1 items-center gap-2.5">
        <Breadcrumb aria-label="主题导航" className="min-w-0">
          <BreadcrumbList className="flex-nowrap gap-1.5 text-sm">
            <BreadcrumbItem className="shrink-0">
              <button
                type="button"
                onClick={onOpenTopicsRoot}
                className="h-7 -mx-1.5 rounded-md px-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                主题
              </button>
            </BreadcrumbItem>
            <BreadcrumbSeparator className="shrink-0 text-muted-foreground/50">/</BreadcrumbSeparator>
            <BreadcrumbItem className="min-w-0 max-w-[40%] shrink">
              <h1 title={title} className="truncate text-sm font-normal text-muted-foreground">{title}</h1>
            </BreadcrumbItem>
            <BreadcrumbSeparator className="shrink-0 text-muted-foreground/50">/</BreadcrumbSeparator>
            <BreadcrumbItem className="min-w-0">
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label={shown ? `切换总结：${shown.title}` : '切换总结：还没有总结'}
                  title={shown?.title}
                  className="flex h-7 min-w-0 items-center gap-1 rounded-md px-1.5 -mx-1.5 text-sm outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-expanded:bg-muted"
                >
                  <span
                    data-current-output={current ? '' : undefined}
                    className={cn('truncate', !shown ? 'text-muted-foreground/70' : current ? 'font-semibold text-foreground' : 'text-foreground')}
                  >
                    {shown ? shown.title : '还没有总结'}
                  </span>
                  <ChevronDown aria-hidden="true" className="size-3 shrink-0 text-muted-foreground" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="w-auto min-w-[240px] max-w-[360px]">
                  {outputs.length > 0 && (
                    <>
                      <DropdownMenuGroup>
                        <DropdownMenuLabel className="px-2 pt-1.5 pb-0.5 text-[11px] font-normal">{title}的总结</DropdownMenuLabel>
                        {outputs.map(output => {
                          const updated = formatMonthDayFromMs(output.mtimeMs);
                          const selected = output.rel === current?.rel;
                          return (
                            <DropdownMenuItem
                              key={output.rel}
                              data-selected={selected ? '' : undefined}
                              className={MENU_ITEM}
                              onClick={() => onOpenOutput(output.rel)}
                            >
                              <span className="flex size-3 shrink-0 items-center justify-center">
                                {selected && <Check aria-hidden="true" className="size-3" />}
                              </span>
                              <span title={output.title} className="min-w-0 flex-1 truncate">{output.title}</span>
                              {updated && <span className="shrink-0 text-[11px] text-muted-foreground/70">{updated}</span>}
                            </DropdownMenuItem>
                          );
                        })}
                      </DropdownMenuGroup>
                      <DropdownMenuSeparator />
                    </>
                  )}
                  <DropdownMenuItem className={MENU_ITEM} onClick={onNewOutput}>
                    <Plus aria-hidden="true" className="size-3" />
                    <span className="flex-1">新建总结</span>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>

        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={`研究状态：${STATUS_LABEL[status]}`}
            disabled={!editable}
            className="inline-flex h-[22px] shrink-0 items-center gap-1.5 rounded-full border border-border px-2 text-[11px] text-foreground/70 outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
          >
            <StatusPillDot status={status} />
            {STATUS_LABEL[status]}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-auto min-w-[196px]">
            <TopicStatusRadioGroup status={status} label="研究状态" onSetStatus={onSetStatus} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {onToggleMap && (
        <Button
          variant="ghost"
          aria-pressed={mapOpen}
          onClick={onToggleMap}
          className={cn(BTN_SM_GHOST, 'gap-1.5', mapOpen && 'bg-primary/10 text-primary hover:bg-primary/10 hover:text-primary')}
        >
          <MapIcon aria-hidden="true" className="size-3" />地图
        </Button>
      )}

      <DropdownMenu>
        <DropdownMenuTrigger aria-label={`主题操作：${title}`} title="更多" className={ICON_BTN}>
          <MoreHorizontal className="size-3" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-[196px]">
          <DropdownMenuItem className={MENU_ITEM} onClick={onTogglePin}>
            {pinned ? <PinOff className="size-3" /> : <Pin className="size-3" />}
            <span className="flex-1">{pinned ? '从侧栏取消固定' : '固定到侧栏'}</span>
          </DropdownMenuItem>
          <DropdownMenuItem className={MENU_ITEM} onClick={onRename}>
            <Pencil className="size-3" />
            <span className="flex-1">重命名主题</span>
          </DropdownMenuItem>
          {current && onDeleteOutput && (
            <DropdownMenuItem className={MENU_ITEM} onClick={() => onDeleteOutput({ rel: current.rel, title: current.title })}>
              <Trash2 className="size-3" />
              <span className="flex-1">删除这篇总结</span>
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" className={MENU_ITEM} onClick={onDelete}>
            <Trash2 className="size-3" />
            <span className="flex-1">删除主题</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

