/**
 * WorkspaceTopBar — 画布工作台顶栏（画布导航改版）
 *
 * 接替原 CanvasWorkspacePage 内联顶栏：返回内容库 + 中间主题名下拉切换器 + 右侧 Agent 开关。
 *  - 主题镜头：中间显示当前主题名（点开下拉 = 当前主题高亮 + ✓ / 切换到其他主题）。切主题职责由左栏迁到此处。
 *  - 单书镜头（无 project）：中间显示书名纯文本，无下拉。
 * 下拉视觉沿用退役的 TopicNavigator 语言，按 design-spec v1.1 收敛（语义色 / 7 档字号 / 6 档圆角 / shadow-lg 弹层）。
 */

import { useState } from 'react';
import {
  ChevronLeft, ChevronDown, Check, FolderKanban, Folder,
  PanelLeftOpen, PanelRightClose, PanelRightOpen,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { OtherTheme } from './TopicNavigator';

interface WorkspaceTopBarProps {
  /** 返回「来时那一屏」 */
  onBack: () => void;
  /** 中间标题：主题镜头=主题名；单书镜头=书名 */
  title: string;
  /** true=主题镜头（标题可点开下拉切主题）；false=单书镜头（纯文本标题） */
  isTopicLens: boolean;
  /** 当前主题成员书数（主题镜头下拉里显示「N 本」） */
  bookCount: number;
  /** 其他研究主题（已排除当前），喂下拉「切换到其他主题」 */
  otherThemes: OtherTheme[];
  /** 横跳到其他主题的画布 */
  onSwitchTheme: (projectId: string) => void;
  /** Agent 栏当前是否展开（决定右侧开关图标朝向） */
  agentOpen: boolean;
  /** 切换 Agent 栏展开/收起 */
  onToggleAgent: () => void;
  /** 侧边栏是否已收起——收起时顶栏才出现「展开」入口 */
  sidebarCollapsed?: boolean;
  /** 展开侧边栏 */
  onExpandSidebar?: () => void;
}

/** 主题名下拉切换器（主题镜头专用）：当前主题高亮 + ✓，下方列出其他主题 */
function ThemeSwitcher({
  title, bookCount, otherThemes, onSwitchTheme,
}: {
  title: string; bookCount: number; otherThemes: OtherTheme[];
  onSwitchTheme: (projectId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        className="flex items-center gap-2 rounded-lg px-2.5 py-1 transition-colors hover:bg-muted"
      >
        <FolderKanban className="h-[15px] w-[15px] shrink-0 text-primary" />
        <span className="max-w-[36vw] truncate text-[13px] font-semibold text-foreground">{title}</span>
        <span className="shrink-0 rounded-md bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-primary">研究画布</span>
        <ChevronDown className={cn('h-3 w-3 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
      </button>

      {open && (
        <>
          {/* 透明背板：点外部关闭 */}
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute left-1/2 top-full z-50 mt-1.5 w-[300px] -translate-x-1/2 rounded-xl border border-border bg-popover p-1.5 shadow-lg">
            <div className="px-2.5 pb-1 pt-1 text-[10px] font-bold tracking-wide text-muted-foreground">切换研究主题</div>

            {/* 当前主题：高亮 + ✓ */}
            <div className="flex w-full items-center gap-2 rounded-lg bg-primary/10 px-2.5 py-2">
              <FolderKanban className="h-4 w-4 shrink-0 text-primary" />
              <span className="flex-1 truncate text-[13px] font-semibold text-primary">{title}</span>
              <span className="shrink-0 text-[11px] font-semibold tabular-nums text-muted-foreground">{bookCount} 本</span>
              <Check className="h-3.5 w-3.5 shrink-0 text-primary" />
            </div>

            {/* 其他主题 */}
            {otherThemes.length > 0 && <div className="mx-1.5 my-1 h-px bg-border" />}
            {otherThemes.length === 0 ? (
              <div className="px-2.5 py-1.5 text-[11px] text-muted-foreground/70">暂无其他主题</div>
            ) : (
              <div className="max-h-[210px] overflow-auto">
                {otherThemes.map(t => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => { onSwitchTheme(t.id); setOpen(false); }}
                    title={`切换到主题《${t.name}》的画布`}
                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-muted"
                  >
                    <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
                    <span className="flex-1 truncate text-[13px] font-medium text-foreground">{t.name}</span>
                    <span className="shrink-0 text-[11px] font-semibold tabular-nums text-muted-foreground">{t.bookCount} 本</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function WorkspaceTopBar({
  onBack, title, isTopicLens, bookCount, otherThemes, onSwitchTheme,
  agentOpen, onToggleAgent, sidebarCollapsed, onExpandSidebar,
}: WorkspaceTopBarProps) {
  return (
    <div
      data-tauri-drag-region
      // z-50：整条 header 抬到 body 之上。中间切换器用了 -translate-x-1/2(transform 会开新层叠上下文)，
      //  否则其下拉的 z-50 被困在该上下文里、被更靠后的画布兄弟节点盖住 → 下拉点不到（切主题失效）。
      className="relative z-50 flex h-11 shrink-0 select-none items-center gap-2 px-3"
    >
      <Button variant="ghost" size="sm" className="h-7 shrink-0 gap-1 px-2" onClick={onBack}>
        <ChevronLeft className="h-4 w-4" /> <span className="text-xs">内容库</span>
      </Button>
      {sidebarCollapsed && onExpandSidebar && (
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          onClick={onExpandSidebar}
          title="展开侧边栏"
        >
          <PanelLeftOpen className="h-[15px] w-[15px]" />
        </Button>
      )}

      {/* 中间：主题名下拉 / 单书名纯文本（绝对居中，不受左右内容宽度影响） */}
      <div className="pointer-events-none absolute left-1/2 flex -translate-x-1/2 items-center">
        <div className="pointer-events-auto">
          {isTopicLens ? (
            <ThemeSwitcher
              title={title}
              bookCount={bookCount}
              otherThemes={otherThemes}
              onSwitchTheme={onSwitchTheme}
            />
          ) : (
            <span className="max-w-[46vw] truncate text-[13px] font-semibold text-foreground">{title}</span>
          )}
        </div>
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={onToggleAgent}
          title="研究助手"
        >
          {agentOpen
            ? <PanelRightClose className="h-[15px] w-[15px]" />
            : <PanelRightOpen className="h-[15px] w-[15px]" />}
        </Button>
      </div>
    </div>
  );
}
