/**
 * fsTools.ts — Pi 自带的读文件工具（read / ls / find / grep），换上守门过的底层操作。
 *
 * 同名放进 customTools 会顶掉 Pi 的内置定义。底层操作里再查一遍路径，和 guard.ts 的拦截是两道关：
 * 拦截按模型给的参数判断，这里按工具真正要打开的绝对路径判断。
 *
 * find 默认要 fd、grep 要 ripgrep，Pi 找不到时会自己从 GitHub 下载——我们开着离线模式不让它下：
 *  - find 换成 Node 自带的 glob，不再依赖 fd；
 *  - grep 只在 Pi 的 bin 目录或 PATH 里找得到 rg 时才开（打包时会把 rg 放进 bin 目录）。
 */

import { constants, existsSync } from 'node:fs';
import { access, glob, readdir, readFile, stat } from 'node:fs/promises';
import { basename, delimiter, isAbsolute, join, relative } from 'node:path';

import type {
  createFindToolDefinition as CreateFind,
  createGrepToolDefinition as CreateGrep,
  createLsToolDefinition as CreateLs,
  createReadToolDefinition as CreateRead,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent';

import { isReadable } from '../extensions/guard.js';

export interface FsToolFactories {
  createReadToolDefinition: typeof CreateRead;
  createLsToolDefinition: typeof CreateLs;
  createFindToolDefinition: typeof CreateFind;
  createGrepToolDefinition: typeof CreateGrep;
}

function assertReadable(absolutePath: string, readRoots: readonly string[]): void {
  if (!isReadable(absolutePath, readRoots)) {
    throw new Error(`只能读 wiki 目录里的文件，${absolutePath} 不在 wiki 目录里。`);
  }
}

/** rg 在不在：Pi 先找自己 bin 目录再找 PATH，这里同口径 */
export function hasRipgrep(piAgentDir: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const exe = process.platform === 'win32' ? 'rg.exe' : 'rg';
  const dirs = [join(piAgentDir, 'bin'), ...(env.PATH ?? '').split(delimiter).filter(Boolean)];
  return dirs.some(dir => existsSync(join(dir, exe)));
}

/** find 的 glob：Node 自带，跳过 node_modules / .git，最多 limit 条 */
export async function nodeGlob(
  pattern: string,
  cwd: string,
  options: { ignore: string[]; limit: number },
): Promise<string[]> {
  const skip = (name: string) => name === 'node_modules' || name === '.git';
  const out: string[] = [];
  for await (const entry of glob(pattern, { cwd, exclude: (p: string) => skip(basename(p)) })) {
    const rel = isAbsolute(entry) ? relative(cwd, entry) : entry;
    if (rel.split(/[\\/]/).some(skip)) continue;
    out.push(rel);
    if (out.length >= options.limit) break;
  }
  return out;
}

export function createFsTools(
  pi: FsToolFactories,
  opts: { cwd: string; readRoots: readonly string[]; withGrep: boolean },
): ToolDefinition[] {
  const { cwd, readRoots } = opts;
  const read = pi.createReadToolDefinition(cwd, {
    operations: {
      readFile: async p => {
        assertReadable(p, readRoots);
        return readFile(p);
      },
      access: async p => {
        assertReadable(p, readRoots);
        await access(p, constants.R_OK);
      },
    },
  });
  const ls = pi.createLsToolDefinition(cwd, {
    operations: {
      exists: p => isReadable(p, readRoots) && existsSync(p),
      stat: async p => {
        assertReadable(p, readRoots);
        return stat(p);
      },
      readdir: async p => {
        assertReadable(p, readRoots);
        return readdir(p);
      },
    },
  });
  const find = pi.createFindToolDefinition(cwd, {
    operations: {
      exists: p => isReadable(p, readRoots) && existsSync(p),
      glob: async (pattern, searchPath, options) => {
        assertReadable(searchPath, readRoots);
        return nodeGlob(pattern, searchPath, options);
      },
    },
  });
  const tools: ToolDefinition[] = [read, ls, find] as ToolDefinition[];
  if (opts.withGrep) {
    tools.push(pi.createGrepToolDefinition(cwd, {
      operations: {
        isDirectory: async p => {
          assertReadable(p, readRoots);
          return (await stat(p)).isDirectory();
        },
        readFile: async p => {
          assertReadable(p, readRoots);
          return readFile(p, 'utf8');
        },
      },
    }) as ToolDefinition);
  }
  return tools;
}
