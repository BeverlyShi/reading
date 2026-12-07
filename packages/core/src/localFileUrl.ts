/**
 * 本地文件在界面里的地址口径：`asset://localhost/<encodeURIComponent(绝对路径)>`。
 *
 * 界面要显示本地图片、音视频、字体时都用这个地址，由桌面壳（packages/desktop/src/protocol.ts）的
 * asset 协议按白名单读文件。这个格式**不能改**：文章正文（contents.raw_text）里存着下载到本地的
 * 图片地址，用的就是它（格式沿用换壳前 Tauri 在 mac 上的 convertFileSrc，老数据因此不用改写）。
 *
 * 换壳前 Tauri 的 Windows 版产出过 `http://asset.localhost/...`，消毒白名单（htmlSanitize）
 * 仍然放行它以免老正文被消成空图，但这里不再产出。
 */

export const LOCAL_FILE_URL_PREFIX = 'asset://localhost/';

/** 绝对路径 → 界面可用的本地文件地址 */
export function localFileUrl(path: string): string {
  return `${LOCAL_FILE_URL_PREFIX}${encodeURIComponent(path)}`;
}

/** 本地文件地址 → 绝对路径（localFileUrl 的逆） */
export function localFileUrlToPath(url: string): string {
  const u = new URL(url);
  return decodeURIComponent(u.pathname.replace(/^\//, ''));
}
