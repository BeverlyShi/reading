#!/bin/bash
# Claude Code PreToolUse(Bash) 钩子：拦「Claude 通过 Bash 发起的 git push」。
# 真正的检查逻辑委托给 doc-sync-check.sh（与 .githooks/pre-push 共用同一套两级规则）。
# 豁免：SKIP_DOC_CHECK=1 git push ...

INPUT=$(cat)

# 只关心 git push
CMD=$(printf '%s' "$INPUT" | python3 -c "import json,sys; print(json.load(sys.stdin).get('tool_input',{}).get('command',''))" 2>/dev/null)
case "$CMD" in
  *"git push"*) ;;
  *) exit 0 ;;
esac
case "$CMD" in
  *SKIP_DOC_CHECK=1*) exit 0 ;;
esac

CWD=$(printf '%s' "$INPUT" | python3 -c "import json,sys; print(json.load(sys.stdin).get('cwd','.'))" 2>/dev/null)
cd "$CWD" 2>/dev/null || exit 0

# 计算待推送范围：优先上游分支，否则对比 origin/main
if git rev-parse --abbrev-ref '@{u}' >/dev/null 2>&1; then
  CHANGED=$(git diff --name-only "@{u}"...HEAD 2>/dev/null)
else
  CHANGED=$(git diff --name-only origin/main...HEAD 2>/dev/null)
fi

DIR="$(cd "$(dirname "$0")" && pwd)"
printf '%s\n' "$CHANGED" | "$DIR/doc-sync-check.sh"
exit $?
