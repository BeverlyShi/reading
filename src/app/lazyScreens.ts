import { lazy } from 'react';

// 首屏（概览）之外的整屏与弹窗都按需加载：首包只带启动要用的代码。
// 每个 loader 单独留着，空闲时 preloadScreens() 逐个预取——第一次进那一屏不用等下载解析。
const loaders = {
  WikiPage: () => import('@/pages/WikiPage'),
  ReaderFocusPage: () => import('@/pages/ReaderFocusPage'),
  QuestionsPage: () => import('@/pages/QuestionsPage'),
  TriagePage: () => import('@/pages/TriagePage'),
  InboxPage: () => import('@/pages/InboxPage'),
  OutputDocPage: () => import('@/pages/OutputDocPage'),
  ImportModal: () => import('@/components/ImportModal'),
  ApiKeySettingsDialog: () => import('@/components/ApiKeySettingsDialog'),
  UpdateDialog: () => import('@/components/UpdateDialog'),
  ModuleLibraryDialog: () => import('@/components/wiki/ModuleLibraryDialog'),
  AgentWidget: () => import('@/components/agent/AgentWidget'),
};

export const WikiPage = lazy(() => loaders.WikiPage().then(m => ({ default: m.WikiPage })));
export const ReaderFocusPage = lazy(() => loaders.ReaderFocusPage().then(m => ({ default: m.ReaderFocusPage })));
export const QuestionsPage = lazy(() => loaders.QuestionsPage().then(m => ({ default: m.QuestionsPage })));
export const TriagePage = lazy(() => loaders.TriagePage().then(m => ({ default: m.TriagePage })));
export const InboxPage = lazy(() => loaders.InboxPage().then(m => ({ default: m.InboxPage })));
export const OutputDocPage = lazy(() => loaders.OutputDocPage().then(m => ({ default: m.OutputDocPage })));
export const ImportModal = lazy(() => loaders.ImportModal().then(m => ({ default: m.ImportModal })));
export const ApiKeySettingsDialog = lazy(() => loaders.ApiKeySettingsDialog().then(m => ({ default: m.ApiKeySettingsDialog })));
export const UpdateDialog = lazy(() => loaders.UpdateDialog().then(m => ({ default: m.UpdateDialog })));
export const ModuleLibraryDialog = lazy(() => loaders.ModuleLibraryDialog().then(m => ({ default: m.ModuleLibraryDialog })));
export const AgentWidget = lazy(() => loaders.AgentWidget().then(m => ({ default: m.AgentWidget })));

// 主题页最常去，排最前；其余按用到的可能性排
const PRELOAD_ORDER: (keyof typeof loaders)[] = [
  'WikiPage', 'QuestionsPage', 'ReaderFocusPage', 'InboxPage', 'TriagePage',
  'ImportModal', 'ApiKeySettingsDialog', 'ModuleLibraryDialog', 'UpdateDialog', 'OutputDocPage',
];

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
    const key = queue.shift();
    if (!key) return;
    void loaders[key]().catch(() => {}).finally(() => idle(next));
  };
  idle(next);
}
