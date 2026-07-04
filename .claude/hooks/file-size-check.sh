#!/bin/bash
# PostToolUse 钩子：Edit/Write 落盘后检查目标 .ts/.tsx 行数，
# 超 300 行提醒、超 400 行强提醒，把 CLAUDE.md 的文件体积规则变成硬约束。
# exit 2 会把 stderr 反馈给模型（不回滚已写入的内容，但强制它正视拆分）。

INPUT=$(cat)

FILE=$(printf '%s' "$INPUT" | python3 -c "
import json,sys
d=json.load(sys.stdin)
print(d.get('tool_input',{}).get('file_path',''))" 2>/dev/null)

case "$FILE" in
  *.ts|*.tsx) ;;
  *) exit 0 ;;
esac
# 测试与类型声明文件不受限
case "$FILE" in
  *.test.ts|*.test.tsx|*.d.ts) exit 0 ;;
esac
[ -f "$FILE" ] || exit 0

LINES=$(wc -l < "$FILE" | tr -d ' ')

if [ "$LINES" -gt 400 ]; then
  echo "【文件体积硬规则】$FILE 已达 $LINES 行（>400）。按 CLAUDE.md 规则：必须停止继续往里加代码，先向产品经理说明拆分方案（分几个文件、各自职责）。拆分范例：ReaderPage/、ConversationCanvas/、ChatPanel/。" >&2
  exit 2
elif [ "$LINES" -gt 300 ]; then
  echo "【文件体积提醒】$FILE 已达 $LINES 行（>300）。按 CLAUDE.md 规则：新文件不应超过 300 行，请立即给出拆分方案（重逻辑下沉单职能 hook，视图组件纯渲染），不要继续堆。" >&2
  exit 2
fi
exit 0
