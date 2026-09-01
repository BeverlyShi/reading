/**
 * appTopBarStore — App 级统一顶栏（AppTopBar）与页面之间的那条细通道
 *
 * 书库根 / 主题页 / 阅读页共用 App 顶部同一条常驻顶栏：面包屑由导航状态算（顶栏自己的事），
 * 右侧动作区归各页——顶栏把动作区那个空 div 挂进 actionsSlot，页面 createPortal 把自己的
 * 按钮投进去。用 portal 而不是往 store 里塞 ReactNode：阅读器的 vm 每渲染换一个新对象，
 * 塞节点就得每渲染重发一次，来回把 App 拽着重渲染；portal 的所有权仍在页面自己手里。
 *
 * immersive 是 EPUB 沉浸阅读：顶栏整条收起，只有阅读页会写。
 */
import { create } from 'zustand';

interface AppTopBarStore {
  /** 顶栏右侧动作区的挂载点，null = 顶栏没渲染（书库/阅读之外的屏） */
  actionsSlot: HTMLElement | null;
  /** 沉浸阅读：顶栏收起 */
  immersive: boolean;
  setActionsSlot: (el: HTMLElement | null) => void;
  setImmersive: (immersive: boolean) => void;
}

export const useAppTopBarStore = create<AppTopBarStore>((set) => ({
  actionsSlot: null,
  immersive: false,
  setActionsSlot: (el) => set({ actionsSlot: el }),
  setImmersive: (immersive) => set({ immersive }),
}));
