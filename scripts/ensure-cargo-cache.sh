#!/usr/bin/env bash
# 共享 Rust 编译缓存自愈：仓库根 .cargo/config.toml 缺失时自动补回。
#
# 用法：bash scripts/ensure-cargo-cache.sh <主仓库根绝对路径>
#   由 dev-view.sh（pnpm sw）与 dev-branch.sh（pnpm dev:branch）在启动前调用。
#
# 该文件含机器绝对路径、已 gitignore 不入库，丢了不会有任何提示——只表现为 worktree
# 冷编译、app 启动慢很多（曾因此让新建的 _preview 冷编译 555 个 crate）。
# 已存在则什么都不做，不覆盖可能手改过的内容。见 docs/architecture/build-release.md「本地开发提速」。
set -euo pipefail

ROOT="${1:-}"
if [ -z "$ROOT" ]; then
  echo "用法: bash scripts/ensure-cargo-cache.sh <主仓库根绝对路径>" >&2
  exit 1
fi

# 从 worktree 内部的脚本副本执行时，传进来的会是该 worktree 路径；配置必须落在主仓库根
# （worktree 嵌套其下，cargo 向上查找才能命中），否则会在 worktree 里错误生成一份
case "$ROOT" in
  */.claude/worktrees/*) ROOT="${ROOT%%/.claude/worktrees/*}" ;;
esac

CONFIG="$ROOT/.cargo/config.toml"
[ -e "$CONFIG" ] && exit 0

mkdir -p "$ROOT/.cargo"
cat > "$CONFIG" <<EOF
# 主仓库与所有 worktree（含 _preview）共用一份 Rust 编译缓存，见 docs/architecture/build-release.md「本地开发提速」
# 本文件由 scripts/ensure-cargo-cache.sh 自动生成；含机器绝对路径，已 gitignore 不入库
[build]
target-dir = "$ROOT/src-tauri/target"
EOF
echo "▶ 已补回共享编译缓存配置 .cargo/config.toml（缺失会导致 Rust 冷编译）"
