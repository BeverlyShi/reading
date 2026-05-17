# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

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
