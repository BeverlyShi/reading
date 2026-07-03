#!/bin/bash
# PreToolUse hook: 在 git push 前检查架构文档是否同步更新。
# 规则见 .claude/CLAUDE.md「架构地图」。豁免：SKIP_DOC_CHECK=1 git push ...

INPUT=$(cat)

# 只关心 git push 命令，其余一律放行
CMD=$(printf '%s' "$INPUT" | python3 -c "import json,sys; print(json.load(sys.stdin).get('tool_input',{}).get('command',''))" 2>/dev/null)
case "$CMD" in
  *"git push"*) ;;
  *) exit 0 ;;
esac

# 显式豁免
case "$CMD" in
  *SKIP_DOC_CHECK=1*) exit 0 ;;
esac

cd "$(printf '%s' "$INPUT" | python3 -c "import json,sys; print(json.load(sys.stdin).get('cwd','.'))" 2>/dev/null)" 2>/dev/null || exit 0

# 确定要推送的提交范围：优先上游分支，否则对比 origin/main
RANGE=$(git rev-parse --abbrev-ref '@{u}' 2>/dev/null)
if [ -n "$RANGE" ]; then
  CHANGED=$(git diff --name-only "@{u}"...HEAD 2>/dev/null)
else
  CHANGED=$(git diff --name-only origin/main...HEAD 2>/dev/null)
fi
[ -z "$CHANGED" ] && exit 0

SRC_CHANGED=$(printf '%s\n' "$CHANGED" | grep -E '^(src/|src-tauri/|\.github/)' || true)
DOC_CHANGED=$(printf '%s\n' "$CHANGED" | grep -E '^docs/architecture/' || true)

if [ -n "$SRC_CHANGED" ] && [ -z "$DOC_CHANGED" ]; then
  {
    echo "【架构文档同步检查】本次推送修改了代码但未更新 docs/architecture/："
    printf '%s\n' "$SRC_CHANGED" | head -15
    echo ""
    echo "请先判断这些改动是否影响架构地图（模块职责/数据流/表结构/约束）："
    echo "- 若影响：更新对应的 docs/architecture/*.md（含头部「最后核实」日期），commit 后再 push。"
    echo "- 若确实不影响（如小 bug 修复、样式微调）：改用 SKIP_DOC_CHECK=1 git push ... 重试，并向用户说明理由。"
  } >&2
  exit 2
fi
exit 0
