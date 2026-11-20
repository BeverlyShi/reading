// @vitest-environment node
/**
 * 「在 app 里播放」YouTube 的主进程纯函数（packages/desktop/src/youtube/）：
 * 借 Chrome 登录时解 cookie、写 cookies.txt；yt-dlp 的发布资产、校验和、输出与报错解析。
 */
import { createCipheriv, createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  chromeCookieKey,
  chromeTimeToUnix,
  cookieDbPath,
  decryptChromeCookie,
  hasLoginCookie,
  netscapeCookieFile,
  profileOrder,
} from '../packages/desktop/src/youtube/chromeLogin';
import {
  classifyYtDlpError,
  isVideoId,
  parseYtDlpJson,
  sha256For,
  streamExpiresAt,
  ytDlpArchive,
  ytDlpErrorReason,
} from '../packages/desktop/src/youtube/streamUtils';

function encryptLikeChrome(value: string, password: string, hostKey: string, withDomainHash: boolean): Buffer {
  const key = chromeCookieKey(password);
  const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '));
  const plain = withDomainHash
    ? Buffer.concat([createHash('sha256').update(hostKey).digest(), Buffer.from(value)])
    : Buffer.from(value);
  return Buffer.concat([Buffer.from('v10'), cipher.update(plain), cipher.final()]);
}

describe('借 Chrome 登录：解 cookie', () => {
  it('v10 加密值能解开；新版库去掉开头 32 字节的域名哈希', () => {
    const key = chromeCookieKey('secret');
    expect(decryptChromeCookie(encryptLikeChrome('abc123', 'secret', '.youtube.com', true), key, '.youtube.com', 24)).toBe('abc123');
    expect(decryptChromeCookie(encryptLikeChrome('abc123', 'secret', '.youtube.com', false), key, '.youtube.com', 23)).toBe('abc123');
  });

  it('密钥不对、不是 v10 一律解不开', () => {
    const enc = encryptLikeChrome('abc123', 'secret', '.youtube.com', true);
    expect(decryptChromeCookie(enc, chromeCookieKey('wrong'), '.youtube.com', 24)).not.toBe('abc123');
    expect(decryptChromeCookie(Buffer.from('v11xxxxxxxxxxxxxxxxx'), chromeCookieKey('secret'), '.youtube.com', 24)).toBeNull();
  });

  it('最近用过的 Chrome 账号先试；Local State 读不出来只试 Default', () => {
    const state = JSON.stringify({ profile: { last_used: 'Profile 4', info_cache: { Default: {}, 'Profile 4': {}, 'Profile 11': {} } } });
    expect(profileOrder(state)).toEqual(['Profile 4', 'Default', 'Profile 11']);
    expect(profileOrder('not json')).toEqual(['Default']);
    expect(profileOrder(null)).toEqual(['Default']);
  });

  it('找不到 Cookies 库时返回 null', () => {
    expect(cookieDbPath('/nonexistent-chrome-dir', 'Default')).toBeNull();
  });

  it('有 SID / LOGIN_INFO 之一才算登录了 YouTube', () => {
    expect(hasLoginCookie([{ name: 'PREF' }, { name: 'VISITOR_INFO1_LIVE' }])).toBe(false);
    expect(hasLoginCookie([{ name: 'PREF' }, { name: 'LOGIN_INFO' }])).toBe(true);
  });

  it('过期时间从 1601 年起的秒数换成 Unix 秒；0 是会话 cookie', () => {
    expect(chromeTimeToUnix(0)).toBe(0);
    expect(chromeTimeToUnix(11_644_473_600 + 1_800_000_000)).toBe(1_800_000_000);
  });

  it('写成 Netscape cookies.txt：域名开头是点才带子域；值里有换行的丢掉', () => {
    const text = netscapeCookieFile([
      { domain: '.youtube.com', name: 'SID', value: 'abc', path: '/', secure: true, expires: 1800000000 },
      { domain: 'www.youtube.com', name: 'PREF', value: 'f1=1', path: '/', secure: false, expires: 0 },
      { domain: '.youtube.com', name: 'BAD', value: 'x\ny', path: '/', secure: true, expires: 0 },
    ]);
    expect(text.split('\n')).toEqual([
      '# Netscape HTTP Cookie File',
      '.youtube.com\tTRUE\t/\tTRUE\t1800000000\tSID\tabc',
      'www.youtube.com\tFALSE\t/\tFALSE\t0\tPREF\tf1=1',
      '',
    ]);
  });
});

describe('yt-dlp：发布资产与输出', () => {
  it('各平台用官方目录版压缩包（单文件版每次启动都要先解包，macOS 上约 30 秒）', () => {
    expect(ytDlpArchive('darwin', 'arm64')).toEqual({ archive: 'yt-dlp_macos.zip', exe: 'yt-dlp_macos' });
    expect(ytDlpArchive('win32', 'x64')).toEqual({ archive: 'yt-dlp_win.zip', exe: 'yt-dlp.exe' });
    expect(ytDlpArchive('linux', 'arm64')?.archive).toBe('yt-dlp_linux_aarch64.zip');
    expect(ytDlpArchive('aix', 'ppc64')).toBeNull();
  });

  it('从 SHA2-256SUMS 找对应文件的校验和（不把 .zip 当成同名）', () => {
    const sums = [
      `${'a'.repeat(64)}  yt-dlp_macos.zip`,
      `${'B'.repeat(64)}  yt-dlp_macos`,
      `${'c'.repeat(64)}  yt-dlp.exe`,
    ].join('\n');
    expect(sha256For(sums, 'yt-dlp_macos')).toBe('b'.repeat(64));
    expect(sha256For(sums, 'yt-dlp_macos.zip')).toBe('a'.repeat(64));
    expect(sha256For(sums, 'yt-dlp_linux')).toBeNull();
  });

  it('视频 id 只认 11 位', () => {
    expect(isVideoId('2hJkprFnzhY')).toBe(true);
    expect(isVideoId('2hJkprFnzhY; rm -rf /')).toBe(false);
    expect(isVideoId(42)).toBe(false);
  });

  it('读 -j 输出里选中的直链和清晰度', () => {
    expect(parseYtDlpJson(JSON.stringify({ url: 'https://r.googlevideo.com/v?expire=1', height: 360 }))).toEqual({
      url: 'https://r.googlevideo.com/v?expire=1',
      quality: '360p',
    });
    expect(parseYtDlpJson(JSON.stringify({ url: 'http://insecure' }))).toBeNull();
    expect(parseYtDlpJson('not json')).toBeNull();
  });

  it('报错归类：机器人验证 = 要登录；格式不可用；视频不可用；其余', () => {
    expect(classifyYtDlpError('ERROR: [youtube] abc: Sign in to confirm you’re not a bot. Use --cookies-from-browser')).toBe('login-needed');
    expect(classifyYtDlpError('ERROR: [youtube] abc: Requested format is not available.')).toBe('no-format');
    expect(classifyYtDlpError('ERROR: [youtube] abc: Video unavailable. This video is private')).toBe('unavailable');
    expect(classifyYtDlpError('ERROR: Unable to download webpage: timed out')).toBe('failed');
  });

  it('给人看的报错去掉前缀，取最后一条 ERROR', () => {
    expect(ytDlpErrorReason('WARNING: x\nERROR: [youtube] 2hJkprFnzhY: Video unavailable')).toBe('Video unavailable');
    expect(ytDlpErrorReason('nothing')).toBeUndefined();
  });

  it('直链的到期时间读 expire=，读不出按 5 小时', () => {
    expect(streamExpiresAt('https://r.googlevideo.com/v?expire=1795209599&itag=18')).toBe(1795209599000);
    expect(streamExpiresAt('https://r.googlevideo.com/v', 1000)).toBe(1000 + 5 * 3600_000);
  });
});
