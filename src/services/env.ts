/**
 * 是否跑在桌面壳（Electron）里：预加载脚本在 window 上挂 wenji 桥。浏览器预览和测试环境返回 false。
 */
export const isDesktop = (): boolean => 'wenji' in window;
