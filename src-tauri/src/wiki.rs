//! wiki.rs — wiki 区域的磁盘端（wiki 区域 · 批 1）
//!
//! 用户自选一个磁盘目录当 wiki 根（真实 markdown 文件 + git），本模块负责这个目录的
//! 播种、列树、读写与自动提交。前端只拿 rel 路径说话，绝对路径的拼装与校验全在这里。
//!
//! 走 Rust 而不是前端 plugin-fs：wiki 根是用户运行时任选的任意目录，plugin-fs 的
//! capability scope 是编译期静态白名单，覆不住「任意目录」这条需求。
//!
//! git 是尽力而为的历史层：没装 git、目录不让 init、用户没配身份，一律静默降级成
//! 「只写文件不留历史」——保存内容永远不能因为 git 失败而失败。

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::process::Command;

use serde::Serialize;

/// 树里的一行：目录或 .md 文件。rel_path 一律用 `/` 分隔，前端拿它当 key 与路由参数。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiEntry {
    pub rel_path: String,
    pub name: String,
    pub is_dir: bool,
}

/// 骨架里的四个固定页与四个分类目录（播种幂等：已存在的一概不覆盖）。
/// CLAUDE.md 是这个 wiki 的规范层，写给未来操作该目录的 agent 看。
const SEED_FILES: &[(&str, &str)] = &[
    ("overview.md", SEED_OVERVIEW),
    ("index.md", SEED_INDEX),
    ("log.md", SEED_LOG),
    ("CLAUDE.md", SEED_CLAUDE),
];
const SEED_DIRS: &[&str] = &["concepts", "entities", "sources", "analyses"];

const SEED_OVERVIEW: &str = r##"# Overview

（这里是整个知识库的综合概览，由 AI 在收录素材后维护。尚无内容。）
"##;

const SEED_INDEX: &str = r##"# Index

按类别组织的内容目录。每个页面一行：链接 + 单行摘要。

## Concepts

## Entities

## Sources

## Analyses
"##;

const SEED_LOG: &str = r##"# Log

仅追加的操作日志。格式：`## [YYYY-MM-DD] 操作类型 | 标题`，不得修改或删除已有条目。
"##;

const SEED_CLAUDE: &str = r##"# Wiki 维护规范

本目录是一个由 AI 增量维护、由人审查的知识库（LLM Wiki 模式）。你（agent）是 wiki 的主要写作者，用户是审稿人。

## 三层架构

1. **原始素材（raw）**：存放在阅读 app 中，不在本目录。你只读，永不修改。
2. **Wiki 层（本目录）**：由你创建和维护的 markdown 文件。
3. **规范层（本文件）**：定义结构与工作流，人机共同演化；修改本文件须经用户同意。

## 目录约定

- `overview.md` — 全库综合概览
- `index.md` — 内容导向目录：按类别组织，每页一行「链接 + 单行摘要」，每次增删页面必须同步更新
- `log.md` — 时间导向日志：仅追加，格式 `## [YYYY-MM-DD] 操作类型 | 标题`，永不修改已有条目
- `concepts/` — 概念页，一个概念一页
- `entities/` — 实体页（人、组织、产品、事件），一个实体一页
- `sources/` — 素材摘要页，每份收录的原始素材一页
- `analyses/` — 对比、综合、问答归档页

文件名用小写短横线命名（如 `attention-mechanism.md`）。页面之间用相对路径 markdown 链接互连；交叉链接与内容同等重要。

## 收录工作流（单份素材）

1. 通读素材，在 `sources/` 下写一页摘要（含来源信息）。
2. 创建或更新相关的 concepts/entities 页；创建前先检索是否已有近似页面，**宁可更新旧页，不建重复页**。
3. 更新 `index.md` 相应类别。
4. 在 `log.md` 追加一条记录。
5. 素材间矛盾不要静默取舍：在相关页面中明确标出矛盾及各自来源。

## 铁律

- 永不修改原始素材。
- 用户手工编辑过的内容是修正，重新生成时不得静默还原；若新素材与用户修正冲突，标注出来交用户裁决。
- 不确定的推断必须标注来源；无来源的论断不写。
- 不复制易变的状态值（日期、计数、版本号）作为事实陈述，指向来源。
"##;

/// 列树深度上限：wiki 只有「根 + 分类目录 + 少量子层」的形状，兜住误选到家目录时的失控递归。
const MAX_DEPTH: usize = 8;

// ── 路径安全 ──────────────────────────────────────────────────────────────

/// rel 的形状校验：非空、非绝对路径、每一段都是普通名字（`..`、`.`、盘符一概拒绝）。
/// 前端 validateWikiRel 与此保持同一份口径。
fn check_rel_shape(rel: &str) -> Result<(), String> {
    if rel.trim().is_empty() {
        return Err("wiki 路径为空".into());
    }
    let p = Path::new(rel);
    if p.is_absolute() || rel.starts_with('/') || rel.starts_with('\\') {
        return Err("wiki 路径不能是绝对路径".into());
    }
    for comp in p.components() {
        match comp {
            Component::Normal(s) if !s.is_empty() => {}
            _ => return Err("wiki 路径非法".into()),
        }
    }
    Ok(())
}

/// 根目录规范化：必须已存在（用户经 dialog 选的目录），软链一并解开。
fn canonical_root(root: &str) -> Result<PathBuf, String> {
    if root.trim().is_empty() {
        return Err("wiki 根目录未配置".into());
    }
    fs::canonicalize(root).map_err(|e| format!("读取 wiki 根目录失败: {e}"))
}

/// rel → 绝对路径，并保证落点确实在 root 之下（父目录 canonical 后比对，挡住软链外逃）。
/// `require_md` 为真时只放行 .md（读写只允许 markdown）。目标文件可以不存在，但父目录必须存在。
fn safe_join(root: &str, rel: &str, require_md: bool) -> Result<PathBuf, String> {
    check_rel_shape(rel)?;
    if require_md && !rel.to_ascii_lowercase().ends_with(".md") {
        return Err("wiki 只支持 .md 文件".into());
    }
    let root_c = canonical_root(root)?;
    let target = root_c.join(rel);
    let parent = target.parent().ok_or_else(|| "wiki 路径非法".to_string())?;
    let parent_c = fs::canonicalize(parent).map_err(|e| format!("目录不存在: {e}"))?;
    if !parent_c.starts_with(&root_c) {
        return Err("wiki 路径越界".into());
    }
    let name = target
        .file_name()
        .ok_or_else(|| "wiki 路径非法".to_string())?;
    let resolved = parent_c.join(name);
    // 目标自身是软链时，解开后同样必须在根之下
    if resolved.exists() {
        let self_c = fs::canonicalize(&resolved).map_err(|e| format!("读取失败: {e}"))?;
        if !self_c.starts_with(&root_c) {
            return Err("wiki 路径越界".into());
        }
    }
    Ok(resolved)
}

// ── git（尽力而为，失败只打日志）────────────────────────────────────────────

fn run_git(root: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .args(args)
        .current_dir(root)
        .output()
        .map_err(|e| format!("git 调用失败: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("git {} 失败", args.join(" "))
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// 提交一次当前工作区。无 .git 先 init；用户没配 git 身份时用 `-c` 兜底身份，
/// 免得 commit 因为 "Please tell me who you are" 直接失败。
/// 全程静默降级：没有可提交内容（空提交）也走这一条，不是错误。
fn git_commit(root: &Path, message: &str) {
    if !root.join(".git").exists() {
        if let Err(e) = run_git(root, &["init"]) {
            eprintln!("[wiki] git init 跳过: {e}");
            return;
        }
    }
    if let Err(e) = run_git(root, &["add", "-A"]) {
        eprintln!("[wiki] git add 跳过: {e}");
        return;
    }
    if let Err(e) = run_git(
        root,
        &[
            "-c",
            "user.name=wiki",
            "-c",
            "user.email=wiki@local",
            "commit",
            "-m",
            message,
        ],
    ) {
        eprintln!("[wiki] git commit 跳过: {e}");
    }
}

// ── 命令 ──────────────────────────────────────────────────────────────────

/// 幂等播种骨架：缺什么补什么，已存在的文件一个字节都不动。末尾提交一次。
#[tauri::command]
pub fn wiki_seed(root: String) -> Result<(), String> {
    let root_c = canonical_root(&root)?;
    for (name, body) in SEED_FILES {
        let path = root_c.join(name);
        if !path.exists() {
            fs::write(&path, body).map_err(|e| format!("写入 {name} 失败: {e}"))?;
        }
    }
    for dir in SEED_DIRS {
        let path = root_c.join(dir);
        fs::create_dir_all(&path).map_err(|e| format!("创建 {dir} 失败: {e}"))?;
        // 空目录进不了 git，各放一枚 .gitkeep（列树时跳过）
        let keep = path.join(".gitkeep");
        if !keep.exists() {
            fs::write(&keep, "").map_err(|e| format!("创建 {dir}/.gitkeep 失败: {e}"))?;
        }
    }
    git_commit(&root_c, "wiki: 初始化知识库骨架");
    Ok(())
}

/// 递归列出 root 下的目录与 .md 文件。`.git`、`.gitkeep` 及一切隐藏项跳过；
/// 单个子目录读失败不打断整棵树（权限问题不该让整个侧栏空掉）。
#[tauri::command]
pub fn wiki_list_tree(root: String) -> Result<Vec<WikiEntry>, String> {
    let root_c = canonical_root(&root)?;
    let mut out = Vec::new();
    walk(&root_c, "", 0, &mut out);
    Ok(out)
}

fn walk(dir: &Path, prefix: &str, depth: usize, out: &mut Vec<WikiEntry>) {
    if depth >= MAX_DEPTH {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let rel_path = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        if is_dir {
            out.push(WikiEntry { rel_path: rel_path.clone(), name, is_dir: true });
            walk(&entry.path(), &rel_path, depth + 1, out);
        } else if name.to_ascii_lowercase().ends_with(".md") {
            out.push(WikiEntry { rel_path, name, is_dir: false });
        }
    }
}

#[tauri::command]
pub fn wiki_read_file(root: String, rel: String) -> Result<String, String> {
    let path = safe_join(&root, &rel, true)?;
    fs::read_to_string(&path).map_err(|e| format!("读取 {rel} 失败: {e}"))
}

/// 写入并提交一次。git 失败不影响写入结果（见 git_commit）。
#[tauri::command]
pub fn wiki_write_file(root: String, rel: String, content: String) -> Result<(), String> {
    let path = safe_join(&root, &rel, true)?;
    fs::write(&path, content).map_err(|e| format!("写入 {rel} 失败: {e}"))?;
    let root_c = canonical_root(&root)?;
    git_commit(&root_c, &format!("wiki: 更新 {rel}"));
    Ok(())
}

/// 新建页面：父目录须已存在（safe_join 保证），重名直接报错，不覆盖既有内容。
#[tauri::command]
pub fn wiki_create_file(root: String, rel: String, content: String) -> Result<(), String> {
    let path = safe_join(&root, &rel, true)?;
    if path.exists() {
        return Err(format!("{rel} 已存在"));
    }
    fs::write(&path, content).map_err(|e| format!("新建 {rel} 失败: {e}"))?;
    let root_c = canonical_root(&root)?;
    git_commit(&root_c, &format!("wiki: 新建 {rel}"));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wiki-test-{}", std::process::id()));
        fs::create_dir_all(dir.join("concepts")).unwrap();
        dir
    }

    #[test]
    fn rejects_parent_traversal_and_absolute() {
        assert!(check_rel_shape("../x.md").is_err());
        assert!(check_rel_shape("concepts/../../x.md").is_err());
        assert!(check_rel_shape("/etc/passwd.md").is_err());
        assert!(check_rel_shape("./x.md").is_err());
        assert!(check_rel_shape("").is_err());
        assert!(check_rel_shape("concepts/a.md").is_ok());
    }

    #[test]
    fn safe_join_requires_md_and_stays_in_root() {
        let root = tmp_root();
        let r = root.to_string_lossy().to_string();
        assert!(safe_join(&r, "notes.txt", true).is_err());
        assert!(safe_join(&r, "../escape.md", true).is_err());
        let ok = safe_join(&r, "concepts/a.md", true).unwrap();
        assert!(ok.starts_with(fs::canonicalize(&root).unwrap()));
        let _ = fs::remove_dir_all(&root);
    }
}
