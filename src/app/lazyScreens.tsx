import { lazy, useState, type ComponentType } from 'react';

// 首屏（概览）之外的整屏与弹窗都按需加载：首包只带启动要用的代码。
// 空闲时 preloadScreens() 逐个预取；预取过的屏第一次挂上就是同步的（不走 Suspense），
// 否则 React 会先提交一次空白再显示，而且 Suspense 揭示有约 300ms 的节流，打开主题实测慢 250ms。

type Loadable<P> = ComponentType<P> & { preload: () => Promise<unknown> };

function lazyScreen<M, P extends object>(load: () => Promise<M>, pick: (m: M) => ComponentType<P>): Loadable<P> {
  let loaded: ComponentType<P> | null = null;
  const preload = () => load().then(m => { loaded = pick(m); return m; });
  const Lazy = lazy(() => preload().then(() => ({ default: loaded! })));
  function Screen(props: P) {
    // 每个实例定一次用哪个：已加载就直接用真组件；中途换类型会让整棵子树重挂
    const [Component] = useState<ComponentType<P>>(() => loaded ?? Lazy);
    return <Component {...props} />;
  }
  return Object.assign(Screen, { preload });
}

export const WikiPage = lazyScreen(() => import('@/pages/WikiPage'), m => m.WikiPage);
export const ReaderFocusPage = lazyScreen(() => import('@/pages/ReaderFocusPage'), m => m.ReaderFocusPage);
export const QuestionsPage = lazyScreen(() => import('@/pages/QuestionsPage'), m => m.QuestionsPage);
export const TriagePage = lazyScreen(() => import('@/pages/TriagePage'), m => m.TriagePage);
export const InboxPage = lazyScreen(() => import('@/pages/InboxPage'), m => m.InboxPage);
export const OutputDocPage = lazyScreen(() => import('@/pages/OutputDocPage'), m => m.OutputDocPage);
export const ImportModal = lazyScreen(() => import('@/components/ImportModal'), m => m.ImportModal);
export const ApiKeySettingsDialog = lazyScreen(() => import('@/components/ApiKeySettingsDialog'), m => m.ApiKeySettingsDialog);
export const UpdateDialog = lazyScreen(() => import('@/components/UpdateDialog'), m => m.UpdateDialog);
export const ModuleLibraryDialog = lazyScreen(() => import('@/components/wiki/ModuleLibraryDialog'), m => m.ModuleLibraryDialog);
export const AgentWidget = lazyScreen(() => import('@/components/agent/AgentWidget'), m => m.AgentWidget);

// 主题页最常去，排最前；其余按用到的可能性排（助手悬浮球启动就挂，不用预取）
const PRELOAD_ORDER: Loadable<never>[] = [
  WikiPage, QuestionsPage, ReaderFocusPage, InboxPage, TriagePage,
  ImportModal, ApiKeySettingsDialog, ModuleLibraryDialog, UpdateDialog, OutputDocPage,
] as Loadable<never>[];

let preloadStarted = false;

/** 首屏画完后趁空闲把其余屏预取进来：一次取一个，每个之间再让出主线程，不和用户操作抢 */
export function preloadScreens(): void {
  if (preloadStarted) return;
  preloadStarted = true;
  const idle = (cb: () => void) => {
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(cb, { timeout: 2000 });
    else setTimeout(cb, 200);
  };
  const queue = [...PRELOAD_ORDER];
  const next = () => {
    const screen = queue.shift();
    if (!screen) return;
    void screen.preload().catch(() => {}).finally(() => idle(next));
  };
  idle(next);
}
