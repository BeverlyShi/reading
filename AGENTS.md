# AGENTS.md

This file provides guidance to Codex (Codex.ai/code) when working with code in this repository.

## Engineering Principles

### 1. 编码前先思考 (Think Before Coding)

不要盲目假设。不要隐瞒困惑。把利弊摆在台面上。

在开始编码前：
- 明确说出你的假设。如果不确定，请主动提问。
- 如果对需求存在多种理解，请将它们列出来——严禁默默替用户做决定。
- 如果存在更简单的实现方案，请直接提出来。在有必要时，敢于反驳不合理的设计。
- 如果有任何不明确的地方，请立即停下来。指出让你困惑的点，并向用户提问。

### 2. 简洁优先 (Simplicity First)

用最少的代码解决当前的问题。绝不编写预测性（未来可能用到）的代码。

- 严禁添加用户要求之外的任何额外功能。
- 严禁为仅使用一次的代码创建抽象层（如过度封装）。
- 绝不添加未被明确要求的“灵活性”或“可配置性”。
- 不要为不可能发生的情景编写复杂的错误处理。
- 如果你写了 200 行代码，而原本可以用 50 行搞定，请重写。

多问问自己：“资深工程师会觉得这太复杂了吗？”如果是，请简化。

### 3. 精准修改 (Surgical Changes)

像外科手术一样精准。只碰必须触及的地方，只清理自己制造的混乱。

在修改现有代码时：
- 严禁顺便去“改进”相邻的代码、注释或格式。
- 严禁重构那些本来没坏、运行正常的代码。
- 必须完全模仿项目现有的代码风格，哪怕你（AI）自己有更好的风格偏好也得忍着。
- 如果你注意到了与当前任务无关的死代码（废弃代码），请提醒用户——不要直接删除它。

当你的修改导致代码孤立时：
- 必须清理因你的修改而变得不再使用的 import、变量或函数。
- 除非用户明确要求，否则不要清理原本就存在的死代码。

**检验标准：** 最终提交的每一行代码改动，都必须能直接追溯到用户的原始需求上。

### 4. 目标驱动执行 (Goal-Driven Execution)

先定义成功标准。循环验证，直到完全符合。

将任务转化为可验证的目标：
- “添加校验” → “为无效输入编写测试，然后让测试通过”
- “修复 Bug” → “编写一个能重现该 Bug 的测试，然后让测试通过”
- “重构 X” → “确保重构前后的测试都能顺利通过”

对于多步骤的任务，请先陈述一个简短的计划：
1. [具体步骤] → 验证方式: [如何检查]
2. [具体步骤] → 验证方式: [如何检查]
3. [具体步骤] → 验证方式: [如何检查]

清晰的成功标准能让你（AI）独立循环验证。模糊的标准（如“让它跑起来”）则需要频繁向用户确认。

**评估指标：** 如果代码差异（Diff）中减少了不必要的改动、减少了因过度工程而导致的重写，且澄清问题的提问都发生在动手编码之前（而不是在犯错之后），说明这些准则正在发挥作用。

## Project Overview

A macOS depth-reading application (深度阅读器) combining language acquisition and knowledge internalization. Developed on Windows, targeting macOS.

**Current status:** Active development. Core MVP features are implemented. Mind map feature is in architecture/planning stage.

### Implemented modules
| Module | Entry point | Status |
|--------|-------------|--------|
| Bookshelf + EPUB import | `src/pages/BookshelfPage.tsx` | Done |
| Reader (paginated, epubjs) | `src/pages/ReaderPage.tsx` + `src/hooks/useEpub.ts` | Done |
| Translation bubble (DeepSeek) | `src/components/TranslationBubble.tsx` + `src/services/translationService.ts` | Done |
| SQLite schema (v1) | `src/services/db.ts` | Done |
| Settings (font/size/theme) | `src/stores/settingsStore.ts` | Done |
| Reading progress (CFI) | `src/stores/bookStore.ts` | Done |

### Not yet implemented (roadmap)
- **Mind map** (`需求/脑图.md` + `需求/脑图架构设计.md`) — v1.1
- Flashcard review — v1.1
- PDF/TXT support — v1.1
- iCloud sync — v1.2

### Known technical debt
- API key stored in SQLite `settings` table instead of macOS Keychain (tracked in `需求/脑图架构设计.md` P0-B)
- `allowScriptedContent: true` in `useEpub.ts` needs to be disabled (tracked as P0-A)

## Tech Stack

| Layer | Choice |
|---|---|
| Framework | Tauri 2.x (Rust backend + WebView frontend) |
| Frontend | React 18 + TypeScript + Tailwind CSS |
| State | Zustand |
| EPUB rendering | epubjs (metadata parsing + rendering) |
| Database | SQLite via `tauri-plugin-sql` |
| AI requests | `tauri-plugin-http` (direct device→provider, no proxy) |
| Build/Release | GitHub Actions (macOS runner for signing + .dmg) |

## Build Commands

```bash
# Development (hot-reload)
pnpm tauri dev

# Production build (must run via GitHub Actions — macOS signing not possible on Windows)
pnpm tauri build

# Frontend only
pnpm dev

# Type check
pnpm tsc --noEmit

# Tests
pnpm test
```

macOS `.dmg` builds **must** go through GitHub Actions (Apple signing constraints prevent local Windows builds). Push to GitHub and download the artifact.

## Architecture

### Tauri Command Pattern
Rust backend exposes commands via `#[tauri::command]`; the frontend calls them with `invoke()`. All SQLite access, file system operations, and keychain reads happen in Rust commands. The frontend is a pure React app that communicates only through `invoke()` and Tauri events.

### EPUB Lifecycle
All EPUB work happens in the frontend via **epubjs**:
- `ePub(filePath)` → `book.ready` → metadata extraction
- `book.renderTo(element, { flow: 'paginated' })` → `rendition`
- Position is always tracked as a **CFI string** (e.g., `epubcfi(/6/4[chap01]!/4/2/1:0)`). CFI is the only stable cross-session position identifier; never use page numbers or character offsets.
- Highlight persistence: `rendition.annotations.add('highlight', cfi, ...)`. Re-inject all highlights from the `translations` table on each `rendition.on('rendered', ...)` event.

### ReaderManager (Required Pattern)
Encapsulate `Book` and `Rendition` instances in a single `ReaderManager` class — do not manage them directly inside React components. This class must handle:
- `switchLayout(mode: 'single' | 'dual')` — destroy and re-instantiate rendition, then restore CFI
- `applySettings(settings)` — font, size, spacing, theme changes that trigger re-render
- `jumpToChapter(href)` — call `rendition.display(href)`
- Position must survive every re-render; always restore from CFI after any rendition re-instantiation.

### SQLite Schema

```sql
books(id UUID PK, file_path, title, author, language, cover_data, format, total_chars, created_at)
reading_progress(book_id FK, cfi_position, progress_percent, current_chapter, last_read_at)
translations(book_id FK, source_text, target_text, context_sentence, cfi_position, highlight_type, provider, created_at, is_flashcard)
settings(key, value JSON)
```

API keys are stored in **macOS Keychain** (via Tauri keychain plugin), never in SQLite.

### EPUB Parsing (Two-Phase)
- **Phase 1 (sync, <100ms):** title, author, language, cover → write to SQLite immediately → bookshelf card renders
- **Phase 2 (async background):** traverse all spine xhtml → count characters → update `total_chars` → UI refreshes

### Translation Bubble
- Trigger: `mouseup` on selection + 150ms delay
- Position: `window.getSelection().getRangeAt(0).getBoundingClientRect()` — bubble above selection, flips below near top edge
- Bubble `mousedown` must call `event.preventDefault()` to preserve selection when clicking buttons
- Prompt includes book title, author, source/target language, and selected text
- Word detection: no spaces + length < 15 chars → return translation + part-of-speech + definition

### Key Engineering Constraints
- `flow: 'paginated'` ↔ `flow: 'scrolled'` switches require destroying the rendition and re-instantiating — they share no runtime state
- Settings changes, layout switches, and chapter jumps all trigger re-renders; CFI restore must run after every one
- epubjs `resize()` short-circuits when dimensions are unchanged — use `rendition.display(currentCfi)` to force reflow when needed (see memory: `feedback_epubjs_reflow.md`)
- Disable translation bubble during page-turn animation; re-enable on animation end

## MVP Scope

**In:** EPUB import, bookshelf, reading interface (paginated, single/dual column), reading progress (CFI), settings (font/size/spacing/theme), translation bubble (AI), highlight persistence (yellow = translated, blue = flashcard), keyboard shortcuts.

**Out of MVP (v1.0):** Mind maps, flashcard review, iCloud sync, PDF/TXT support, AI cover generation.

## Post-MVP Roadmap

- **v1.1:** Mind maps (mind-elixir or AntV G6 TBD), flashcard review, PDF (pdfjs), TXT
- **v1.2:** iCloud sync, annotations/notes, auto-update (tauri-updater), more AI providers
