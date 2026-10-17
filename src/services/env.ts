/**
 * 是否跑在桌面壳里（Tauri 或 Electron）。名字是历史沿用：换 Electron 期间两个壳都算，
 * 浏览器预览和测试环境返回 false。Electron 的预加载脚本在 window 上挂 wenji 桥。
 */
export const isTauri = (): boolean => '__TAURI_INTERNALS__' in window || 'wenji' in window;
