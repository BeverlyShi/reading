#!/bin/bash
# PostToolUse 钩子：代码被 Edit/Write 改动后，后台增量刷新 codegraph 索引，
# 保证 code-reader 子代理（及主会话）每次查到的都是新鲜索引。
# 增量 sync 只处理变更文件，通常 1 秒内完成；放后台跑，绝不阻塞工具链。

INPUT=$(cat)

# 定位 codegraph（钩子环境的 PATH 可能不含 ~/.local/bin）
CG="$(command -v codegraph 2>/dev/null)"
[ -z "$CG" ] && [ -x "$HOME/.local/bin/codegraph" ] && CG="$HOME/.local/bin/codegraph"
[ -z "$CG" ] && exit 0   # 没装 codegraph 就静默放行

CWD=$(printf '%s' "$INPUT" | python3 -c "import json,sys; print(json.load(sys.stdin).get('cwd','.'))" 2>/dev/null)
[ -z "$CWD" ] && CWD="."
cd "$CWD" 2>/dev/null || exit 0

# 没建过索引就不 sync（避免误触发全量 init）
[ -d ".codegraph" ] || exit 0

# 后台增量刷新，不等待、不占用工具链时间
( "$CG" sync >/dev/null 2>&1 & ) >/dev/null 2>&1
exit 0
