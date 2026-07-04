#!/bin/bash
# 架构文档同步检查 · 共享核心。
# 从 stdin 读变更文件清单（每行一个），按「模块→文档」映射做两级检查：
#   第一级（硬拦，exit 2）：改了代码却一个架构文档都没碰。
#   第二级（仅警告，exit 0 + stderr）：改了某模块、但对应那份文档没同步。
# 被两个 wrapper 共用：
#   - .claude/hooks/check-doc-sync.sh（Claude Code PreToolUse，拦 Claude 的 git push）
#   - .githooks/pre-push（真 git 钩子，拦任何人任何方式的 git push）
# 「有效文档」= docs/architecture/*.md 或 .claude/CLAUDE.md。
# 规则与映射表见 .claude/CLAUDE.md「架构地图 / 文档同步」。

CHANGED=$(cat)
[ -z "$CHANGED" ] && exit 0

# 只关心「产品代码」改动（含 CI 配置）；测试/故事文件与纯文档/杂项 push 直接放行
SRC_CHANGED=$(printf '%s\n' "$CHANGED" \
  | grep -E '^(src/|src-tauri/|\.github/)' \
  | grep -vE '(__tests__/|\.test\.|\.spec\.|\.stories\.)' || true)
[ -z "$SRC_CHANGED" ] && exit 0

# 有效文档更新：docs/architecture/*.md 或 .claude/CLAUDE.md
DOC_CHANGED=$(printf '%s\n' "$CHANGED" | grep -E '^(docs/architecture/|\.claude/CLAUDE\.md)' || true)

# ── 第一级 · 硬拦：改了代码却完全没碰架构文档 ──────────────────
if [ -z "$DOC_CHANGED" ]; then
  {
    echo "【架构文档同步 · 硬拦】本次推送改了代码，但完全没更新任何架构文档："
    printf '%s\n' "$SRC_CHANGED" | head -15 | sed 's/^/  /'
    echo ""
    echo "→ 更新对应的 docs/architecture/*.md 或 .claude/CLAUDE.md（含头部「最后核实」日期），commit 后再 push。"
    echo "→ 若确属不影响架构（纯 bug/样式/注释）：改用  SKIP_DOC_CHECK=1 git push ...  豁免，并向用户说明理由。"
  } >&2
  exit 2
fi

# ── 模块 → 文档 映射（目录级，抗文件拆分）──────────────────────
# 一个文件可命中多条，累加即取并集。改映射时同步更新 CLAUDE.md 的映射表。
expected_docs() {
  local f="$1"
  case "$f" in
    src/components/ConversationCanvas/*|src/components/ChatPanel/*|src/stores/canvasStore*|src/services/canvasService*|src/services/cardExtractService*|src/services/islandGrouping*) echo canvas.md ;;
  esac
  case "$f" in
    src/pages/ReaderPage/*|src/hooks/useEpub*|src/components/PdfReader/*|src/components/ArticleReader/*|src/components/PlainTextReader*|src/components/TranslationBubble*|src/components/SelectionActionBar*|src/components/TocPanel*|src/pages/TranscriptReaderPage*) echo reader.md ;;
  esac
  case "$f" in
    src/services/db.ts|src-tauri/src/*|src-tauri/Cargo.*) echo data-model.md ;;
  esac
  case "$f" in
    src/services/aiChatService*|src/services/deepseekModels*|src/services/translationService*|src/services/embeddingService*|src/services/transcriptionService*|src/services/semanticSearch*|src/services/httpClient*) echo services-ai.md ;;
  esac
  case "$f" in
    src/stores/*|src/hooks/*|src/App.tsx) echo state-navigation.md ;;
  esac
  case "$f" in
    src/pages/BookshelfPage*|src/components/TopicsView*|src/services/parsers/*|src/services/bookService*|src/services/fileService*|src/services/podcast/*|src/services/lightweightAiService*|src/services/zhihuFetch*|src/hooks/useBookImportPipeline*|src/services/chunkingService*|src/services/sentenceExtractor*|src/services/chapterExtractor*) echo bookshelf-import.md ;;
  esac
  case "$f" in
    src-tauri/tauri.conf.json|src-tauri/capabilities/*|.github/*) echo build-release.md ;;
  esac
}

# 汇总所有变更代码文件期望的文档（并集）
EXPECTED=$(
  while IFS= read -r f; do
    [ -z "$f" ] && continue
    expected_docs "$f"
  done <<EOF
$SRC_CHANGED
EOF
)
EXPECTED=$(printf '%s\n' "$EXPECTED" | grep -v '^$' | sort -u || true)
# 改的代码不在任何映射区（如 __tests__、杂项）——第一级已放行，无需逐份提示
[ -z "$EXPECTED" ] && exit 0

# 已同步的架构文档（取 basename；CLAUDE.md 仅是总索引，不抵扣具体那份）
TOUCHED_DOCS=$(printf '%s\n' "$DOC_CHANGED" | grep '^docs/architecture/' | sed 's#^docs/architecture/##' | sort -u || true)

# 期望里缺哪些
MISSING=$(
  while IFS= read -r d; do
    [ -z "$d" ] && continue
    printf '%s\n' "$TOUCHED_DOCS" | grep -qx "$d" || echo "$d"
  done <<EOF
$EXPECTED
EOF
)
MISSING=$(printf '%s\n' "$MISSING" | grep -v '^$' | sort -u || true)

# ── 第二级 · 仅警告：对应文档没同步（不拦截）──────────────────
if [ -n "$MISSING" ]; then
  {
    echo "【架构文档同步 · 提示（不拦截，push 继续）】按模块映射，下列文档可能也需同步："
    printf '%s\n' "$MISSING" | sed 's#^#  - docs/architecture/#'
    TLIST=$(printf '%s\n' "$TOUCHED_DOCS" | grep -v '^$' | paste -sd' ' - 2>/dev/null)
    echo "  （本次已更新：${TLIST:-仅 CLAUDE.md} — 若上列确实不受影响，忽略即可。）"
  } >&2
fi
exit 0
