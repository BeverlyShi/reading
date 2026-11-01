import { APP_CATALOG } from '@reading/core/apps/catalog';
import { useAppDockStore } from '@/stores/appDockStore';

/**
 * 应用「在场」：当前页面里放着它的查看窗口，或右侧面板开着它（不论是不是当前标签）。
 * 助手只能用在场应用的工具（见 packages/agent/src/extensions/apps.ts），每次调用前现取一次。
 *
 * 页面里的查看窗口挂载时登记、卸载时注销（AppModuleView）；按右侧面板记的当前页面筛出「本页」的那些。
 */
export interface AppScene {
  /** 正在看的 wiki 页面；不在页面里时为 null */
  currentPage: string | null;
  /** 当前页面里放着的应用 id */
  page: string[];
  /** 右侧面板开着的应用 id */
  dock: string[];
}

const mounted = new Map<object, { app: string; page: string }>();

/** 登记一个页面里的查看窗口，返回注销 */
export function registerPageApp(app: string, page: string): () => void {
  const key = {};
  mounted.set(key, { app, page });
  return () => { mounted.delete(key); };
}

export function currentAppScene(): AppScene {
  const { currentPage, tabs } = useAppDockStore.getState();
  const known = new Set(APP_CATALOG.map(app => app.id));
  const page = currentPage
    ? [...mounted.values()].filter(entry => entry.page === currentPage && known.has(entry.app)).map(entry => entry.app)
    : [];
  return { currentPage, page: [...new Set(page)], dock: [...new Set(tabs.filter(id => known.has(id)))] };
}
