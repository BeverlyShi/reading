/**
 * preview.ts — 预览 app 内的分支切换器（原 src-tauri/src/preview.rs，只在开发版注册）。
 *
 * 常驻预览 app 以 detached HEAD 跑在 .claude/worktrees/_preview 里；界面能读这份检出的本地分支和
 * HEAD 状态，并发起 git checkout --detach <分支>。写操作只在 _preview 检出里放行，防止误切主仓库。
 *
 * 切完返回 rustChanged：主进程代码（packages/desktop、packages/core）有没有变——变了要重启壳才生效
 * （字段名沿用 Tauri 版，界面不用改）。
 */

import { execFile } from 'node:child_process';
import path from 'node:path';
import { tr } from '@reading/core/uiLang';
import { registerCommand } from './commands';

function runGit(args: string[], cwd: string): Promise<{ code: number; out: string; err: string }> {
  return new Promise(resolve => {
    execFile('git', args, { cwd }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0;
      resolve({ code, out: String(stdout).trim(), err: String(stderr).trim() });
    });
  });
}

async function git(args: string[], cwd: string): Promise<string> {
  const r = await runGit(args, cwd);
  if (r.code !== 0) throw new Error(r.err || tr(`git ${args.join(' ')} 失败`, `git ${args.join(' ')} failed`));
  return r.out;
}

/** 主进程所在检出的根目录（dist/main.cjs 在 packages/desktop/dist 下） */
async function toplevel(): Promise<string> {
  return git(['rev-parse', '--show-toplevel'], path.resolve(__dirname, '..'));
}

function isPreviewEnv(top: string): boolean {
  return top.replace(/\\/g, '/').endsWith('.claude/worktrees/_preview');
}

function validBranch(name: string): boolean {
  return !!name && !name.startsWith('-') && /^[A-Za-z0-9._/-]+$/.test(name);
}

export function registerPreviewCommands(): void {
  registerCommand('preview_git_state', async () => {
    const top = await toplevel();
    const headSha = await git(['rev-parse', '--short', 'HEAD'], top);
    const headFull = await git(['rev-parse', 'HEAD'], top);
    const dirty = (await git(['status', '--porcelain'], top)) !== '';
    const raw = await git(
      [
        'for-each-ref',
        'refs/heads',
        '--sort=-committerdate',
        '--format=%(refname:short)\x1f%(objectname)\x1f%(objectname:short)\x1f%(committerdate:unix)\x1f%(subject)',
      ],
      top,
    );
    let mainMatch: string | null = null;
    let anyMatch: string | null = null;
    const branches = raw
      .split('\n')
      .filter(Boolean)
      .map(line => {
        const [name = '', full = '', sha = '', at = '0', subject = ''] = line.split('\x1f');
        if (full === headFull) {
          if (name === 'main') mainMatch = name;
          else anyMatch ??= name;
        }
        return { name, sha, subject, committedAt: Number(at) || 0 };
      });
    return { isPreview: isPreviewEnv(top), headSha, currentBranch: mainMatch ?? anyMatch, dirty, branches };
  });

  registerCommand('preview_switch', async a => {
    const branch = String(a.branch ?? '');
    const top = await toplevel();
    if (!isPreviewEnv(top)) throw new Error(tr('当前不是预览 worktree，禁止切换', 'Not in the preview worktree; switching is not allowed'));
    if (!validBranch(branch)) throw new Error(tr(`非法分支名: ${branch}`, `Invalid branch name: ${branch}`));
    const status = await git(['status', '--porcelain'], top);
    if (status) {
      const preview = status.split('\n').slice(0, 5).join('\n');
      throw new Error(
        tr(
          `_preview 有未提交改动，请先去终端处理后再切换：\n${preview}`,
          `_preview has uncommitted changes. Resolve them in a terminal before switching:\n${preview}`,
        ),
      );
    }
    if ((await runGit(['show-ref', '--verify', '-q', `refs/heads/${branch}`], top)).code !== 0) {
      throw new Error(tr(`分支不存在: ${branch}`, `Branch not found: ${branch}`));
    }
    const oldSha = await git(['rev-parse', 'HEAD'], top);
    await git(['checkout', '--detach', branch], top);
    const newFull = await git(['rev-parse', 'HEAD'], top);
    const newSha = await git(['rev-parse', '--short', 'HEAD'], top);
    const diff = await runGit(['diff', '--quiet', oldSha, newFull, '--', 'packages/desktop/', 'packages/core/'], top);
    if (diff.code !== 0 && diff.code !== 1) {
      throw new Error(tr('检测主进程代码是否变更失败', 'Failed to check whether the main-process code changed'));
    }
    return { rustChanged: diff.code === 1, newSha };
  });
}
