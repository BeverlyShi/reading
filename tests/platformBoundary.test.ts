/**
 * platformBoundary.test.ts — 平台层守门测试。
 *
 * 界面调系统能力只能走 src/platform（Tauri、Electron 各一份实现，见 src/platform/index.ts）。
 * 扫 src 下所有 ts / tsx（排除测试文件和 src/platform 本身），出现对 @tauri-apps 或 electron
 * 的 import 即失败，报 文件:行。两个壳并存期间，新写的直接调用会让另一个壳跑不起来。
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(__dirname, '..', 'src');
const PLATFORM = path.join(SRC, 'platform');

const IMPORT_RE = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)['"](@tauri-apps\/[^'"]+|electron)['"]/g;

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || full === PLATFORM) continue;
      walk(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('平台层边界', () => {
  it('src/platform 之外不直接引 @tauri-apps / electron', () => {
    const hits: string[] = [];
    for (const file of walk(SRC)) {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, i) => {
        IMPORT_RE.lastIndex = 0;
        const m = IMPORT_RE.exec(line);
        if (m) hits.push(`${path.relative(SRC, file)}:${i + 1}  ${m[1]}`);
      });
    }
    expect(hits, `改成从 '@/platform' 引：\n${hits.join('\n')}`).toEqual([]);
  });
});
