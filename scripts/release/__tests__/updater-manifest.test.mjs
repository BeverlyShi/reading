import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { buildFragment, mergeManifest } from '../updater-manifest.mjs';

const SCRIPT = path.resolve(import.meta.dirname, '../updater-manifest.mjs');
const BASE_URL = 'https://dl.readingwiki.com';

let tmp;

/** 造一份假的 bundle 目录：产物内容无所谓，脚本只认文件名与 .sig 内容 */
function fakeBundle(kind) {
  const bundleDir = path.join(tmp, kind, 'bundle');
  if (kind === 'macos') {
    const dir = path.join(bundleDir, 'macos');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'Wenji.app.tar.gz'), 'tarball');
    fs.writeFileSync(path.join(dir, 'Wenji.app.tar.gz.sig'), 'MAC-SIG\n');
  } else {
    const dir = path.join(bundleDir, 'nsis');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'Wenji_0.9.1_x64-setup.exe'), 'installer');
    fs.writeFileSync(path.join(dir, 'Wenji_0.9.1_x64-setup.exe.sig'), 'WIN-SIG\n');
  }
  return bundleDir;
}

describe('updater-manifest', () => {
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'updater-manifest-'));
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('macOS 片段给三个 target 都指同一个 tar.gz', () => {
    const fragment = buildFragment({
      platform: 'macos',
      version: '0.9.1',
      bundleDir: fakeBundle('macos'),
      baseUrl: BASE_URL,
    });
    expect(Object.keys(fragment).sort()).toEqual(['darwin-aarch64', 'darwin-universal', 'darwin-x86_64']);
    for (const entry of Object.values(fragment)) {
      expect(entry).toEqual({
        signature: 'MAC-SIG',
        url: 'https://dl.readingwiki.com/releases/0.9.1/Wenji.app.tar.gz',
      });
    }
  });

  it('Windows 片段指向 setup.exe', () => {
    const fragment = buildFragment({
      platform: 'windows',
      version: '0.9.1',
      bundleDir: fakeBundle('windows'),
      baseUrl: BASE_URL,
    });
    expect(fragment).toEqual({
      'windows-x86_64': {
        signature: 'WIN-SIG',
        url: 'https://dl.readingwiki.com/releases/0.9.1/Wenji_0.9.1_x64-setup.exe',
      },
    });
  });

  it('缺 .sig 时报错退出', () => {
    const bundleDir = fakeBundle('macos');
    fs.rmSync(path.join(bundleDir, 'macos', 'Wenji.app.tar.gz.sig'));
    expect(() => buildFragment({ platform: 'macos', version: '0.9.1', bundleDir, baseUrl: BASE_URL }))
      .toThrow(/缺少签名文件/);
  });

  it('找不到更新器产物时报错退出', () => {
    fs.mkdirSync(path.join(tmp, 'empty', 'macos'), { recursive: true });
    expect(() => buildFragment({ platform: 'macos', version: '0.9.1', bundleDir: path.join(tmp, 'empty'), baseUrl: BASE_URL }))
      .toThrow(/没有 \*\.app\.tar\.gz/);
  });

  it('merge 把两个平台片段合成一份清单', () => {
    const manifest = mergeManifest({
      version: '0.9.1',
      notes: '问集 0.9.1',
      fragments: [
        { 'darwin-universal': { signature: 'A', url: 'a' } },
        { 'windows-x86_64': { signature: 'B', url: 'b' } },
      ],
    });
    expect(manifest.version).toBe('0.9.1');
    expect(manifest.notes).toBe('问集 0.9.1');
    expect(manifest.pub_date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(Object.keys(manifest.platforms).sort()).toEqual(['darwin-universal', 'windows-x86_64']);
  });

  it('命令行跑通 fragment → merge', () => {
    const macFragment = path.join(tmp, 'updater-macos-latest.json');
    const winFragment = path.join(tmp, 'updater-windows-latest.json');
    const out = path.join(tmp, 'latest.json');

    execFileSync('node', [SCRIPT, 'fragment', '--platform', 'macos', '--version', '0.9.1',
      '--bundle-dir', fakeBundle('macos'), '--base-url', BASE_URL, '--out', macFragment]);
    execFileSync('node', [SCRIPT, 'fragment', '--platform', 'windows', '--version', '0.9.1',
      '--bundle-dir', fakeBundle('windows'), '--base-url', BASE_URL, '--out', winFragment]);
    execFileSync('node', [SCRIPT, 'merge', '--version', '0.9.1', '--notes', '问集 0.9.1',
      '--out', out, macFragment, winFragment]);

    const manifest = JSON.parse(fs.readFileSync(out, 'utf8'));
    expect(Object.keys(manifest.platforms).sort())
      .toEqual(['darwin-aarch64', 'darwin-universal', 'darwin-x86_64', 'windows-x86_64']);
    expect(manifest.platforms['windows-x86_64'].signature).toBe('WIN-SIG');
  });
});
