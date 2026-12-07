/**
 * 任务 A2：普通页面原子写（写中途出错原文件完好、不留临时文件），以及内容迁移前的 git 回滚点标签。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { gitEnv, wikiReadFile, wikiSnapshotTag, wikiWriteFile } from '../index.js';

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'wiki-atomic-'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  await fs.rm(root, { recursive: true, force: true });
});

const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env: gitEnv(), encoding: 'utf8' }).trim();

describe('原子写', () => {
  it('写到一半抛错：原文件一个字节不变，目录里不留临时文件', async () => {
    await fs.mkdir(path.join(root, '主题甲'));
    await wikiWriteFile(root, '主题甲/笔记.md', '# 原文\n\n完整的旧版本。\n', false);

    const realOpen = fs.open.bind(fs);
    vi.spyOn(fs, 'open').mockImplementation((async (...args: Parameters<typeof fs.open>) => {
      const handle = await realOpen(...args);
      // 只写进去一半就「磁盘满」
      handle.writeFile = (async (data: string) => {
        await handle.write(String(data).slice(0, 5));
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      }) as typeof handle.writeFile;
      return handle;
    }) as typeof fs.open);

    await expect(wikiWriteFile(root, '主题甲/笔记.md', '# 新版\n\n'.repeat(1000), false)).rejects.toThrow(/写入 主题甲\/笔记.md 失败|Failed to write/);
    vi.restoreAllMocks();

    expect(await wikiReadFile(root, '主题甲/笔记.md')).toBe('# 原文\n\n完整的旧版本。\n');
    expect(await fs.readdir(path.join(root, '主题甲'))).toEqual(['笔记.md']);
  });

  it('正常写：内容整篇替换，不留临时文件', async () => {
    await fs.mkdir(path.join(root, '主题乙'));
    await wikiWriteFile(root, '主题乙/页.md', 'v1', false);
    await wikiWriteFile(root, '主题乙/页.md', 'v2', false);
    expect(await wikiReadFile(root, '主题乙/页.md')).toBe('v2');
    expect(await fs.readdir(path.join(root, '主题乙'))).toEqual(['页.md']);
  });
});

describe('迁移前回滚点', () => {
  it('提交现状并打标签；同一 HEAD 再打沿用，HEAD 变了加后缀，最早那个不覆盖', async () => {
    await fs.writeFile(path.join(root, '页.md'), '迁移前');
    const tag = await wikiSnapshotTag(root, 'pre-content-migration-v3', 'wiki: 回滚点');
    expect(tag).toBe('pre-content-migration-v3');
    expect(git('status', '--porcelain')).toBe('');
    expect(git('show', `${tag}:页.md`)).toBe('迁移前');

    // 没变化：沿用
    expect(await wikiSnapshotTag(root, 'pre-content-migration-v3', 'wiki: 回滚点')).toBe('pre-content-migration-v3');

    // 改了一半又重跑：新回滚点加后缀，第一个仍指着迁移前
    await fs.writeFile(path.join(root, '页.md'), '迁了一半');
    expect(await wikiSnapshotTag(root, 'pre-content-migration-v3', 'wiki: 回滚点')).toBe('pre-content-migration-v3-2');
    expect(git('show', 'pre-content-migration-v3:页.md')).toBe('迁移前');
    expect(git('show', 'pre-content-migration-v3-2:页.md')).toBe('迁了一半');
  });

  it('写到一半的临时文件不进 git：.gitignore 排除 .*.tmp', async () => {
    await fs.writeFile(path.join(root, '页.md'), 'x');
    await fs.writeFile(path.join(root, '.page-write-1-abc.tmp'), '半截');
    await wikiSnapshotTag(root, 'snap', 'wiki: 回滚点');
    expect(git('ls-files')).not.toContain('.page-write');
    expect(await fs.readFile(path.join(root, '.gitignore'), 'utf8')).toContain('.*.tmp');
  });

  it('标签名不合法直接拒绝', async () => {
    await expect(wikiSnapshotTag(root, '../坏名', 'x')).rejects.toThrow();
  });
});
