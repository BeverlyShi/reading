// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { rewriteUpdateYml } from '../rewrite-update-yml.mjs';

const SCRIPT = path.resolve(import.meta.dirname, '../rewrite-update-yml.mjs');
const BASE_URL = 'https://dl.readingwiki.com';

/** electron-builder 26 出的 latest-mac.yml 原样（zip 在前：Mac 更新走 zip） */
const MAC_YML = `version: 0.9.2
files:
  - url: ReadingWiki-0.9.2-mac-universal.zip
    sha512: 0hEkSUOfcvHPCF6UQe5v9P66gYNN+tSIZ5rHCHqAWiiEHLWZ+JiXyA7DNJPtN/qI+6LhY4ZbrVwwCpnmKLpaZg==
    size: 245084488
  - url: ReadingWiki-0.9.2-mac-universal.dmg
    sha512: sfTzovLl3LlEJO6rDbOw+alLZm6bwxCjG6zFTGF+g7RMLUvbqIPn/L+12gdmsay26BEu6h1d5FVxut+trvJItg==
    size: 244836178
path: ReadingWiki-0.9.2-mac-universal.zip
sha512: 0hEkSUOfcvHPCF6UQe5v9P66gYNN+tSIZ5rHCHqAWiiEHLWZ+JiXyA7DNJPtN/qI+6LhY4ZbrVwwCpnmKLpaZg==
releaseDate: '2026-10-19T15:19:07.823Z'
`;

/** Windows 的 latest.yml（NSIS），在 Windows 上生成，行尾可能是 CRLF */
const WIN_YML = [
  'version: 0.9.2',
  'files:',
  '  - url: ReadingWiki-0.9.2-win-x64-Setup.exe',
  '    sha512: abc+/def==',
  '    size: 123',
  '    blockMapSize: 456',
  "path: 'ReadingWiki-0.9.2-win-x64-Setup.exe'",
  'sha512: abc+/def==',
  "releaseDate: '2026-10-19T15:19:07.823Z'",
  '',
].join('\r\n');

describe('rewrite-update-yml', () => {
  it('Mac 清单的 url / path 改成 releases/<版本>/ 绝对地址，其余原样', () => {
    const { text, files } = rewriteUpdateYml(MAC_YML, { version: '0.9.2', baseUrl: BASE_URL });
    const prefix = 'https://dl.readingwiki.com/releases/0.9.2/';
    expect(text).toBe(MAC_YML
      .replace('  - url: ReadingWiki-0.9.2-mac-universal.zip', `  - url: ${prefix}ReadingWiki-0.9.2-mac-universal.zip`)
      .replace('  - url: ReadingWiki-0.9.2-mac-universal.dmg', `  - url: ${prefix}ReadingWiki-0.9.2-mac-universal.dmg`)
      .replace('path: ReadingWiki-0.9.2-mac-universal.zip', `path: ${prefix}ReadingWiki-0.9.2-mac-universal.zip`));
    expect(files).toEqual(['ReadingWiki-0.9.2-mac-universal.zip', 'ReadingWiki-0.9.2-mac-universal.dmg']);
  });

  it('Windows 清单：去掉引号、CRLF 也认，sha512 不动', () => {
    const { text, files } = rewriteUpdateYml(WIN_YML, { version: '0.9.2', baseUrl: `${BASE_URL}/` });
    expect(text).toContain('  - url: https://dl.readingwiki.com/releases/0.9.2/ReadingWiki-0.9.2-win-x64-Setup.exe\n');
    expect(text).toContain('\npath: https://dl.readingwiki.com/releases/0.9.2/ReadingWiki-0.9.2-win-x64-Setup.exe\n');
    expect(text).toContain('sha512: abc+/def==');
    expect(text).toContain('blockMapSize: 456');
    expect(files).toEqual(['ReadingWiki-0.9.2-win-x64-Setup.exe']);
  });

  it('版本对不上时报错', () => {
    expect(() => rewriteUpdateYml(MAC_YML, { version: '0.9.3', baseUrl: BASE_URL })).toThrow(/不一致/);
  });

  it('已经是绝对地址（改写过的清单）时报错，不叠加前缀', () => {
    const { text } = rewriteUpdateYml(MAC_YML, { version: '0.9.2', baseUrl: BASE_URL });
    expect(() => rewriteUpdateYml(text, { version: '0.9.2', baseUrl: BASE_URL })).toThrow(/绝对地址/);
  });

  it('没有 version 或没有任何地址时报错', () => {
    expect(() => rewriteUpdateYml('path: a.zip\n', { version: '0.9.2', baseUrl: BASE_URL })).toThrow(/version/);
    expect(() => rewriteUpdateYml('version: 0.9.2\n', { version: '0.9.2', baseUrl: BASE_URL })).toThrow(/url \/ path/);
  });

  describe('命令行', () => {
    let tmp;
    beforeEach(() => {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rewrite-update-yml-'));
    });
    afterEach(() => {
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    it('写出改写后的文件，stdout 列出引用到的文件名', () => {
      const input = path.join(tmp, 'in.yml');
      const output = path.join(tmp, 'out.yml');
      fs.writeFileSync(input, MAC_YML);
      const stdout = execFileSync('node', [SCRIPT, '--version', '0.9.2', '--base-url', BASE_URL,
        '--in', input, '--out', output], { encoding: 'utf8' });
      expect(stdout.trim().split('\n')).toEqual([
        'ReadingWiki-0.9.2-mac-universal.zip',
        'ReadingWiki-0.9.2-mac-universal.dmg',
      ]);
      expect(fs.readFileSync(output, 'utf8')).toContain('path: https://dl.readingwiki.com/releases/0.9.2/ReadingWiki-0.9.2-mac-universal.zip');
    });

    it('出错时非零退出', () => {
      const input = path.join(tmp, 'in.yml');
      fs.writeFileSync(input, MAC_YML);
      expect(() => execFileSync('node', [SCRIPT, '--version', '0.9.3', '--base-url', BASE_URL,
        '--in', input, '--out', path.join(tmp, 'out.yml')], { stdio: 'pipe' })).toThrow();
    });
  });
});
