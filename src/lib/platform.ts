/**
 * 运行平台判定：只用来决定「要不要给 macOS 的覆盖式标题栏让位」。
 *
 * macOS 上窗口是 Overlay 标题栏（见 tauri.conf.json），红绿灯浮在网页内容之上，顶部得空出
 * 一条给它；Windows 有原生标题栏，同一条留白就成了白白多出来的空当。
 * jsdom（测试）与浏览器预览下都判为非 mac。
 */
export const isMac: boolean =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
