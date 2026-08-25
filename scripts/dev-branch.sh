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
# `pnpm --filter @reading/xx exec tsc` 找不到 jieba/keyring 这类子包依赖。
# 注意不能整目录软链：主仓库里 @reading/core 是相对软链（../../../core），
# 整目录软链后它会按主仓库的物理位置解析回 main 检出的 core，worktree 里
# core 新增的导出 tsc 就看不到（vite/vitest 有别名兜底，tsc 没有）。
# 所以逐项软链，其中 @reading/* 指回本 worktree 自己的 packages/<名>。
for PKG_NM in "$ROOT"/packages/*/node_modules; do
  [ -d "$PKG_NM" ] || continue
  PKG_DIR="$(basename "$(dirname "$PKG_NM")")"
  [ -d "$WT_DIR/packages/$PKG_DIR" ] || continue
  WT_NM="$WT_DIR/packages/$PKG_DIR/node_modules"

  if [ -L "$WT_NM" ]; then
    rm "$WT_NM" # 旧版脚本留下的整目录软链 → 升级为逐项软链
  elif [ -d "$WT_NM" ]; then
    if [ -f "$WT_NM/.dev-branch-linked" ]; then
      rm -rf "$WT_NM" # 上次逐项软链的产物 → 重建，吃到主仓库后来新增的依赖
    else
      continue # worktree 里真实 pnpm install 过的目录，不碰
    fi
  fi

  echo "▶ 逐项软链 packages/$PKG_DIR/node_modules ← 主仓库（@reading/* 指向本 worktree）"
  mkdir -p "$WT_NM"
  touch "$WT_NM/.dev-branch-linked"
  for ENTRY in "$PKG_NM"/.bin "$PKG_NM"/*; do
    { [ -e "$ENTRY" ] || [ -L "$ENTRY" ]; } || continue
    NAME="$(basename "$ENTRY")"
    if [ "$NAME" = "@reading" ]; then
      mkdir -p "$WT_NM/@reading"
      for SUB in "$ENTRY"/*; do
        { [ -e "$SUB" ] || [ -L "$SUB" ]; } || continue
        SUBNAME="$(basename "$SUB")"
        if [ -d "$WT_DIR/packages/$SUBNAME" ]; then
          ln -s "$WT_DIR/packages/$SUBNAME" "$WT_NM/@reading/$SUBNAME"
        else
          ln -s "$SUB" "$WT_NM/@reading/$SUBNAME"
        fi
      done
    else
      ln -s "$ENTRY" "$WT_NM/$NAME"
    fi
  done
done

echo "▶ 启动 Tauri dev @ ${SAFE}（共享编译缓存已自动生效）"
cd "$WT_DIR"
exec pnpm tauri dev
