/**
 * 是否跑在桌面壳（Electron）里。名字是 Tauri 时代的历史沿用；Electron 的预加载脚本在 window 上
 * 挂 wenji 桥。浏览器预览和测试环境返回 false。
 */
export const isTauri = (): boolean => 'wenji' in window;
