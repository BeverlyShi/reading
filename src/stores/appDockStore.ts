import { create } from 'zustand';

/**
 * 右侧应用面板：开着哪些应用（一个应用一个标签页）、当前是哪个。
 * 存本机，下次打开 app 回到上次的样子；只记界面状态，应用的数据在数据库里。
 */
const STORAGE_KEY = 'reading.appDock';

interface DockSnapshot {
  tabs: string[];
  active: string | null;
}

function load(): DockSnapshot {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) as Partial<DockSnapshot> : null;
    const tabs = Array.isArray(parsed?.tabs) ? parsed.tabs.filter((tab): tab is string => typeof tab === 'string') : [];
    const active = typeof parsed?.active === 'string' && tabs.includes(parsed.active) ? parsed.active : tabs[0] ?? null;
    return { tabs, active };
  } catch {
    return { tabs: [], active: null };
  }
}

function save(snapshot: DockSnapshot) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot)); } catch { /* 存不了就只在这次打开里有效 */ }
}

interface AppDockState extends DockSnapshot {
  /** 正在看的 wiki 页面（App 按导航同步）：面板内容、插入应用建项目都按它 */
  currentPage: string | null;
  setCurrentPage: (rel: string | null) => void;
  open: (appId: string) => void;
  activate: (appId: string) => void;
  close: (appId: string) => void;
}

export const useAppDockStore = create<AppDockState>((set, get) => {
  const commit = (next: DockSnapshot) => { set(next); save(next); };
  return {
    ...load(),
    currentPage: null,
    setCurrentPage: rel => { if (get().currentPage !== rel) set({ currentPage: rel }); },
    open: appId => {
      const { tabs } = get();
      commit({ tabs: tabs.includes(appId) ? tabs : [...tabs, appId], active: appId });
    },
    activate: appId => commit({ tabs: get().tabs, active: appId }),
    close: appId => {
      const { tabs, active } = get();
      const rest = tabs.filter(tab => tab !== appId);
      commit({ tabs: rest, active: active === appId ? rest[rest.length - 1] ?? null : active });
    },
  };
});
