//! preview.rs — 预览 app 内分支切换器（仅用于 `.claude/worktrees/_preview` 常驻窗口）。
//!
//! 常驻预览 app 以 detached HEAD 跑在 `_preview` worktree 里；本模块让前端能读取该
//! worktree 的本地分支列表 + HEAD 状态，并发起 `git checkout --detach <branch>` 切换。
//! 所有写操作都被「是否运行在 _preview worktree」的路径守卫挡住，防止在主仓库跑
//! `pnpm tauri dev` 时误切主仓库工作区。

use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;

/// 单条本地分支信息。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BranchInfo {
    pub name: String,
    pub sha: String,
    pub subject: String,
    pub committed_at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewGitState {
    pub is_preview: bool,
    pub head_sha: String,
    pub current_branch: Option<String>,
    pub dirty: bool,
    pub branches: Vec<BranchInfo>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchResult {
    pub rust_changed: bool,
    pub new_sha: String,
}

/// 跑一条 git 命令，成功返回 trim 后的 stdout；失败把 stderr 塞进 Err。
fn run_git(args: &[&str], cwd: &Path) -> Result<String, String> {
    let output = Command::new("git")
        .args(args)
        .current_dir(cwd)
        .output()
        .map_err(|e| tr!("git 调用失败: {e}", "Failed to run git: {e}"))?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            tr!("git {} 失败", "git {} failed", args.join(" "))
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
}

/// 运行时解析当前进程所在的 git 工作树根目录。
fn worktree_toplevel() -> Result<PathBuf, String> {
    let cwd = std::env::current_dir().map_err(|e| tr!("读取当前目录失败: {e}", "Failed to read current directory: {e}"))?;
    let toplevel = run_git(&["rev-parse", "--show-toplevel"], &cwd)?;
    Ok(PathBuf::from(toplevel))
}

/// 安全守卫：仅 `.claude/worktrees/_preview` worktree 允许切换操作。
fn is_preview_env(toplevel: &Path) -> bool {
    toplevel.ends_with(".claude/worktrees/_preview")
}

/// 分支名基本校验：只允许 `[A-Za-z0-9._/-]`，防止拼进命令参数时被当作 flag 或注入。
fn is_valid_branch_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '/' | '-'))
}

#[tauri::command]
pub fn preview_git_state() -> Result<PreviewGitState, String> {
    let toplevel = worktree_toplevel()?;
    let is_preview = is_preview_env(&toplevel);

    let head_sha = run_git(&["rev-parse", "--short", "HEAD"], &toplevel)?;
    let head_full = run_git(&["rev-parse", "HEAD"], &toplevel)?;
    let dirty = !run_git(&["status", "--porcelain"], &toplevel)?.is_empty();

    let branches_raw = run_git(
        &[
            "for-each-ref",
            "refs/heads",
            "--sort=-committerdate",
            "--format=%(refname:short)\x1f%(objectname)\x1f%(objectname:short)\x1f%(committerdate:unix)\x1f%(subject)",
        ],
        &toplevel,
    )?;

    let mut branches = Vec::new();
    let mut main_match: Option<String> = None;
    let mut any_match: Option<String> = None;
    for line in branches_raw.lines() {
        let mut parts = line.splitn(5, '\u{1f}');
        let name = parts.next().unwrap_or_default().to_string();
        let full_sha = parts.next().unwrap_or_default();
        let short_sha = parts.next().unwrap_or_default().to_string();
        let committed_at = parts.next().unwrap_or("0").parse::<i64>().unwrap_or(0);
        let subject = parts.next().unwrap_or_default().to_string();

        if full_sha == head_full {
            if name == "main" {
                main_match = Some(name.clone());
            } else if any_match.is_none() {
                any_match = Some(name.clone());
            }
        }
        branches.push(BranchInfo { name, sha: short_sha, subject, committed_at });
    }
    let current_branch = main_match.or(any_match);

    Ok(PreviewGitState { is_preview, head_sha, current_branch, dirty, branches })
}

#[tauri::command]
pub fn preview_switch(branch: String) -> Result<SwitchResult, String> {
    let toplevel = worktree_toplevel()?;
    if !is_preview_env(&toplevel) {
        return Err(tr!("当前不是预览 worktree，禁止切换", "Not in the preview worktree; switching is not allowed"));
    }
    if !is_valid_branch_name(&branch) {
        return Err(tr!("非法分支名: {branch}", "Invalid branch name: {branch}"));
    }

    let status = run_git(&["status", "--porcelain"], &toplevel)?;
    if !status.is_empty() {
        let preview = status.lines().take(5).collect::<Vec<_>>().join("\n");
        return Err(tr!(
            "_preview 有未提交改动，请先去终端处理后再切换：\n{preview}",
            "_preview has uncommitted changes. Resolve them in a terminal before switching:\n{preview}"
        ));
    }

    let ref_name = format!("refs/heads/{branch}");
    let exists = Command::new("git")
        .args(["show-ref", "--verify", "-q", &ref_name])
        .current_dir(&toplevel)
        .status()
        .map_err(|e| tr!("git 调用失败: {e}", "Failed to run git: {e}"))?
        .success();
    if !exists {
        return Err(tr!("分支不存在: {branch}", "Branch not found: {branch}"));
    }

    let old_sha = run_git(&["rev-parse", "HEAD"], &toplevel)?;
    run_git(&["checkout", "--detach", &branch], &toplevel)?;
    let new_sha_full = run_git(&["rev-parse", "HEAD"], &toplevel)?;
    let new_sha = run_git(&["rev-parse", "--short", "HEAD"], &toplevel)?;

    let diff_status = Command::new("git")
        .args(["diff", "--quiet", &old_sha, &new_sha_full, "--", "src-tauri/"])
        .current_dir(&toplevel)
        .status()
        .map_err(|e| tr!("git diff 调用失败: {e}", "Failed to run git diff: {e}"))?;
    let rust_changed = match diff_status.code() {
        Some(0) => false,
        Some(1) => true,
        _ => return Err(tr!("检测 src-tauri/ 是否变更失败", "Failed to check whether src-tauri/ changed")),
    };

    Ok(SwitchResult { rust_changed, new_sha })
}
