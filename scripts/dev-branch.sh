#!/usr/bin/env bash
# 一键拉起某分支的 worktree 开发版：建/复用 worktree → 接 node_modules → 起 Tauri dev。
#
# 用法：pnpm dev:branch <分支名>
#   例：pnpm dev:branch canvas-dev
#
# 共享 Rust 编译缓存由仓库根 .cargo/config.toml 自动生效（worktree 嵌套在主仓库下，
# cargo 向上查找命中），所以这里不用再管 target 目录，首次启动即吃现成缓存。
set -euo pipefail

BRANCH="${1:-}"
if [ -z "$BRANCH" ]; then
  echo "用法: pnpm dev:branch <分支名>   例如: pnpm dev:branch canvas-dev" >&2
  exit 1
fi

# 主仓库根 = 本脚本所在目录的上一级
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# worktree 目录名：分支名里的 / 换成 -，统一放到 .claude/worktrees/ 下
SAFE="${BRANCH//\//-}"
WT_DIR="$ROOT/.claude/worktrees/$SAFE"

if [ -d "$WT_DIR" ]; then
  echo "▶ 复用已有 worktree: $WT_DIR"
elif git worktree add "$WT_DIR" "$BRANCH" 2>/dev/null; then
  # 分支已存在（本地或远端，git 自动检出/建跟踪分支）
  echo "▶ 已为现有分支 $BRANCH 新建 worktree: $WT_DIR"
else
  # 分支不存在 → 从当前 HEAD 新建一条同名分支
  echo "▶ 分支 $BRANCH 不存在，从当前 HEAD 新建分支 + worktree: $WT_DIR"
  git worktree add "$WT_DIR" -b "$BRANCH"
fi

# 接 node_modules：软链主仓库的，免在每个 worktree 重复 pnpm install
if [ ! -e "$WT_DIR/node_modules" ]; then
  echo "▶ 软链 node_modules ← 主仓库"
  ln -s "$ROOT/node_modules" "$WT_DIR/node_modules"
fi
# 子包各自的 node_modules（pnpm 按包安装依赖）也要接上，否则 worktree 里跑
# `pnpm --filter @reading/xx exec tsc` 找不到 jieba/keyring 这类子包依赖
for PKG_NM in "$ROOT"/packages/*/node_modules; do
  [ -d "$PKG_NM" ] || continue
  PKG_DIR="$(basename "$(dirname "$PKG_NM")")"
  if [ -d "$WT_DIR/packages/$PKG_DIR" ] && [ ! -e "$WT_DIR/packages/$PKG_DIR/node_modules" ]; then
    echo "▶ 软链 packages/$PKG_DIR/node_modules ← 主仓库"
    ln -s "$PKG_NM" "$WT_DIR/packages/$PKG_DIR/node_modules"
  fi
done

echo "▶ 启动 Tauri dev @ ${SAFE}（共享编译缓存已自动生效）"
cd "$WT_DIR"
exec pnpm tauri dev
