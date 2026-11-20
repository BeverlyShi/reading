/**
 * youtubeSignIn.ts — 在 app 里登录一次 YouTube，让内嵌播放器不再被「确认你不是机器人」拦下。
 *
 * YouTube 对走代理等「可疑」网络出口、又没登录的嵌入播放会要求先登录。app 里的播放器用的是主窗口的
 * 默认会话（session.defaultSession），和用户平时的浏览器不共用登录状态，所以这里开一个同会话的小窗口
 * 走谷歌登录页，登录成功后 youtube.com 的登录 Cookie 就落在这个会话里，播放器刷新即可带上。
 *
 * 谷歌会拒绝 UA 里带 Electron 的「内嵌浏览器」登录，这个窗口换成同版本的普通 Chrome UA。
 * 登录完成的判据：回到 youtube.com 且会话里有 youtube.com 的登录 Cookie。用户关掉窗口也照样核对一次。
 * 结果以 youtube-signed-in 事件发给界面（播放器据此重新加载）。
 */

import { BrowserWindow, session } from 'electron';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from './commands';
import { emit } from './ipc';

const SIGN_IN_URL = 'https://accounts.google.com/ServiceLogin?service=youtube&passive=true&continue='
  + encodeURIComponent('https://www.youtube.com/signin?action_handle_signin=true&app=desktop&next=%2F');

/** youtube.com 上表示「已登录」的 Cookie（有任意一个就算） */
const LOGIN_COOKIES = new Set(['LOGIN_INFO', 'SAPISID', '__Secure-3PSID', 'SID']);

/** 同版本的普通 Chrome UA（去掉 Electron 与 app 名） */
export function chromeUserAgent(): string {
  const chrome = process.versions.chrome;
  const os = process.platform === 'darwin'
    ? 'Macintosh; Intel Mac OS X 10_15_7'
    : process.platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64';
  return `Mozilla/5.0 (${os}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

/** 是不是谷歌 / YouTube 的登录地址（播放器里点「Sign in」弹出来的就是它） */
export function isGoogleSignInUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    const host = u.hostname.toLowerCase();
    if (host === 'accounts.google.com') return true;
    return (host === 'youtube.com' || host.endsWith('.youtube.com')) && u.pathname.startsWith('/signin');
  } catch {
    return false;
  }
}

export async function isYouTubeSignedIn(): Promise<boolean> {
  const cookies = await session.defaultSession.cookies.get({ domain: 'youtube.com' });
  return cookies.some(c => LOGIN_COOKIES.has(c.name));
}

function onYouTube(raw: string): boolean {
  try {
    const host = new URL(raw).hostname.toLowerCase();
    return host === 'youtube.com' || host.endsWith('.youtube.com');
  } catch {
    return false;
  }
}

let pending: { win: BrowserWindow; result: Promise<boolean> } | null = null;

/** 打开登录窗口；已经开着就把它提到前面。返回最终是否登录成功。 */
export function openYouTubeSignIn(startUrl: string = SIGN_IN_URL): Promise<boolean> {
  if (pending && !pending.win.isDestroyed()) {
    pending.win.show();
    pending.win.focus();
    return pending.result;
  }

  const win = new BrowserWindow({
    width: 480,
    height: 720,
    title: tr('登录 YouTube', 'Sign in to YouTube'),
    autoHideMenuBar: true,
    // 不给 partition：和主窗口同一个默认会话，登录 Cookie 播放器才用得上
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setUserAgent(chromeUserAgent());
  // 登录流程里的弹窗（选账号、二次验证）留在这个窗口里走
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:/.test(url)) void win.loadURL(url);
    return { action: 'deny' };
  });

  const result = new Promise<boolean>(resolve => {
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      pending = null;
      emit('youtube-signed-in', { ok });
      if (!win.isDestroyed()) win.close();
      resolve(ok);
    };
    const check = async (url: string) => {
      if (onYouTube(url) && !new URL(url).pathname.startsWith('/signin') && await isYouTubeSignedIn()) finish(true);
    };
    win.webContents.on('did-navigate', (_e, url) => { void check(url); });
    win.webContents.on('did-redirect-navigation', (_e, url) => { void check(url); });
    win.on('closed', () => {
      if (settled) return;
      void isYouTubeSignedIn().then(finish, () => finish(false));
    });
  });

  pending = { win, result };
  void win.loadURL(isGoogleSignInUrl(startUrl) ? startUrl : SIGN_IN_URL);
  return result;
}

registerCommand('youtube_sign_in', () => openYouTubeSignIn());
registerCommand('youtube_signed_in', () => isYouTubeSignedIn());
