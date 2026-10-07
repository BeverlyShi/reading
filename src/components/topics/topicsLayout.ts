/**
 * topicsLayout — 主题首页各布局（文件夹 / 列表）共用的入参形状。
 */
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';

export interface TopicEntry {
  page: WikiPage;
  materials: Book[];
}

/** 单个主题上的操作，文件夹卡与列表行接的是同一组页面回调 */
export interface TopicItemHandlers {
  onOpen: (page: WikiPage) => void;
  onTogglePin: (page: WikiPage) => void;
  onSetStatus: (page: WikiPage, status: QuestionStatus) => void;
  onRename: (page: WikiPage) => void;
  onDelete: (page: WikiPage) => void;
}

/** 各布局共用的分组状态：收起记录 + 切换 + 组内新建 */
export interface TopicGroupControls {
  collapsed: Partial<Record<QuestionStatus, boolean>>;
  onToggleGroup: (status: QuestionStatus) => void;
  onCreate: (status: QuestionStatus) => void;
}

/** 组是否收起：搜索时一律展开（有命中就得看得见） */
export function isGroupFolded(collapsed: TopicGroupControls['collapsed'], status: QuestionStatus, searching: boolean): boolean {
  return !searching && !!collapsed[status];
}
