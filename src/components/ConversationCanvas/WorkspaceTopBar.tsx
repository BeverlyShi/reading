/**
 * WorkspaceTopBar — 画布工作台顶栏（画布导航改版·步骤 5 / 合并改版）
 *
 * 布局（左到右）：
 * - 返回 + 展开按钮
 * - 中间（绝对居中）：TopicNavigator = 主题标题 + 合并下拉（本主题的书 + 切换其他主题）+ 聚焦药丸
 * - 右侧：Agent 开关
 *
 * 单书镜头：书名纯文本、无下拉。
 */

import {
  ChevronLeft, PanelLeftOpen, PanelRightClose, PanelRightOpen,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { TopicNavigator, type NavBook, type OtherTheme } from './TopicNavigator';

interface WorkspaceTopBarProps {
  /** 返回「来时那一屏」 */
  onBack: () => void;
  /** 中间标题：主题镜头=主题名；单书镜头=书名 */
  title: string;
  /** true=主题镜头；false=单书镜头 */
  isTopicLens: boolean;
  /** 当前主题成员书数 */
  bookCount: number;
  /** 其他研究主题（已排除当前） */
  otherThemes: OtherTheme[];
  /** 横跳到其他主题的画布 */
  onSwitchTheme: (projectId: string) => void;
  /** 书聚焦相关（仅主题镜头） */
  memberBooks?: NavBook[];
  focusBookId?: string | null;
  onOpenReader?: (id: string) => void;
  onToggleFocus?: (id: string) => void;
  onClearFocus?: () => void;
  /** 侧边栏是否已收起 */
  sidebarCollapsed?: boolean;
  /** 展开侧边栏 */
  onExpandSidebar?: () => void;
}

export function WorkspaceTopBar({
  onBack, title, isTopicLens, bookCount, otherThemes, onSwitchTheme,
  memberBooks = [],
  focusBookId = null,
  onOpenReader,
  onToggleFocus,
  onClearFocus,
  sidebarCollapsed, onExpandSidebar,
}: WorkspaceTopBarProps) {
  // 助手已升级为全局浮层：顶栏入口保留，开合直接读写 agentShellStore
  const agentOpen = useAgentShellStore(s => s.open);
  const toggleAgent = useAgentShellStore(s => s.togglePanel);

  return (
    <div
      data-tauri-drag-region
      className="relative z-50 flex h-11 shrink-0 select-none items-center gap-2 border-b border-border/50 px-3"
    >
      {/* 左：返回 + 展开 */}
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

      {/* 中间：TopicNavigator（主题标题 + 合并下拉 + 聚焦药丸，绝对居中） */}
      <div className="pointer-events-none absolute left-1/2 flex -translate-x-1/2 items-center">
        <div className="pointer-events-auto">
          {isTopicLens ? (
            <TopicNavigator
              topicName={title}
              bookCount={bookCount}
              memberBooks={memberBooks}
              focusBookId={focusBookId}
              otherThemes={otherThemes}
              onSwitchTheme={onSwitchTheme}
              onOpenReader={onOpenReader ?? (() => {})}
              onToggleFocus={onToggleFocus ?? (() => {})}
              onClearFocus={onClearFocus ?? (() => {})}
            />
          ) : (
            <span className="max-w-[46vw] truncate text-[13px] font-semibold text-foreground">{title}</span>
          )}
        </div>
      </div>

      {/* 右：Agent 开关 */}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7"
          onClick={toggleAgent}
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
