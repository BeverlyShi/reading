/**
 * topicsLayout — 主题首页各布局（文件夹 / 列表 / 看板）共用的入参形状，以及多选的点击拦截。
 *
 * 多选规则三种布局一致：勾选框点击切换、Shift 点区间；行 / 卡片 / 标题（列表还有状态格）上
 * Cmd/Ctrl+点击切换、Shift+点击区间，页面已有选中时普通点击也是切换（不打开、不改名、不弹状态下拉）。
 * 区间按各布局实际渲染顺序算（不含收起的组 / 列、列表筛选掉的行），由布局把顺序 rel 数组传上来。
 */
import type { MouseEvent as ReactMouseEvent } from 'react';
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
  /** 批量改状态（看板拖动已选中的卡片用，放下后页面清空选择），已是该状态的会跳过 */
  onSetStatusMany: (pages: WikiPage[], status: QuestionStatus) => void;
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
  /** 已选中的主题 rel */
  selected: Set<string>;
  /** 页面上有任何选中：勾选框常驻，普通点击变成切换 */
  selecting: boolean;
  /** 切换一项；range = Shift 区间（从上次点的那项到这项），order 是当前布局的渲染顺序 */
  onSelect: (page: WikiPage, opts: { range: boolean }, order: string[]) => void;
  /** 整组选上 / 取消（组勾选框、表头全选） */
  onSelectMany: (rels: string[], on: boolean) => void;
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

/** 一组 rel 的勾选态：全选 / 部分 / 没有 */
export function groupCheckState(rels: string[], selected: Set<string>): boolean | 'mixed' {
  const count = rels.filter(rel => selected.has(rel)).length;
  if (count === 0) return false;
  return count === rels.length ? true : 'mixed';
}

/** 不参与选择拦截的元素（勾选框自己、「⋯」、「打开 ↗」）挂这个属性 */
export const SELECT_IGNORE = 'data-select-ignore';

const hasModifier = (event: ReactMouseEvent) => event.shiftKey || event.metaKey || event.ctrlKey;

/**
 * 挂在行 / 卡片根元素上的捕获阶段拦截：修饰键点击、或选择模式下的普通点击，在到达标题、状态下拉、
 * 打开逻辑之前就转成选择。修饰键按下时顺手 preventDefault，免得 Shift 点击拖出一片文字选区。
 * 改名中的那一项不拦（输入框要正常点）；传送门渲染的菜单也不拦（只认根元素内 DOM）。
 */
export function selectionCapture({ selecting, editing, onSelect }: {
  selecting: boolean;
  editing: boolean;
  onSelect: (range: boolean) => void;
}) {
  const skip = (event: ReactMouseEvent<HTMLElement>) => {
    if (editing) return true;
    const target = event.target;
    if (!(target instanceof Element) || !event.currentTarget.contains(target)) return true;
    return !!target.closest(`[${SELECT_IGNORE}]`);
  };
  return {
    onMouseDownCapture: (event: ReactMouseEvent<HTMLElement>) => {
      if (skip(event) || !hasModifier(event)) return;
      event.preventDefault();
      event.stopPropagation();
    },
    onClickCapture: (event: ReactMouseEvent<HTMLElement>) => {
      if (skip(event)) return;
      if (!selecting && !hasModifier(event)) return;
      event.preventDefault();
      event.stopPropagation();
      onSelect(event.shiftKey);
    },
  };
}
