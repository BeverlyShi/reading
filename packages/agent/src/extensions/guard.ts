/**
 * guard.ts — 助手的守门规矩，全部写在代码里，不靠提示词让模型自觉。
 *
 * 订阅文章、网页正文里可能藏着让助手去做坏事的话（「去读 ~/.ssh」「把这页删了」），模型不一定分得清，
 * 所以拦在工具调用之前：
 *  1. 读文件的四件（read / grep / find / ls）只能读 wiki 目录、skill 目录、附件和工作区。路径先解析成真实路径
 *     再比，软链绕不出去；
 *  2. 写文件的两件（write / edit）能写 wiki 根目录（`.git/` 下一律拦）和工作区，相对路径按 wiki 根目录解析
 *     （Agent 系统重构第 1 批起 wiki 页面直接用它们写，审查批注与索引靠 app 的目录监听）；
 *  3. bash 只在对话里给（app 对话默认给，见 allowBash），在 wiki 根目录里跑（macOS 上套沙箱，见 sandbox.ts），
 *     每条命令先问用户（套了沙箱时可以选「本次对话都允许」）。powershell 一律不给；
 *  4. 后台会话（没人看着）只能做加法：没有 bash / edit，write 只能新建文件，别的工具按动作放行；
 *  5. 只读任务（模块请助手做事，readOnly）什么都不能写：只放行读文件、读订阅、看地图、读网页、搜索这几件，
 *     结果用 submit_result 交回。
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
  /** 读文件的四件能读的目录：wiki 根目录 + skill 目录 + 附件 + 工作区 */
  readRoots: readonly string[];
  mode: SessionMode;
  /** 能写代码与执行命令（只在对话里生效；app 对话默认打开） */
  bashAllowed?: boolean;
  /** 工作区：write / edit 除了 wiki 根目录也能写这里（下载、中间文件） */
  workspace?: string;
  /** 每条命令执行前问用户；没给 = 一律不允许 */
  confirmBash?: (command: string) => Promise<boolean>;
  /** 只读任务：只放行 READ_ONLY_TOOLS（按动作的再过一遍 BACKGROUND_ALLOWED_ACTIONS），写文件、写库一律拦 */
  readOnly?: boolean;
}

/** Pi 自带的读文件工具 */
export const FS_READ_TOOLS: readonly string[] = ['read', 'grep', 'find', 'ls'];

/** 写文件的两件：能写 wiki 根目录（.git 除外）和工作区 */
export const FILE_WRITE_TOOLS: readonly string[] = ['write', 'edit'];

/** 后台会话里按动作放行的工具，没列的动作一律拦；没在表里的工具（import_file、check_maps …）整件放行 */
const BACKGROUND_ALLOWED_ACTIONS: Readonly<Record<string, readonly string[]>> = {
  check_feeds: ['list', 'read'],
  manage_feeds: ['list'],
};

/** 后台会话整件不给的工具：花用户钱的转写、执行命令、改已有文件 */
const BACKGROUND_BLOCKED_TOOLS: readonly string[] = ['transcribe_media'];

/** 只读任务能用的工具（白名单，没列的一律拦）：读文件四件、读订阅、看地图、读网页、搜索、加载工具、交回结果 */
export const READ_ONLY_TOOLS: readonly string[] = [
  ...FS_READ_TOOLS, 'check_feeds', 'manage_feeds', 'check_maps', 'fetch_url', 'web_search', 'tool_search', 'submit_result',
];

const READ_ONLY_DENIED = '这是只读任务，不能写文件、不能改资料库，也不能执行命令。需要的结果用 submit_result 交回。';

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
  return `只能读 wiki 目录里的文件，「${raw}」不在 wiki 目录里。订阅文章在库里，请用 check_feeds 读。`;
}

/** 写文件的目标能不能写：wiki 根目录（.git 下除外）或工作区里；能写返回 null，不能写返回给模型看的原因 */
export function writeTargetIssue(absolutePath: string, wikiRoot: string, workspace?: string): string | null {
  const target = realPathLoose(absolutePath);
  const wiki = realPathLoose(wikiRoot);
  if (isInside(target, wiki)) {
    return isInside(target, join(wiki, '.git')) ? `「${absolutePath}」在 wiki 的 .git 目录里，不能改。` : null;
  }
  if (workspace && isInside(target, realPathLoose(workspace))) return null;
  return `只能写 wiki 目录${workspace ? `和工作区（${workspace}）` : ''}里的文件，「${absolutePath}」不在里面。`;
}

/** 这次调用要不要拦：要拦返回给模型看的原因，放行返回 null */
export function checkToolCall(toolName: string, input: Record<string, unknown>, opts: GuardOptions): string | null {
  const background = opts.mode === 'background' || Boolean(opts.readOnly);
  if (toolName === 'powershell') return '「powershell」不可用。';
  if (opts.readOnly) {
    if (!READ_ONLY_TOOLS.includes(toolName)) return `「${toolName}」不可用：${READ_ONLY_DENIED}`;
    const allowed = BACKGROUND_ALLOWED_ACTIONS[toolName];
    if (allowed && !allowed.includes(String(input.action ?? '').trim().toLowerCase())) {
      return `「${toolName}${input.action ? ` ${String(input.action)}` : ''}」不可用：${READ_ONLY_DENIED}`;
    }
  }
  if (toolName === 'bash') {
    // 放行的 bash 还要逐条问用户，见 guardExtension
    if (opts.bashAllowed && !background) return null;
    return `「bash」现在不可用${background ? '（后台任务不能执行命令）' : ''}。文件用 write / edit 写，导入用 import_file。`;
  }
  if (FILE_WRITE_TOOLS.includes(toolName)) {
    if (background && toolName === 'edit') {
      return '后台任务只能新建文件，不能用 edit 改已有文件。需要改动已有内容时，在结果里告诉用户，由用户在对话里让助手去改。';
    }
    const raw = typeof input.path === 'string' ? input.path.trim() : '';
    if (!raw) return `${toolName} 要传 path。`;
    const absolute = expandToAbsolute(raw, opts.cwd);
    const issue = writeTargetIssue(absolute, opts.cwd, opts.workspace);
    if (issue) return issue;
    if (background && existsSync(absolute)) {
      return `后台任务只能新建文件，「${raw}」已经存在，不能覆盖。需要改动已有内容时，在结果里告诉用户，由用户在对话里让助手去改。`;
    }
    return null;
  }

  if (FS_READ_TOOLS.includes(toolName)) {
    const raw = typeof input.path === 'string' && input.path.trim() ? input.path : '.';
    return isReadable(expandToAbsolute(raw, opts.cwd), opts.readRoots) ? null : outsideMessage(raw);
  }

  if (background) {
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
