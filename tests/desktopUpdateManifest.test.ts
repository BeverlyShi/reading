/**
 * Electron 版 Mac 自更新的纯函数（packages/desktop/src/updateManifest.ts）：读 latest-mac.yml、比版本、
 * 核对 sha512、判断能不能原地替换、替换脚本本身（只在 macOS 上跑，要用 ditto / xattr）。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  appBundleOf,
  compareVersions,
  macInstallScript,
  parseUpdateManifest,
  pickZip,
  selfInstallTarget,
  sha512Matches,
  sha512OfFile,
} from '../packages/desktop/src/updateManifest';

/** electron-builder 26 写出来的原样 */
const BUILDER_YML = `version: 0.9.3
files:
  - url: ReadingWiki-0.9.3-mac-universal.zip
    sha512: 0hEkSUOfcvHPCF6UQe5v9P66gYNN+tSIZ5rHCHqAWiiEHLWZ+JiXyA7DNJPtN/qI+6LhY4ZbrVwwCpnmKLpaZg==
    size: 245084488
  - url: ReadingWiki-0.9.3-mac-universal.dmg
    sha512: sfTzovLl3LlEJO6rDbOw+alLZm6bwxCjG6zFTGF+g7RMLUvbqIPn/L+12gdmsay26BEu6h1d5FVxut+trvJItg==
    size: 244836178
path: ReadingWiki-0.9.3-mac-universal.zip
sha512: 0hEkSUOfcvHPCF6UQe5v9P66gYNN+tSIZ5rHCHqAWiiEHLWZ+JiXyA7DNJPtN/qI+6LhY4ZbrVwwCpnmKLpaZg==
releaseDate: '2026-10-19T15:19:07.823Z'
`;

const tmpDirs: string[] = [];
function tmp(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wenji-update-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.chmodSync(dir, 0o755);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('parseUpdateManifest', () => {
  it('读 electron-builder 的 latest-mac.yml', () => {
    const m = parseUpdateManifest(BUILDER_YML);
    expect(m.version).toBe('0.9.3');
    expect(m.files).toHaveLength(2);
    expect(m.files[0]).toEqual({
      url: 'ReadingWiki-0.9.3-mac-universal.zip',
      sha512: '0hEkSUOfcvHPCF6UQe5v9P66gYNN+tSIZ5rHCHqAWiiEHLWZ+JiXyA7DNJPtN/qI+6LhY4ZbrVwwCpnmKLpaZg==',
      size: 245084488,
    });
    expect(m.path).toBe('ReadingWiki-0.9.3-mac-universal.zip');
    expect(m.releaseDate).toBe('2026-10-19T15:19:07.823Z');
    expect(pickZip(m)?.url).toBe('ReadingWiki-0.9.3-mac-universal.zip');
  });

  it('发版改写后的绝对地址、带引号的值、多行发布说明、CRLF', () => {
    const yml = [
      "version: '1.0.0'",
      'files:',
      '  - url: "https://dl.readingwiki.com/releases/1.0.0/ReadingWiki-1.0.0-mac-universal.dmg"',
      '    sha512: aaa=',
      '  - url: https://dl.readingwiki.com/releases/1.0.0/ReadingWiki-1.0.0-mac-universal.zip',
      '    sha512: bbb=',
      'releaseNotes: |',
      '  第一行',
      '',
      '  第二行',
      'releaseDate: x',
    ].join('\r\n');
    const m = parseUpdateManifest(yml);
    expect(m.version).toBe('1.0.0');
    expect(pickZip(m)).toEqual({ url: 'https://dl.readingwiki.com/releases/1.0.0/ReadingWiki-1.0.0-mac-universal.zip', sha512: 'bbb=' });
    expect(m.releaseNotes).toBe('第一行\n\n第二行');
    expect(m.releaseDate).toBe('x');
  });

  it('单行发布说明', () => {
    expect(parseUpdateManifest(`${BUILDER_YML}releaseNotes: 修了几个问题\n`).releaseNotes).toBe('修了几个问题');
  });

  it('缺 version 或没有文件就报错', () => {
    expect(() => parseUpdateManifest('files:\n  - url: a.zip\n    sha512: x\n')).toThrow();
    expect(() => parseUpdateManifest('version: 1.0.0\n')).toThrow();
    expect(() => parseUpdateManifest('<html>404</html>')).toThrow();
  });

  it('清单里没有 zip 时 pickZip 返回 null', () => {
    expect(pickZip({ version: '1.0.0', files: [{ url: 'a.dmg', sha512: 'x' }] })).toBeNull();
  });
});

describe('compareVersions', () => {
  it('按数字比，不按字符串', () => {
    expect(compareVersions('0.9.3', '0.9.2')).toBeGreaterThan(0);
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '0.99.99')).toBeGreaterThan(0);
    expect(compareVersions('0.9.2', '0.9.2')).toBe(0);
    expect(compareVersions('0.9.1', '0.9.2')).toBeLessThan(0);
    expect(compareVersions('v0.9.3', '0.9.2')).toBeGreaterThan(0);
  });

  it('预发布版旧于同号正式版', () => {
    expect(compareVersions('1.0.0-beta.1', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0-beta.1')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.1')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0-beta.10', '1.0.0-beta.2')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0-alpha', '1.0.0-beta')).toBeLessThan(0);
    expect(compareVersions('1.0.0-beta', '1.0.0-beta.1')).toBeLessThan(0);
  });

  it('认不出的版本号不触发升级', () => {
    expect(compareVersions('latest', '0.9.2')).toBe(0);
    expect(compareVersions('0.9', '0.9.2')).toBe(0);
  });
});

describe('sha512', () => {
  it('文件的 sha512 与 yml 写法一致（base64），核对相同 / 不同 / 长度不对', async () => {
    const dir = tmp();
    const file = path.join(dir, 'a.zip');
    const data = Buffer.from('ReadingWiki update payload '.repeat(10000));
    fs.writeFileSync(file, data);
    const expected = createHash('sha512').update(data).digest('base64');
    const actual = await sha512OfFile(file);
    expect(actual).toBe(expected);
    expect(sha512Matches(actual, `${expected}\n`)).toBe(true);
    expect(sha512Matches(actual, createHash('sha512').update('other').digest('base64'))).toBe(false);
    expect(sha512Matches('', '')).toBe(false);
  });
});

describe('能不能原地替换', () => {
  it('从 .app 里的可执行文件找到 .app', () => {
    expect(appBundleOf('/Applications/ReadingWiki.app/Contents/MacOS/ReadingWiki')).toBe('/Applications/ReadingWiki.app');
    expect(appBundleOf('/Users/a/My Apps/深读.app/Contents/MacOS/ReadingWiki')).toBe('/Users/a/My Apps/深读.app');
    expect(appBundleOf('/repo/node_modules/electron/dist/Electron')).toBeNull();
    expect(appBundleOf('C:\\Program Files\\ReadingWiki\\ReadingWiki.exe')).toBeNull();
  });

  const all = async () => true;

  it('不在 .app 里、在 App Translocation 里 → 去下载', async () => {
    await expect(selfInstallTarget('/usr/local/bin/electron', all)).resolves.toBeNull();
    await expect(
      selfInstallTarget('/private/var/folders/x/T/AppTranslocation/ABC/d/ReadingWiki.app/Contents/MacOS/ReadingWiki', all),
    ).resolves.toBeNull();
  });

  it('.app 或所在目录不可写 → 去下载；都可写 → 原地替换', async () => {
    const exec = '/Applications/ReadingWiki.app/Contents/MacOS/ReadingWiki';
    await expect(selfInstallTarget(exec, async p => p !== '/Applications')).resolves.toBeNull();
    await expect(selfInstallTarget(exec, async p => p !== '/Applications/ReadingWiki.app')).resolves.toBeNull();
    await expect(selfInstallTarget(exec, all)).resolves.toBe('/Applications/ReadingWiki.app');
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('真实目录：只读目录里的 app 判为不可替换', async () => {
    const dir = tmp();
    const bundle = path.join(dir, 'ReadingWiki.app');
    fs.mkdirSync(path.join(bundle, 'Contents/MacOS'), { recursive: true });
    const exec = path.join(bundle, 'Contents/MacOS/ReadingWiki');
    const canWrite = (p: string) => fs.promises.access(p, fs.constants.W_OK).then(() => true, () => false);
    await expect(selfInstallTarget(exec, canWrite)).resolves.toBe(bundle);
    fs.chmodSync(dir, 0o555);
    await expect(selfInstallTarget(exec, canWrite)).resolves.toBeNull();
  });
});

describe.skipIf(process.platform !== 'darwin')('替换脚本（macOS）', () => {
  /** 摆一个假 .app（Info 里写版本），返回路径 */
  function fakeApp(parent: string, version: string): string {
    const bundle = path.join(parent, 'ReadingWiki.app');
    fs.mkdirSync(path.join(bundle, 'Contents/MacOS'), { recursive: true });
    fs.writeFileSync(path.join(bundle, 'Contents/version.txt'), version);
    return bundle;
  }

  it('等旧进程退出后换上新 app、带上隔离用的环境变量重新打开', () => {
    const root = tmp();
    const installDir = path.join(root, 'install');
    const work = path.join(root, 'work');
    const bin = path.join(root, 'bin');
    fs.mkdirSync(installDir);
    fs.mkdirSync(work);
    fs.mkdirSync(bin);
    const target = fakeApp(installDir, '0.9.2');
    const newApp = fakeApp(work, '0.9.3');
    // 不真打开：用一个假 open 记下参数
    const opened = path.join(root, 'open-args.txt');
    fs.writeFileSync(path.join(bin, 'open'), `#!/bin/sh\nprintf '%s\\n' "$@" > "${opened}"\n`, { mode: 0o755 });
    const script = path.join(root, 'install.sh');
    fs.writeFileSync(script, macInstallScript(), { mode: 0o755 });

    // 一个已经退出的 pid：脚本不用等
    const deadPid = String(execFileSync('/bin/sh', ['-c', 'echo $$']).toString().trim());
    execFileSync('/bin/sh', [script, deadPid, newApp, target], {
      env: {
        PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
        READING_DATA_DIR: '/tmp/smoke data',
        READING_KEYRING_SERVICE: 'wenji-smoke',
      },
    });

    expect(fs.readFileSync(path.join(target, 'Contents/version.txt'), 'utf8')).toBe('0.9.3');
    // 旧 app 的备份、暂存副本、下载目录都清掉了
    expect(fs.readdirSync(installDir)).toEqual(['ReadingWiki.app']);
    expect(fs.existsSync(work)).toBe(false);
    expect(fs.readFileSync(opened, 'utf8').trim().split('\n')).toEqual([
      '-n', '-a', target,
      '--env', 'READING_DATA_DIR=/tmp/smoke data',
      '--env', 'READING_KEYRING_SERVICE=wenji-smoke',
    ]);
  });
});
