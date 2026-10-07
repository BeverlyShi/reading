/**
 * topicsLayout — 主题首页各布局（文件夹 / 列表 / 看板）共用的入参形状。
 */
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';

export interface TopicEntry {
  page: WikiPage;
  materials: Book[];
}

/** 单个主题上的操作，文件夹卡、列表行、看板卡接的是同一组页面回调 */
export interface TopicItemHandlers {
  onOpen: (page: WikiPage) => void;
  onTogglePin: (page: WikiPage) => void;
  onSetStatus: (page: WikiPage, status: QuestionStatus) => void;
  onDelete: (page: WikiPage) => void;
  /** 正在原地改名的主题（同时只编辑一个）；null = 没有 */
  editingRel: string | null;
  /** 进入原地改名：点标题文字，或「⋯」菜单里的「重命名」 */
  onStartRename: (page: WikiPage) => void;
  /** 同步校验新标题：返回错误文案，合法返回 null */
  validateRename: (page: WikiPage, title: string) => string | null;
  /** 真正改名：返回错误文案，成功返回 null（成功后页面自己退出编辑） */
  onCommitRename: (page: WikiPage, title: string) => Promise<string | null>;
  onCancelRename: () => void;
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
