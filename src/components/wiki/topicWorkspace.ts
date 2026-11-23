/**
 * topicWorkspace — 主题工作区外壳（WikiPageShell）交给头部与左栏的能力。
 *
 * 标签状态、地图抽屉开合、目录开关都归外壳管；新建总结、添加资料、移出资料这些动作在 WikiPage 里
 * （要碰打开中的文档），做完需要回头开标签、关标签——就走这一份。
 */

import type { RelationMap } from '@/services/wiki/relationMapTypes';
import type { OpenPeek } from './peekContext';
import type { TopicMaterialCategory } from './topicMaterials';

export interface TopicWorkspace {
  /** 开在另一栏（单栏就在右边分一栏），当前页面不动；窗口太窄放不下两栏就开新标签 */
  openBeside: (rel: string) => void;
  /** 开标签并切过去（窄屏退回整页跳转） */
  openPeek: OpenPeek;
  /** 切回研究笔记（主标签） */
  openNote: () => void;
  /** 关掉 rel 命中的全部标签（主标签除外） */
  closeTabs: (match: (rel: string) => boolean) => void;
  /** 页面已删：关掉所有栏里当前页是它的标签（窄屏没有标签，什么都不做） */
  closeRel: (rel: string) => void;
  /** 页面已改名：标签的当前页与历史里的旧 rel 换成新 rel（窄屏没有标签，什么都不做） */
  renameRel: (from: string, to: string) => void;
  /** 聚焦栏当前那一页；正停在研究笔记时为 null */
  activeRel: string | null;
  /** 主栏正停在主题首页（主标签）：首页不占标签，文件树顶上的主题名就是它的入口，这时高亮 */
  homeActive: boolean;
  /** 地图抽屉开着 */
  mapOpen: boolean;
  toggleMap: () => void;
  /** 主题首页（没开标签时）正铺着地图与列表：抽屉不出，页头「地图」按钮藏起来 */
  mapInline: boolean;
  /** 总结与研究笔记右边的目录展开着（收起是一列小横线）；全工作区共用、记在本机 */
  outlineOpen: boolean;
  toggleOutline: () => void;
  /** 左边的主题文件树展开着（主题即文件夹才有树）；全 app 共用、记在本机 */
  treeOpen: boolean;
  toggleTree: () => void;
  /** 地图抽屉画的那张全库关系图；抽屉下方的列表拿它算，与地图同源同步 */
  mapGraph: RelationMap;
  /** 专注态（整屏阅读）：头部面包屑接「/ 书名 ⤢ Esc 退出」；不在专注态为 null */
  focus: { title: string; onExit: () => void } | null;
  /** 在主题里开「资料」标签并筛到这一类（'all' = 不筛） */
  openMaterials?: (category: TopicMaterialCategory | 'all') => void;
}
