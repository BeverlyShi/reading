#!/usr/bin/env bash
# 常驻预览：固定一个 _preview worktree 跑 Electron 开发版（pnpm dev:electron，带内置助手），
# app 窗口一直开着；之后 pnpm sw <分支> 只切换代码，Vite HMR 自动刷新界面，不重启 app。
# （主进程 packages/desktop/src 或 core 有改动时，dev:electron 会自动重打并重启 Electron 窗口，无需手动操作）
#
# 用法：pnpm sw <分支名>   例：pnpm sw canvas-dev
#（曾叫 pnpm run view：pre+view 撞名 preview 脚本被当作 pre 钩子劫持挂起，故改名，见 .npmrc）
#
# 注意事项：
# - 预览 app 独占 1420 端口；别处手动起 dev:electron 默认 1430，pnpm dev:branch 会自动挑空闲端口，
#   都不会抢到 1420。Electron 开发版共用同一个浏览器缓存目录（ReadingWiki-dev），可以同时开多个窗口
# - 早于 PR#720 的老分支没有 Electron 壳，预览没在跑时会退回 Tauri dev 启动（没有助手）
# - node_modules 软链主仓库共享，分支依赖不一致时脚本会提醒（去主仓库 pnpm install）
# - 数据：预览默认用真实数据目录（验收要看真数据）。起预览时真实数据被占着（正式版开着，或别的进程拿着
#   数据目录的锁）就退到快照（.claude/dev-data/_preview，每次退都从真实数据重拷），窗口标题注明「快照数据」，
#   且默认不连云端中转（正式版在连）。已经设了 READING_DATA_DIR 就照它。
#   预览一直开着、只切代码时数据目录不变：从迁移版本高的分支切回低版本分支，schema 不会回退
# - 界面里的 VITE_GIT_BRANCH 是 dev server 启动时取的，常驻期间切分支不会更新
# - 预览默认连云端中转（WENJI_RELAY=1），Claude 插件/连接器直接能用；别的开发版仍默认不连。
#   本机同时开着正式版时两边共用设备身份会互相顶掉，此时用 WENJI_RELAY=0 pnpm sw <分支> 起预览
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

PORT=1420
HAS_ELECTRON=0
[ -f "$WT_DIR/packages/desktop/scripts/dev.mjs" ] && HAS_ELECTRON=1

# 预览 app 已在跑（1420 被占）→ 代码已切好，HMR 会自动刷新，直接结束。
# 但要确认占着 1420 的是 _preview 的 Electron 预览：换壳前留下的 Tauri 预览窗口也占 1420，
# 当它是预览就会一直看到没有助手的老壳。判据：占端口的 vite 在 _preview 里跑，且 _preview 的 Electron 在。
if LISTEN_PID="$(lsof -tnP -iTCP:$PORT -sTCP:LISTEN 2>/dev/null | head -1)" && [ -n "$LISTEN_PID" ]; then
  LISTEN_CWD="$(lsof -a -p "$LISTEN_PID" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p')"
  if [ "$LISTEN_CWD" = "$WT_DIR" ] && pgrep -f "$WT_DIR/packages/desktop\$" >/dev/null 2>&1; then
    if [ "$HAS_ELECTRON" = 1 ]; then
      echo "✓ 已切到 ${BRANCH}，预览 app 会自动热更新，无需重启"
    else
      echo "⚠ 已切到 ${BRANCH}，但这个分支没有 Electron 壳（早于 PR#720）：关掉预览窗口后重跑 pnpm sw $BRANCH，会改用 Tauri 启动"
    fi
    exit 0
  fi
  if [ "$HAS_ELECTRON" = 0 ] && [ "$LISTEN_CWD" = "$WT_DIR" ]; then
    echo "✓ 已切到 ${BRANCH}（老分支，Tauri 预览），预览 app 会自动热更新，无需重启"
    exit 0
  fi
  echo "✗ 代码已切到 ${BRANCH}，但 $PORT 端口被别的进程占着，不是 Electron 预览（多半是换壳前的 Tauri 预览窗口）：" >&2
  lsof -nP -iTCP:$PORT -sTCP:LISTEN >&2 || true
  echo "  关掉它（窗口里 Cmd+Q，或 kill 上面的 PID）后重跑 pnpm sw $BRANCH" >&2
  exit 1
fi

# 走到这里说明 1420 空着、预览的 vite 已经没了；还留着的 _preview 窗口都是连不上的孤儿
# （以前启动脚本被关掉时不会带走窗口，每 sw 一次多一个），起新的之前先收掉
if pgrep -f "$WT_DIR/packages/desktop\$" >/dev/null 2>&1; then
  echo "▶ 关掉残留的旧预览窗口（后台服务已经不在了）"
  pkill -f "$WT_DIR/packages/desktop\$" || true
  sleep 1
fi

cd "$WT_DIR"
if [ "$HAS_ELECTRON" = 0 ]; then
  # 老分支自带 src-tauri 与共享 Rust 编译缓存脚本，用它自己那份补回 .cargo/config.toml，免得冷编译
  [ -f "$WT_DIR/scripts/ensure-cargo-cache.sh" ] && bash "$WT_DIR/scripts/ensure-cargo-cache.sh" "$ROOT"
  echo "▶ 预览 app 未在运行；${BRANCH} 早于 Electron 壳，启动 Tauri dev（没有助手）"
  exec pnpm tauri dev
fi
# 真实数据被占着就退到快照：正式版（0.9.x 及更早的正式版还不拿锁，按进程认）或数据目录锁的持有者活着
if [ -z "${READING_DATA_DIR:-}" ]; then
  HOLDER=""
  if pgrep -f 'ReadingWiki\.app/Contents/MacOS/ReadingWiki' >/dev/null 2>&1; then
    HOLDER="正式版 ReadingWiki"
  elif HOLDER_DESC="$(cd "$ROOT" && node --import tsx/esm scripts/dev-data.ts locked 2>/dev/null)"; then
    HOLDER="$HOLDER_DESC"
  fi
  if [ -n "$HOLDER" ]; then
    echo "⚠ 真实数据正被占用（$HOLDER），预览改用快照启动"
    DATA_DIR="$(cd "$ROOT" && node --import tsx/esm scripts/dev-data.ts snapshot "$ROOT/.claude/dev-data/_preview" --fresh | tail -1)"
    export READING_DATA_DIR="$DATA_DIR"
    export WENJI_DATA_LABEL="快照数据"
    # 正式版在连中转，两边共用设备身份会互相顶掉
    export WENJI_RELAY="${WENJI_RELAY:-0}"
    echo "▶ 数据目录（快照）：$DATA_DIR"
  fi
fi

echo "▶ 预览 app 未在运行，启动 Electron 开发版 @ localhost:${PORT}（之后保持窗口常开即可）"
WENJI_RELAY="${WENJI_RELAY:-1}" VITE_DEV_PORT=$PORT exec pnpm dev:electron
