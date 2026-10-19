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

/**
 * 窗口没有系统标题栏、要靠界面顶栏拖窗：macOS，以及 Electron 壳的 Windows（标题栏藏起来，只留系统画的
 * 窗口按钮，见 packages/desktop/src/main.ts）。Tauri 的 Windows 有原生标题栏，不用。
 * 右上角给 Windows 窗口按钮让位在 App.css 的 .shell-win。
 */
export const needsDragRegion: boolean =
  isMac || (typeof window !== 'undefined' && window.wenji?.platform === 'win32');
