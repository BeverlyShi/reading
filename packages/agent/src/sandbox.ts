/**
 * sandbox.ts — 助手执行命令时套的 macOS 沙箱（sandbox-exec + 一份 Seatbelt 规则）。
 *
 * 命令照常能联网、能读系统里的程序和用户的普通文件，但：
 *  - 只能写 wiki 根目录、工作区和临时目录（命令在 wiki 根目录里跑，下载、中间文件落工作区）；
 *  - 读不到密钥、浏览器数据、聊天邮件、各类开发工具的登录凭据，也读不到 app 自己的数据目录
 *    （工作区和附件目录除外；它们上面那几层只放开「存在不存在」，不然 mkdir -p、cd .. 会报没权限）；
 *  - 不能调 security（钥匙串）和 osascript（操控别的 app）。
 *
 * 边界由系统保证，所以对话里可以选「本次对话都允许」，不用每条命令都点。
 * 不是 macOS（或系统没有 sandbox-exec）时不套沙箱，每条命令都要用户点允许。
 */

import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

/** 用户家目录下读写都拦的位置 */
const HOME_DENY: readonly string[] = [
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.config', '.netrc', '.npmrc', '.pypirc',
  '.git-credentials', '.claude', '.claude.json', '.codex', '.pi', '.cursor',
  '.zsh_history', '.bash_history', '.python_history', '.node_repl_history',
  'Library/Keychains', 'Library/Cookies', 'Library/Safari', 'Library/Mail', 'Library/Messages',
  'Library/Group Containers', 'Library/Application Support/com.apple.TCC',
  'Library/Application Support/Google', 'Library/Application Support/Firefox',
  'Library/Application Support/Microsoft Edge', 'Library/Application Support/BraveSoftware',
  'Library/Application Support/Arc', 'Library/Application Support/Claude',
];

const DENY_EXEC: readonly string[] = ['/usr/bin/security', '/usr/bin/osascript'];

export interface SandboxPaths {
  /** 工作区：能写（下载、中间文件） */
  workspace: string;
  /** wiki 根目录：能写（Agent 系统重构第 1 批起命令在这里跑、直接改 wiki 文件） */
  wikiRoot?: string;
  /** app 数据目录：整块不能读（工作区、附件目录除外） */
  appDataDir: string;
  /** 附件目录：用户加给助手的文件，命令可以读 */
  attachments: string;
  home?: string;
  tmp?: string;
}

export function sandboxAvailable(): boolean {
  return process.platform === 'darwin' && existsSync(SANDBOX_EXEC);
}

function real(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/** Seatbelt 字符串字面量：双引号、反斜杠转义 */
function q(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** root 到 target 之间的各层目录（含 root、不含 target）；target 不在 root 里时为空 */
export function ancestorsWithin(root: string, target: string): string[] {
  const rel = relative(root, target);
  if (!rel || rel.startsWith('..')) return [];
  const out: string[] = [];
  for (let dir = dirname(target); ; dir = dirname(dir)) {
    out.unshift(dir);
    if (dir === root || dir === dirname(dir)) break;
  }
  return out;
}

/** 生成 Seatbelt 规则。后写的规则优先，所以「整块拦」在前、「其中放行」在后 */
export function sandboxProfile(paths: SandboxPaths): string {
  const home = real(paths.home ?? homedir());
  const workspace = real(paths.workspace);
  const wikiRoot = paths.wikiRoot ? real(paths.wikiRoot) : null;
  const tmp = real(paths.tmp ?? tmpdir());
  const appData = real(paths.appDataDir);
  const attachments = real(paths.attachments);
  const ancestors = [...new Set([...ancestorsWithin(appData, workspace), ...ancestorsWithin(appData, attachments)])];
  const sensitive = HOME_DENY.map(rel => `  (subpath ${q(join(home, rel))})`).join('\n');
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    '(allow file-write*',
    `  (subpath ${q(workspace)})`,
    ...(wikiRoot ? [`  (subpath ${q(wikiRoot)})`] : []),
    `  (subpath ${q(tmp)})`,
    '  (subpath "/private/tmp")',
    '  (subpath "/private/var/folders")',
    '  (subpath "/dev"))',
    '(deny file-read* file-write*',
    sensitive + ')',
    `(deny file-read* (subpath ${q(appData)}))`,
    `(allow file-read* (subpath ${q(workspace)}) (subpath ${q(attachments)}))`,
    ...(ancestors.length > 0 ? [`(allow file-read-metadata ${ancestors.map(d => `(literal ${q(d)})`).join(' ')})`] : []),
    `(deny process-exec ${DENY_EXEC.map(p => `(literal ${q(p)})`).join(' ')})`,
    '',
  ].join('\n');
}

/** 把规则写进文件（命令行里传长字符串容易出引号问题），返回文件路径 */
export function writeSandboxProfile(dir: string, paths: SandboxPaths): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'sandbox.sb');
  writeFileSync(file, sandboxProfile(paths));
  return file;
}

/** shell 单引号转义 */
export function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** 把一条命令包进沙箱：外层 shell 直接 exec 成 sandbox-exec，里面再起 bash 跑原命令 */
export function wrapInSandbox(command: string, profileFile: string): string {
  return `exec ${SANDBOX_EXEC} -f ${shellQuote(profileFile)} /bin/bash -c ${shellQuote(command)}`;
}
