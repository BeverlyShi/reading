/**
 * codeTools.ts — 对话里写代码的三件（app 对话默认给）：bash / write / edit，全部关在工作区里。
 *
 *  - bash：工作目录固定在工作区（Pi 默认用会话目录 = wiki 根目录，这里在 spawnHook 里改掉）；
 *    macOS 上包进沙箱（见 sandbox.ts），缓存目录也指进工作区，免得 npm / pip 往家目录写被拦；
 *  - write / edit：相对路径按工作区解析，底层操作再查一遍真实路径在工作区里。
 *
 * 和 guard.ts 的拦截是两道关：拦截按模型给的参数判断，这里按真正要动的绝对路径判断。
 * 写 wiki 不走这里，只走 edit_page。
 */

import { constants } from 'node:fs';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';

import type {
  createBashToolDefinition as CreateBash,
  createEditToolDefinition as CreateEdit,
  createWriteToolDefinition as CreateWrite,
  ToolDefinition,
} from '@earendil-works/pi-coding-agent';

import { collapseCarriageReturns } from '../events.js';
import { expandToAbsolute, isInside, realPathLoose } from '../extensions/guard.js';
import { wrapInSandbox } from '../sandbox.js';

export interface CodeToolFactories {
  createBashToolDefinition: typeof CreateBash;
  createWriteToolDefinition: typeof CreateWrite;
  createEditToolDefinition: typeof CreateEdit;
}

export interface CodeToolOptions {
  workspace: string;
  /** 沙箱规则文件；null = 不套沙箱 */
  sandboxProfile: string | null;
}

/** GUI 启动的 app 拿到的 PATH 很短，补上 Homebrew 等常见位置，ffmpeg / python3 才找得到 */
const EXTRA_PATH = ['/opt/homebrew/bin', '/usr/local/bin'];

export function outsideWorkspaceMessage(raw: string, workspace: string): string {
  return `只能在工作区里写文件，「${raw}」不在工作区（${workspace}）里。wiki 页面用 edit_page 写。`;
}

function assertInWorkspace(absolutePath: string, workspace: string): void {
  if (!isInside(realPathLoose(absolutePath), realPathLoose(workspace))) {
    throw new Error(outsideWorkspaceMessage(absolutePath, workspace));
  }
}

/** 命令的环境：缓存进工作区、PATH 补常见位置 */
export function commandEnv(env: NodeJS.ProcessEnv, workspace: string): NodeJS.ProcessEnv {
  const cache = join(workspace, '.cache');
  const path = (env.PATH ?? '').split(delimiter).filter(Boolean);
  for (const dir of EXTRA_PATH) if (!path.includes(dir)) path.push(dir);
  return {
    ...env,
    PATH: path.join(delimiter),
    XDG_CACHE_HOME: cache,
    npm_config_cache: join(cache, 'npm'),
    PIP_CACHE_DIR: join(cache, 'pip'),
    PUPPETEER_CACHE_DIR: join(cache, 'puppeteer'),
  };
}

/** 相对路径按工作区解析成绝对路径再交给 Pi（Pi 自己会按会话目录 = wiki 根目录解析） */
function pinToWorkspace(def: ToolDefinition, workspace: string): ToolDefinition {
  const inner = def.execute.bind(def);
  return {
    ...def,
    execute(toolCallId, params, signal, onUpdate, ctx) {
      const p = params as { path?: unknown };
      const next = typeof p.path === 'string' ? { ...p, path: expandToAbsolute(p.path, workspace) } : p;
      return inner(toolCallId, next as typeof params, signal, onUpdate, ctx);
    },
  } as ToolDefinition;
}

/** 命令结果里的进度条（\r 反复重写的那种）只留最后一次，免得几百次刷新全塞给模型 */
function collapseProgress(def: ToolDefinition): ToolDefinition {
  const inner = def.execute.bind(def);
  return {
    ...def,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const result = await inner(toolCallId, params, signal, onUpdate, ctx);
      const content = result.content.map(c => (c.type === 'text' ? { ...c, text: collapseCarriageReturns(c.text) } : c));
      return { ...result, content };
    },
  } as ToolDefinition;
}

export function createCodeTools(pi: CodeToolFactories, opts: CodeToolOptions): ToolDefinition[] {
  const { workspace, sandboxProfile } = opts;
  const bash = pi.createBashToolDefinition(workspace, {
    spawnHook: ctx => ({
      cwd: workspace,
      env: commandEnv(ctx.env, workspace),
      command: sandboxProfile ? wrapInSandbox(ctx.command, sandboxProfile) : ctx.command,
    }),
  });
  const write = pi.createWriteToolDefinition(workspace, {
    operations: {
      writeFile: async (p, content) => {
        assertInWorkspace(p, workspace);
        await writeFile(p, content, 'utf8');
      },
      mkdir: async dir => {
        assertInWorkspace(dir, workspace);
        await mkdir(dir, { recursive: true });
      },
    },
  });
  const edit = pi.createEditToolDefinition(workspace, {
    operations: {
      readFile: async p => {
        assertInWorkspace(p, workspace);
        return readFile(p);
      },
      writeFile: async (p, content) => {
        assertInWorkspace(p, workspace);
        await writeFile(p, content, 'utf8');
      },
      access: async p => {
        assertInWorkspace(p, workspace);
        await access(p, constants.R_OK | constants.W_OK);
      },
    },
  });
  return [
    collapseProgress(bash as ToolDefinition),
    pinToWorkspace(write as ToolDefinition, workspace),
    pinToWorkspace(edit as ToolDefinition, workspace),
  ];
}
