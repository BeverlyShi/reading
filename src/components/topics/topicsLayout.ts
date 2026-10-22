/**
 * topicsLayout — 主题首页文件夹栅格的入参形状，以及多选的点击拦截。
 *
 * 多选规则：勾选框点击切换、Shift 点区间；卡片 / 标题上 Cmd/Ctrl+点击切换、Shift+点击区间，
 * 页面已有选中时普通点击也是切换（不打开、不改名）。区间按栅格实际渲染顺序算（筛选掉的不算），由栅格把顺序 rel 数组传上来。
 */
import type { MouseEvent as ReactMouseEvent } from 'react';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';

export interface TopicEntry {
  page: WikiPage;
  materials: Book[];
}

/** 单个主题上的操作（文件夹卡接的页面回调） */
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
  /** 已选中的主题 rel */
  selected: Set<string>;
  /** 页面上有任何选中：勾选框常驻，普通点击变成切换 */
  selecting: boolean;
  /** 切换一项；range = Shift 区间（从上次点的那项到这项），order 是栅格的渲染顺序 */
  onSelect: (page: WikiPage, opts: { range: boolean }, order: string[]) => void;
}

/** 不参与选择拦截的元素（勾选框自己、「⋯」）挂这个属性 */
export const SELECT_IGNORE = 'data-select-ignore';

const hasModifier = (event: ReactMouseEvent) => event.shiftKey || event.metaKey || event.ctrlKey;

/**
 * 挂在卡片根元素上的捕获阶段拦截：修饰键点击、或选择模式下的普通点击，在到达标题、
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
