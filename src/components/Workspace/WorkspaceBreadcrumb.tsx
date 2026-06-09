/**
 * WorkspaceBreadcrumb — 顶栏面包屑三态（B-1）
 *   主题 · 《书》            （独立书）
 *   项目名 › 《书》▾          （项目·读书页）
 *   项目名                   （项目·看全景 / 空项目）
 * 顶栏不挂范围徽标（X4）。
 */

import { ChevronRight } from 'lucide-react';
import { useWorkspaceBreadcrumb } from '@/stores/workspaceMockStore';
import { BookSwitcher } from './BookSwitcher';

export function WorkspaceBreadcrumb() {
  const bc = useWorkspaceBreadcrumb();

  if (bc.kind === 'topic-book') {
    return (
      <div className="flex items-center gap-1.5 text-[13px] min-w-0">
        <span className="font-semibold text-violet-600 shrink-0">主题 · {bc.topicName}</span>
        <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        <BookSwitcher title={bc.bookTitle} canSwitch={bc.canSwitch} />
      </div>
    );
  }

  if (bc.kind === 'project-book') {
    return (
      <div className="flex items-center gap-1.5 text-[13px] min-w-0">
        <span className="font-semibold text-foreground/70 shrink-0">{bc.projectName}</span>
        <ChevronRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        <BookSwitcher title={bc.bookTitle} canSwitch={bc.canSwitch} />
      </div>
    );
  }

  // project（看全景 / 空项目）
  return (
    <div className="flex items-center text-[13px] min-w-0">
      <span className="font-bold text-foreground truncate">{bc.projectName}</span>
    </div>
  );
}
