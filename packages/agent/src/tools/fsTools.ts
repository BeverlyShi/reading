/**
 * fsTools.ts — Pi 自带的读文件工具（read / ls / find / grep），换上守门过的底层操作。
 *
 * 同名放进 customTools 会顶掉 Pi 的内置定义。底层操作里再查一遍路径，和 guard.ts 的拦截是两道关：
 * 拦截按模型给的参数判断，这里按工具真正要打开的绝对路径判断。
 *
 * find 默认要 fd、grep 要 ripgrep，Pi 找不到时会自己从 GitHub 下载——我们开着离线模式不让它下：
 *  - find 换成 Node 自带的 glob，不再依赖 fd；
 *  - grep 只在 Pi 的 bin 目录或 PATH 里找得到 rg 时才开（打包时会把 rg 放进 bin 目录）。
 *
 * read 碰到 wiki 里的 PDF / EPUB / 音视频，换成读它的文字版（给了 bookTexts 才换，见 bookTextRead.ts）：
 * 目标路径换成文字版文件再交给 Pi 原来的 read，offset / limit 照常生效，返回最前面加一行说明。
 *
 * read 读到 wiki 里的页面（页面、主题介绍、速递、组件页、CLAUDE.md）时把整份文件的指纹记进「读过的版本」
 * （给了 versions 才记，见 wikiWriter.ts）：write 覆盖已有页面要凭它，读一部分也按整份文件算。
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

import { expandToAbsolute, isReadable } from '../extensions/guard.js';
import type { BookTextReader } from './bookTextRead.js';
import { wikiPageRel, type ReadVersions } from './wikiWriter.js';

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

type ReadTool = ReturnType<typeof CreateRead>;
type ReadResult = Awaited<ReturnType<ReadTool['execute']>>;

/** 返回最前面加一行说明：文字块前面拼上，structuredContent（文本时）同样拼上 */
function withLeadingNote(result: ReadResult, note: string): ReadResult {
  const content = result.content.map((block, i) =>
    i === 0 && block.type === 'text' ? { ...block, text: `${note}\n\n${block.text}` } : block);
  const structured = (result as { structuredContent?: unknown }).structuredContent;
  return {
    ...result,
    content,
    ...(typeof structured === 'string' ? { structuredContent: `${note}\n\n${structured}` } : {}),
  } as ReadResult;
}

/** read 碰到 PDF / EPUB / 音视频时改读文字版；其余原样交给 Pi 的 read */
function withBookTexts(read: ReadTool, cwd: string, books: BookTextReader): ReadTool {
  const execute = read.execute.bind(read);
  return {
    ...read,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const absolute = expandToAbsolute(params.path, ctx?.cwd || cwd);
      const hit = await books.resolve(absolute, signal);
      if (!hit) return execute(toolCallId, params, signal, onUpdate, ctx);
      if (hit.kind === 'message') {
        return { content: [{ type: 'text', text: hit.text }], details: undefined, structuredContent: hit.text } as ReadResult;
      }
      const result = await execute(toolCallId, { ...params, path: hit.path }, signal, onUpdate, ctx);
      return withLeadingNote(result, hit.note);
    },
  };
}

export function createFsTools(
  pi: FsToolFactories,
  opts: {
    cwd: string;
    readRoots: readonly string[];
    withGrep: boolean;
    bookTexts?: BookTextReader;
    /** 给不给 ls / find / grep；有 bash 的会话不给（默认给） */
    listing?: boolean;
    /** 读过的版本（cwd 即 wiki 根）；不给不记 */
    versions?: ReadVersions;
  },
): ToolDefinition[] {
  const { cwd, readRoots } = opts;
  const piRead = pi.createReadToolDefinition(cwd, {
    operations: {
      readFile: async p => {
        assertReadable(p, readRoots);
        const buf = await readFile(p);
        const rel = opts.versions ? wikiPageRel(p, cwd) : null;
        if (rel) opts.versions!.note(rel, buf.toString('utf8'));
        return buf;
      },
      access: async p => {
        assertReadable(p, readRoots);
        await access(p, constants.R_OK);
      },
    },
  });
  const read = opts.bookTexts ? withBookTexts(piRead, cwd, opts.bookTexts) : piRead;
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
  if (opts.listing === false) return [read] as ToolDefinition[];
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
