/**
 * 是否跑在桌面壳（Electron）里：预加载脚本在 window 上挂 wenji 桥。浏览器预览和测试环境返回 false。
 */
export const isDesktop = (): boolean => 'wenji' in window;

/**
 * @deprecated 换壳前（Tauri）的旧名，等同 isDesktop。只剩订阅（任务 B2 要整体搬进服务）和
 * 助手工具（PR 814 在改）几个文件还在用，它们合入后删掉。新代码用 isDesktop。
 */
export const isTauri = isDesktop;
