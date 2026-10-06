#!/usr/bin/env bash
# 常驻预览：固定一个 _preview worktree 跑 Tauri dev，app 窗口一直开着；
# 之后 pnpm sw <分支> 只切换代码，Vite HMR 自动刷新界面，不重启 app。
# （src-tauri 有改动时 tauri dev 会自动重编译并重启窗口，稍慢但同样无需手动操作）
#
# 用法：pnpm sw <分支名>   例：pnpm sw canvas-dev
#（曾叫 pnpm run view：pre+view 撞名 preview 脚本被当作 pre 钩子劫持挂起，故改名，见 .npmrc）
#
# 注意事项：
# - 预览 app 独占 1420 端口，跑着它时别再在别处 pnpm tauri dev
# - node_modules 软链主仓库共享，分支依赖不一致时脚本会提醒（去主仓库 pnpm install）
# - 各分支共用同一个开发数据库：从迁移版本高的分支切回低版本分支，schema 不会回退
# - 界面里的 VITE_GIT_BRANCH 是 dev server 启动时取的，常驻期间切分支不会更新
set -euo pipefail

BRANCH="${1:-}"
if [ -z "$BRANCH" ]; then
  echo "用法: pnpm sw <分支名>   例如: pnpm sw canvas-dev" >&2
  exit 1
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# 防嵌套：从 worktree 内部的脚本副本执行时，ROOT 会定位到该 worktree，进而在它内部
# 再建一个假 _preview——真预览 app 毫无感知，切了个寂寞（2026-07-28 实际发生过三处）。
case "$ROOT" in
  */.claude/worktrees/*)
    echo "✗ 检测到从 worktree 内部执行（ROOT=$ROOT）" >&2
    echo "  请从主仓库根目录执行：cd \"${ROOT%%/.claude/worktrees/*}\" && pnpm sw $BRANCH" >&2
    exit 1
    ;;
esac

# 共享 Rust 编译缓存配置缺失时补回，免得 _preview 冷编译
bash "$ROOT/scripts/ensure-cargo-cache.sh" "$ROOT"

WT_DIR="$ROOT/.claude/worktrees/_preview"

# 固定的预览 worktree：detached HEAD，不占用任何分支
if [ ! -d "$WT_DIR" ]; then
  echo "▶ 新建预览 worktree: $WT_DIR"
  git -C "$ROOT" worktree add --detach "$WT_DIR"
fi
if [ ! -e "$WT_DIR/node_modules" ]; then
  ln -s "$ROOT/node_modules" "$WT_DIR/node_modules"
fi

# .env 软链主仓库：预览 app 是真的要跑起来的，缺 VITE_* 会让检索管线在入口抛异常降级成
# 0 命中——症状是 agent 检索全空，看起来像逻辑坏了，实际只是环境缺配置（2026-08-09 迁移
# 重建 _preview 后实际发生过）。用软链而非复制，主仓库改了 .env 这里跟着变。
# 注意：只给 _preview 补，开发用的 worktree（dev-branch.sh）刻意不给——那里没 .env 才能
# 让 pnpm test 约等于跑 CI，见 CLAUDE.md「测试必须自足」。
if [ -f "$ROOT/.env" ] && [ ! -e "$WT_DIR/.env" ]; then
  ln -s "$ROOT/.env" "$WT_DIR/.env"
fi

# 切到目标分支顶端（detach 方式，分支被主仓库/其他 worktree 占用也不冲突）
if git -C "$ROOT" show-ref --verify -q "refs/heads/$BRANCH"; then
  git -C "$WT_DIR" checkout --detach "$BRANCH"
elif git -C "$ROOT" show-ref --verify -q "refs/remotes/origin/$BRANCH"; then
  git -C "$WT_DIR" checkout --detach "origin/$BRANCH"
else
  echo "✗ 找不到分支 $BRANCH（本地和 origin 都没有）" >&2
  exit 1
fi

# 子包各自的 node_modules（pnpm 按包安装依赖）也要接上——DSH 的 reading MCP
# 直接跑 _preview/packages/mcp 的源码，缺包级依赖会起不来。做法与 dev-branch.sh
# 相同：不能整目录软链（@reading/core 会解析回主仓库的 core，源码配错对；scope
# 真实目录整链还会被写穿，见 PR#604），逐项软链且 @reading/* 指回本 worktree。
# 放在 checkout 之后跑，每次 sw 按目标分支现有的包重建。
for PKG_NM in "$ROOT"/packages/*/node_modules; do
  [ -d "$PKG_NM" ] || continue
  PKG_DIR="$(basename "$(dirname "$PKG_NM")")"
  [ -d "$WT_DIR/packages/$PKG_DIR" ] || continue
  WT_NM="$WT_DIR/packages/$PKG_DIR/node_modules"

  if [ -L "$WT_NM" ]; then
    rm "$WT_NM" # 整目录软链 → 升级为逐项软链
  elif [ -d "$WT_NM" ]; then
    if [ -f "$WT_NM/.dev-branch-linked" ]; then
      rm -rf "$WT_NM" # 上次逐项软链的产物 → 重建，吃到主仓库后来新增的依赖
    else
      continue # 真实 pnpm install 过的目录，不碰
    fi
  fi

  echo "▶ 逐项软链 packages/$PKG_DIR/node_modules ← 主仓库（@reading/* 指向本 worktree）"
  mkdir -p "$WT_NM"
  touch "$WT_NM/.dev-branch-linked"
  for ENTRY in "$PKG_NM"/.bin "$PKG_NM"/*; do
    { [ -e "$ENTRY" ] || [ -L "$ENTRY" ]; } || continue
    NAME="$(basename "$ENTRY")"
    if [ ! -L "$ENTRY" ] && [ -d "$ENTRY" ] && [ "${NAME#@}" != "$NAME" ]; then
      mkdir -p "$WT_NM/$NAME"
      for SUB in "$ENTRY"/*; do
        { [ -e "$SUB" ] || [ -L "$SUB" ]; } || continue
        SUBNAME="$(basename "$SUB")"
        if [ "$NAME" = "@reading" ] && [ -d "$WT_DIR/packages/$SUBNAME" ]; then
          ln -s "$WT_DIR/packages/$SUBNAME" "$WT_NM/$NAME/$SUBNAME"
        else
          ln -s "$SUB" "$WT_NM/$NAME/$SUBNAME"
        fi
      done
    else
      ln -s "$ENTRY" "$WT_NM/$NAME"
    fi
  done
done

# node_modules 与主仓库共享，分支依赖有差异时提醒
if ! cmp -s "$ROOT/pnpm-lock.yaml" "$WT_DIR/pnpm-lock.yaml"; then
  echo "⚠ 该分支的 pnpm-lock.yaml 与主仓库不同：若报缺依赖，先在主仓库 pnpm install 再重试"
fi

# reading-mcp 是 DSH 宿主级常驻子进程，切码只换磁盘不换内存——杀掉它，DSH 会自动重拉新代码
pkill -f 'reading-mcp\.js' 2>/dev/null && echo "▶ 已重启 reading-mcp（DSH 自动重拉新进程）" || true

# 预览 app 已在跑（1420 被占）→ 代码已切好，HMR 会自动刷新，直接结束
if lsof -nP -iTCP:1420 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "✓ 已切到 ${BRANCH}，预览 app 会自动热更新，无需重启"
  exit 0
fi

echo "▶ 预览 app 未在运行，启动 Tauri dev（之后保持窗口常开即可）"
cd "$WT_DIR"
exec pnpm tauri dev
