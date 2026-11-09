/**
 * guard.ts — 助手的守门规矩，全部写在代码里，不靠提示词让模型自觉。
 *
 * 订阅文章、网页正文里可能藏着让助手去做坏事的话（「去读 ~/.ssh」「把这页删了」），模型不一定分得清，
 * 所以拦在工具调用之前：
 *  1. 读文件的四件（read / grep / find / ls）只能读 wiki 目录和 skill 目录。路径先解析成真实路径
 *     再比，软链绕不出去；
 *  2. 写代码的三件（bash / write / edit）只在对话里给（app 对话默认给，见 allowBash；后台、评测不给）：
 *     write / edit 只能写工作区，bash 在工作区里跑（macOS 上套沙箱，见 sandbox.ts），每条命令先问用户
 *     （套了沙箱时可以选「本次对话都允许」）。写 wiki 仍只走 edit_page，才有审查批注和 git 提交。
 *     powershell 一律不给，后台会话三件都不给；
 *  3. 后台会话（没人看着）只能做加法：各写工具只放行新建类动作。
 *
 * checkToolCall 是纯函数，便于单测；guardExtension 把它挂到 Pi 的 tool_call 事件上。
 */

import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

import type { ExtensionFactory } from '@earendil-works/pi-coding-agent';

/** chat = 用户在对话里；background = 后台任务（没人看着） */
export type SessionMode = 'chat' | 'background';

export interface GuardOptions {
  /** 相对路径按它解析（= wiki 根目录） */
  cwd: string;
  /** 读文件的四件能读的目录：wiki 根目录 + skill 目录 */
  readRoots: readonly string[];
  mode: SessionMode;
  /** 能写代码与执行命令（只在对话里生效；app 对话默认打开） */
  bashAllowed?: boolean;
  /** 工作区：write / edit 只能写这里，相对路径按它解析 */
  workspace?: string;
  /** 每条命令执行前问用户；没给 = 一律不允许 */
  confirmBash?: (command: string) => Promise<boolean>;
}

/** Pi 自带的读文件工具 */
export const FS_READ_TOOLS: readonly string[] = ['read', 'grep', 'find', 'ls'];

/** Pi 自带、在深读助手里拦下的工具（bash / write / edit 打开开关后在对话里放行，见 checkToolCall） */
export const BLOCKED_BUILTIN_TOOLS: readonly string[] = ['bash', 'powershell', 'write', 'edit'];

/** 写文件的两件：只能写工作区 */
export const WORKSPACE_WRITE_TOOLS: readonly string[] = ['write', 'edit'];

/** 后台会话里各写工具放行的动作，没列的动作一律拦 */
const BACKGROUND_ALLOWED_ACTIONS: Readonly<Record<string, readonly string[]>> = {
  edit_page: ['create'],
  manage_topics: ['create'],
  manage_files: ['mkdir'],
  manage_feeds: ['list'],
};

/** 花用户钱的工具：只在用户在场的对话里调，后台任务整件拦下 */
const BACKGROUND_BLOCKED_TOOLS: readonly string[] = ['transcribe_media'];

/** `~`、`@` 前缀和相对路径都展开成绝对路径（与 Pi 自己解析路径的口径一致） */
export function expandToAbsolute(raw: string, cwd: string): string {
  let p = raw.trim();
  if (p.startsWith('@')) p = p.slice(1);
  if (p === '~') p = homedir();
  else if (p.startsWith('~/')) p = join(homedir(), p.slice(2));
  return isAbsolute(p) ? resolve(p) : resolve(cwd, p);
}

/** 解析成真实路径；不存在的那几段按最近的已存在祖先 realpath 后拼回 */
export function realPathLoose(p: string): string {
  let cur = p;
  const rest: string[] = [];
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) break;
    rest.unshift(basename(cur));
    cur = parent;
  }
  let base = cur;
  try {
    base = realpathSync(cur);
  } catch {
    // 读不了就按原样比
  }
  return rest.length > 0 ? join(base, ...rest) : base;
}

export function isInside(target: string, root: string): boolean {
  const rel = relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** 绝对路径是否落在能读的目录里（两边都先解析成真实路径） */
export function isReadable(absolutePath: string, readRoots: readonly string[]): boolean {
  const target = realPathLoose(absolutePath);
  return readRoots.some(root => isInside(target, realPathLoose(root)));
}

export function outsideMessage(raw: string): string {
  return `只能读 wiki 目录里的文件，「${raw}」不在 wiki 目录里。订阅文章和存进主题的原文在库里，请用 check_feeds / browse_topics 读。`;
}

/** 这次调用要不要拦：要拦返回给模型看的原因，放行返回 null */
export function checkToolCall(toolName: string, input: Record<string, unknown>, opts: GuardOptions): string | null {
  const code = Boolean(opts.bashAllowed) && opts.mode === 'chat';
  // 放行的 bash 还要逐条问用户，见 guardExtension
  if (toolName === 'bash' && code) return null;
  if (WORKSPACE_WRITE_TOOLS.includes(toolName) && code && opts.workspace) {
    const raw = typeof input.path === 'string' ? input.path.trim() : '';
    if (raw && isInside(realPathLoose(expandToAbsolute(raw, opts.workspace)), realPathLoose(opts.workspace))) return null;
    return `只能在工作区里写文件，「${raw}」不在工作区（${opts.workspace}）里。wiki 页面用 edit_page 写，不要用 ${toolName} 改。`;
  }
  if (BLOCKED_BUILTIN_TOOLS.includes(toolName)) {
    return `「${toolName}」现在不可用${toolName === 'powershell' ? '' : '（后台任务不能写代码、执行命令）'}。写 wiki 页面用 edit_page，主题、文件与订阅的改动用 manage_topics / manage_files / manage_feeds。`;
  }

  if (FS_READ_TOOLS.includes(toolName)) {
    const raw = typeof input.path === 'string' && input.path.trim() ? input.path : '.';
    return isReadable(expandToAbsolute(raw, opts.cwd), opts.readRoots) ? null : outsideMessage(raw);
  }

  if (opts.mode === 'background') {
    if (BACKGROUND_BLOCKED_TOOLS.includes(toolName)) {
      return `「${toolName}」要花用户的钱，后台任务不能调。需要时在结果里告诉用户，由用户在对话里让助手去做。`;
    }
    const allowed = BACKGROUND_ALLOWED_ACTIONS[toolName];
    if (allowed) {
      const action = String(input.action ?? '').trim().toLowerCase();
      if (!allowed.includes(action)) {
        return `后台任务只能新建内容，不能做「${toolName}${action ? ` ${action}` : ''}」。需要改动已有内容时，在结果里告诉用户，由用户在对话里让助手去改。`;
      }
    }
  }

  return null;
}

export const BASH_DENIED = '用户没有允许执行这条命令。不要换个写法再试，在回复里说明你想做什么、为什么需要它。';

/** 挂到 Pi 上的守门扩展 */
export function guardExtension(opts: GuardOptions): ExtensionFactory {
  return pi => {
    pi.on('tool_call', async event => {
      const input = (event.input ?? {}) as Record<string, unknown>;
      const reason = checkToolCall(event.toolName, input, opts);
      if (reason) return { block: true, reason };
      if (event.toolName === 'bash') {
        const allowed = opts.confirmBash ? await opts.confirmBash(String(input.command ?? '')) : false;
        if (!allowed) return { block: true, reason: BASH_DENIED };
      }
      return undefined;
    });
  };
}
