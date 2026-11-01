import type { ComponentType } from 'react';
import type { LucideIcon } from 'lucide-react';

/**
 * 应用说明书：app 和助手都靠它认识一个应用。
 *
 * 应用的数据归应用自己存（app_records / app_projects 表），页面里只放一个 reading-app 查看窗口，
 * 记「哪个应用、看哪个项目」。所以同一个应用放在页面里、开在右侧，看到的是同一份数据；
 * 从页面删掉查看窗口，数据还在。
 */
export interface AppManifest {
  /** 与 reading-app 围栏里的 app 一致：[a-z0-9-] */
  id: string;
  name: { zh: string; en: string };
  /** 一句「什么时候该用我」：助手靠它找应用，写准 */
  description: { zh: string; en: string };
  /** 搜索别名（中英文、拼音首字母） */
  keywords: string[];
  icon: LucideIcon;
  /** 一页最多放几个；null 不限。到上限再插入时跳到页面里已有的那个 */
  perPage: number | null;
  /** 插入页面时自动新建一个项目（名字用页面名），查看窗口指向它 */
  createsProject: boolean;
  /** 页面里的查看窗口 */
  Embed: ComponentType<AppEmbedProps>;
  /** 右侧面板 */
  Panel: ComponentType<AppPanelProps>;
  /** 模块库卡片的缩略图（静态示意，不跑应用） */
  Thumb: ComponentType;
}

export interface AppEmbedProps {
  /** 所在页面的 wiki rel */
  page: string;
  /** createsProject 的应用：查看窗口指向的项目 */
  project: string | null;
  editable: boolean;
}

export interface AppPanelProps {
  /** 当前正在看的 wiki 页面；不在页面里时为 null。面板内容跟着它换 */
  currentPage: string | null;
}
