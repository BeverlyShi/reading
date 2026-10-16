//! wiki.rs — wiki 区域的磁盘端（wiki 区域 · 批 1）
//!
//! 用户自选一个磁盘目录当 wiki 根（Markdown / 原生主题文档 + git），本模块负责这个目录的
//! 播种、列树、读写与自动提交。前端只拿 rel 路径说话，绝对路径的拼装与校验全在这里。
//!
//! 走 Rust 而不是前端 plugin-fs：wiki 根是用户运行时任选的任意目录，plugin-fs 的
//! capability scope 是编译期静态白名单，覆不住「任意目录」这条需求。
//!
//! git 是尽力而为的历史层：没装 git、目录不让 init、用户没配身份，一律静默降级成
//! 「只写文件不留历史」——保存内容永远不能因为 git 失败而失败。

use std::fs;
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicU64, Ordering};

use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::Serialize;

/// 树里的一行：目录或逻辑 .md 页面；主题 JSON 同样映射为 .md，保持链接身份稳定。
/// mtime_ms 是文件的修改时间（毫秒）；目录不给，取不到时间戳的文件也不给。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WikiEntry {
    pub rel_path: String,
    pub name: String,
    pub is_dir: bool,
    pub mtime_ms: Option<u64>,
}

/// 正文图片的一次读取结果：前端拼成 `data:{mime};base64,{data}`。
#[derive(Serialize)]
pub struct WikiImageData {
    pub mime: String,
    pub data: String,
}

/// 骨架里的固定页与五个分类目录（播种幂等：已存在的一概不覆盖）。
/// 索引与总览由应用即时计算，不再落成文件；分析写进问题页，不再有 analyses/。
/// CLAUDE.md 是这个 wiki 的规范层，写给未来操作该目录的 agent 看；英文界面播种时写英文版。
const SEED_FILES: &[(&str, &str)] = &[("CLAUDE.md", SEED_CLAUDE)];
const SEED_FILES_EN: &[(&str, &str)] = &[("CLAUDE.md", SEED_CLAUDE_EN)];
const SEED_DIRS: &[&str] = &["questions", "sources", "excerpts", "concepts", "entities"];

// i18n-exception: 写进用户 wiki 的规范文件正文（给 agent 读的数据）；英文界面写 SEED_CLAUDE_EN
const SEED_CLAUDE: &str = r##"# Wiki 维护规范（schema 层）

本目录是「问题导向知识库」。你（agent）是主要写入者，人负责审查。规范随实践演进——发现不合用时，与用户确认后直接修订本文件。

## 三层结构

- **raw 原料**：应用书库（sqlite），只读、不可变。任何结论都要能回到原件核对。
- **wiki 知识**：本目录的 Markdown 页面与 TipTap 原生主题文档，用户和 agent 都能编辑。
- **schema 规范**：本文件。

学习闭环：未解答问题 → 决定读什么 → 读 → 收录进 wiki → 问题状态更新 → 新的未解答问题。**未解答问题清单是这个库的产出物之一**——宁可多留问题，不硬凑回答。

## 目录约定（页面类型由目录决定，不设 type 字段）

- `questions/` 问题页：正文只写「当前回答」——多来源编译后的结论，会被新素材反复重写。所有问题页平铺，层级只写进 frontmatter 的 relations，不建子目录。
- `sources/` 来源页：一篇素材（书/文章/播客）的摘要——它回答了哪些问题、关键内容、与已有页面的矛盾、提出但没答的问题。写一次即定稿，不随新素材重写。
- `excerpts/` 摘录页：一份资料一页，用户在阅读器里划下的原文（有译文时跟一段「译：…」）按时间往后追加。每条原文段形如 `<原文> [[book:<id>?pos=…]] ^<块id>`：段尾那个不带别名的书链接是回原文位置的角标（转写稿没有位置时写 `[[book:<id>]]`），块 id 在行尾，可被其他页面引用。页头同来源页，必填 `book_id`。收录素材时可以读它当原始摘录，但不要替用户重排或删条目。
- `concepts/` 概念页：各来源对这个概念的说法及其分歧（不是给一个定义）。
- `entities/` 实体页：你的素材说了这个实体什么（不做百科条目）。
- `CLAUDE.md` 本文件。

不设 `analyses/`、`index.md`、`overview.md`、`log.md`——分析写进问题页正文；索引、总览与时间线由应用即时计算。

**文件名即页面身份**：链接与 relations 都只认文件名（不带目录、不带扩展名），所以文件名要全库唯一，跨目录也不要重名。文件名应当能独立读懂（问题页直接用问题本身做文件名）。

## frontmatter 口径（应用解析器按此读取，务必遵守）

所有页面：

```yaml
---
status: 未解答            # 仅问题页必填：未解答 / 部分回答 / 已回答
created_at: 2026-08-30    # 创建日期
merged_from: []           # 仅发生过合并时填：被吞并页面的文件名列表
relations:
  parent: []
  children: []
  related: []
  depends_on: []
  conflicts_with: []
---
```

- **status 判定口径**：还没有当前回答 = 未解答；有回答但已知问题未覆盖、或存在未裁决矛盾 = 部分回答；回答覆盖了问题本身 = 已回答。每次改写正文后重新判一次 status，别让它落后于内容。
- **relations 的取值 = 目标页面的文件名**（不带目录、不带 `.md`），与 `[[链接]]` 同一套解析。写全路径或带扩展名也能被容错解析，但不要依赖容错。
- **conflicts_with 是矛盾提示条的开关**：应用会在正文顶部自动生成「与 N 个页面存在未裁决冲突」的提示条，数据完全来自这个字段（任一方声明即双向生效）。发现来源打架时，把对方页面填进 conflicts_with，并在正文里如实写清分歧内容、不擅自裁决；不要自己在正文手工排一个提示条。矛盾裁决后记得把这条 relations 撤掉。
- 解析器对读不懂的字段一律容错取默认值（如非法 status 按未解答），不会报错——所以写错了没人提醒你，照模板写。

来源页额外必填一项：`book_id: <应用书库中对应书籍的 id>`——它是书与来源页互跳的唯一接缝，缺了应用里「看摘要」与「回原文」都断。这个 id 是应用书库的内部 id（不是书名），用 MCP 工具 `browse_topics` 查询（传 `topic` 看主题详情，`format: detailed` 时每份资料都带短 ID），或在应用书库的书卡 ⋯ 菜单里点「复制书籍 ID」获取。

概念页、实体页和主题总结一样只属于一个主题：页头 `relations.parent` 写恰好一个主题名（不要写多个，也不要留空）。它们和原文之间只有引用：要连着哪份资料，就在正文里写 `[[book:<书籍 id>]]`（同样是应用书库里的书籍 id），或用引用块引它的原话。页头**不写 `book_ids`**——那是旧写法，应用会把它改成正文开头的一行书引用。

不要写 raised_by / closed_by / type 等字段。

## 问题页写作规范

- 主题原生文件为 `questions/标题.tiptap.json`，结构为 `{"format":"reading-topic","version":1,"head":"完整 YAML 页头（含 --- 围栏与空白）","doc":{"type":"doc","content":[]}}`。`doc` 保存 TipTap 节点、属性与 marks；更新时保留未修改的结构。
- 同名 `.md` 仅为旧文档迁移备份；原生 JSON 存在时应用只读写 JSON，**不要编辑备份**。页面链接仍使用原 `.md` 路径或不带扩展名的标题。旧主题尚无 JSON 时仍可读取 Markdown。
- 新建主题直接创建上述 JSON，metadata 写入 `head`，正文使用应用 schema 支持的节点写入 `doc`。目前没有原生文档 MCP 工具，应用重新聚焦时读取外部文件改动。
- 正文只有「当前回答」：多来源编译后的结论。**不写「支撑来源」「相关页面」这类清单段**——追溯交给关系图（应用从 relations 与正文链接自动画出），清单段只会和它漂移。
- **父页只写结论，论证放子页**，正文里必须留出到子页的 `[[链接]]`（这是读者跳去看论证的唯一通道）；父子关系同时写进 relations 的 parent / children。
- 除父子外的关系（related / depends_on / conflicts_with）只进 frontmatter，不在正文里罗列。
- 问题被合并时：吞并方在 merged_from 里记下被吞并页的文件名，这是不可重建的历史，不能丢。

## 排版能力（应用阅读态支持，可直接写进正文）

- 标题：页面名（文件名去扩展名）就是标题，应用在页头显示；正文**不要再写一级标题 `# `**，从二级 `##` 开始。
- 公式：行内 `$E=mc^2$`，独立成块 `$$ ... $$`。
- 容器块四种，`:::` 包裹，可嵌套（外层多一个冒号）：

```
::::grid{cols=2}      # 分栏，cols 缺省 2、上限 4，窄屏自动单列
:::card               # 卡片：边框圆角
**要点** [[某本书]]
:::
:::note               # 提示块：浅色底 + 左边框
需要复核的地方
:::
::::

:::excerpt            # 摘录：引文样式，原文照抄时用
「原文片段」
:::
```

- 图片文件必须放在本 wiki 目录内（建议放根下 `assets/`）：正文用 `![说明](/assets/xxx.png)`（根相对）或页面相对路径引用；支持 png/jpg/gif/webp/svg，单张不超过 10MB。wiki 目录之外的绝对路径不支持，写了也显示不出来。

## 链接（关系图的数据契约）

页面互连一律用 `[[文件名]]`（不带目录、不带扩展名；可用 `[[文件名|显示文字]]`）。关系图完全从正文链接与 relations 画出——你不留链接，图上就是空的，而且缺边在图上不留痕迹，没人会发现。所以下面四条是**硬规则**，不是建议：

1. **问题页 → 来源**：当前回答里的关键论断必须链接到支撑它的来源页。
2. **问题页 → 概念/实体**：正文提到已有概念页/实体页的名字时，用 `[[链接]]`，不用裸文本。
3. **概念页/实体页 → 来源**：「某来源怎么说」的每一条说法都必须挂上该来源页的 `[[链接]]`。
4. **来源页 → 原文**：frontmatter 的 `book_id` 必填（口径见 frontmatter 一节）——它是关系图里「来源 → 原文」这一环的唯一数据来源。

这四条合起来保证链条「原文 → 来源摘要 → 问题 → 概念」在每一页的局部关系图上完整可见。每次写完/改完一页，自查一遍这页该有的链接是否都在。

## 收录工作流

1. 读素材（从应用书库取原文，都用 `browse_topics` 一件工具：不传参列主题总览，传 `topic` 看这个主题里的资料与页面，传 `book` 读这份资料的原文——正文长时用 `offset` / `max_chars` 翻页读完；传 `query` 可按关键词搜全库）。
2. 写/更新 `sources/` 来源页（含 book_id）。
3. 更新命中的问题页「当前回答」，重判 status；来源之间打架时，把对方页面记入 conflicts_with 并在正文写清分歧，不擅自裁决。
4. 更新涉及的概念/实体页。
5. 出现新的未解答问题就建新问题页（status: 未解答）。

## 审查友好（人是逐条审你的改动的）

- 问题 / 概念 / 实体页面的每次改写，应用都会按**块粒度** diff 出改动（原生主题按 TipTap 顶层节点），用户逐条「保留 / 撤销」。所以：改哪段动哪段，**不要顺手重排、重写没变化的段落**——那会制造满屏无意义批注，淹没真正的改动。
- 来源页不参与审查：写一次即定稿，之后不要回头改它（发现事实错误需要改时，先和用户说）。
- **被用户撤销的改写不要原样重写**——撤销就是否决，下次遇到同样素材换个写法或先问。

## 铁律

- 直接写文件即可，应用会感知变化并让用户审查。
- 不改 raw；引用原文标注出处，不整段复制。
- 宁可留下未解答问题，不编造回答。
"##;

/// 英文界面下新建 wiki 时写入的规范文件：SEED_CLAUDE 的逐条对应译本。
/// 文件 / 目录名、frontmatter 字段名与 status 取值、容器块与链接语法、MCP 工具名与参数名保持原样。
const SEED_CLAUDE_EN: &str = r##"# Wiki Maintenance Guide (schema layer)

This folder is a question-oriented knowledge base. You (the agent) are the main writer; the human reviews. This guide evolves with practice — when something doesn't work, confirm with the user and then edit this file directly.

## Three layers

- **raw material**: the app's library (sqlite). Read-only and immutable. Every conclusion must be traceable back to the original for checking.
- **wiki knowledge**: the Markdown pages and native TipTap topic documents in this folder. Both the user and the agent can edit them.
- **schema**: this file.

The learning loop: unanswered question → decide what to read → read → file it into the wiki → update the question's status → new unanswered questions. **The list of unanswered questions is one of this wiki's outputs** — better to leave a question open than to force an answer.

## Folder conventions (the folder determines the page type; there is no type field)

- `questions/` question pages: the body holds only the "current answer" — the conclusion compiled from multiple sources, rewritten again and again as new material arrives. All question pages sit flat in this folder; hierarchy goes only into the frontmatter `relations`, never into subfolders.
- `sources/` source pages: a summary of one piece of material (book / article / podcast) — which questions it answers, its key content, where it contradicts existing pages, and the questions it raises but doesn't answer. Written once and then final; not rewritten as new material arrives.
- `excerpts/` excerpt pages: one page per source. Passages the user highlighted in the reader are appended in chronological order (when there is a translation, it follows as a separate paragraph starting with `译：`). Each original-text paragraph looks like `<original text> [[book:<id>?pos=…]] ^<block id>`: the alias-free book link at the end of the paragraph is the citation that jumps back to the position in the original (transcripts without a position use `[[book:<id>]]`); the block id sits at the end of the line and can be referenced from other pages. The page header is the same as a source page; `book_id` is required. `译：` is a fixed data prefix the app writes and parses (it means "Translation:") — keep it exactly as is, never translate or change it. When filing material you may read these pages as raw excerpts, but don't reorder or delete entries on the user's behalf.
- `concepts/` concept pages: what each source says about the concept and where they disagree (not a single definition).
- `entities/` entity pages: what your material says about the entity (not an encyclopedia entry).
- `CLAUDE.md` this file.

There is no `analyses/`, `index.md`, `overview.md`, or `log.md` — analysis goes into the body of question pages; the index, overview, and timeline are computed by the app on the fly.

**The file name is the page's identity**: links and relations only recognize the file name (no folder, no extension), so file names must be unique across the whole wiki — no duplicates even across folders. A file name should be understandable on its own (a question page uses the question itself as its file name).

## Frontmatter rules (the app's parser reads these exactly — follow them)

All pages:

```yaml
---
status: 未解答            # question pages only, required: 未解答 / 部分回答 / 已回答 (fixed values, see below)
created_at: 2026-08-30    # creation date
merged_from: []           # only after a merge: file names of the pages that were absorbed
relations:
  parent: []
  children: []
  related: []
  depends_on: []
  conflicts_with: []
---
```

- **status values are fixed machine values parsed by the app — copy them character for character, in Chinese**: `未解答` = unanswered, `部分回答` = partially answered, `已回答` = answered. Never write English values like `answered`; anything else is silently treated as `未解答`.
- **How to judge status**: no current answer yet = `未解答`; there is an answer, but known aspects of the question aren't covered or there is an unresolved contradiction = `部分回答`; the answer covers the question itself = `已回答`. Re-judge status every time you rewrite the body; don't let it lag behind the content.
- **relations values = the target page's file name** (no folder, no `.md`), resolved the same way as `[[links]]`. Full paths or extensions are tolerated by the parser, but don't rely on that.
- **conflicts_with drives the conflict banner**: the app automatically shows an "unresolved conflicts with other pages" banner at the top of the body, and its data comes entirely from this field (declared by either side, it applies both ways). When sources disagree, add the other page to conflicts_with and describe the disagreement faithfully in the body without settling it yourself; don't hand-craft a banner in the body. Once the conflict is resolved, remember to remove that relation.
- The parser silently falls back to defaults for any field it can't understand (e.g. an invalid status becomes `未解答`) and never reports an error — so nobody will tell you when you get it wrong. Follow the template.

Source pages have one additional required field: `book_id: <id of the corresponding book in the app's library>` — it is the only link between a book and its source page; without it, both "view summary" and "go to source" break in the app. This id is the app library's internal id (not the title). Look it up with the MCP tool `browse_topics` (pass `topic` to see a topic's details; with `format: detailed` every source comes with a short ID), or get it from the ⋯ menu on the book card in the app's library via "Copy ID".

Concept and entity pages, like topic summaries, belong to exactly one topic: `relations.parent` holds exactly one topic name (never several, never empty). They connect to sources only by citation: to tie one to a source, write `[[book:<book id>]]` in the body (again the book id from the app's library), or quote it in a citation block. **Don't write `book_ids` in their frontmatter** — that is the old form, and the app rewrites it into a book-citation line at the top of the body.

Don't write raised_by / closed_by / type or similar fields.

## Writing question pages

- The native topic file is `questions/<title>.tiptap.json`, structured as `{"format":"reading-topic","version":1,"head":"full YAML header (including the --- fences and whitespace)","doc":{"type":"doc","content":[]}}`. `doc` stores TipTap nodes, attributes, and marks; when updating, preserve any structure you didn't change.
- A `.md` file with the same name is only a backup from migrating old documents; when the native JSON exists the app reads and writes only the JSON — **don't edit the backup**. Page links still use the original `.md` path or the title without extension. Old topics that don't have JSON yet can still be read from Markdown.
- To create a new topic, create the JSON above directly: metadata goes into `head`, and the body goes into `doc` using nodes supported by the app's schema. There is currently no MCP tool for native documents; the app picks up external file changes when it regains focus.
- The body holds only the "current answer": the conclusion compiled from multiple sources. **Don't write list sections like "Supporting sources" or "Related pages"** — tracing is handled by the graph (the app draws it automatically from relations and body links), and list sections only drift out of sync with it.
- **Parent pages hold only conclusions; the reasoning goes into child pages.** The body must keep `[[links]]` to the child pages (this is the only way readers can jump to the reasoning); the parent/child relationship also goes into relations' parent / children.
- Relations other than parent/child (related / depends_on / conflicts_with) go only into the frontmatter, not listed in the body.
- When questions are merged: the absorbing page records the absorbed page's file name in merged_from. This history can't be reconstructed — never lose it.

## Formatting (supported in the app's reading view; write it directly in the body)

- Title: the page name (file name without extension) is the title and is shown in the page header; **don't write a level-1 heading `# `** in the body — start at level 2 `##`.
- Math: inline `$E=mc^2$`, block `$$ ... $$`.
- Four kinds of container blocks, wrapped in `:::`, nestable (the outer one gets one more colon):

```
::::grid{cols=2}      # columns: cols defaults to 2, max 4; collapses to one column on narrow screens
:::card               # card: border with rounded corners
**Key point** [[Some Book]]
:::
:::note               # note block: light background + left border
Something to double-check
:::
::::

:::excerpt            # excerpt: quotation style, for verbatim quotes
"A passage from the original"
:::
```

- Image files must live inside this wiki folder (`assets/` under the root is recommended): reference them in the body with `![caption](/assets/xxx.png)` (root-relative) or a page-relative path. png/jpg/gif/webp/svg are supported, up to 10MB each. Absolute paths outside the wiki folder aren't supported and won't display.

## Links (the graph's data contract)

Pages always link to each other with `[[file name]]` (no folder, no extension; `[[file name|display text]]` also works). The graph is drawn entirely from body links and relations — if you don't leave links, the graph is empty, and missing edges leave no trace, so nobody will notice. That's why the four rules below are **hard rules**, not suggestions:

1. **Question page → sources**: key claims in the current answer must link to the source pages that support them.
2. **Question page → concepts/entities**: when the body mentions the name of an existing concept or entity page, use a `[[link]]`, not plain text.
3. **Concept/entity page → sources**: every "what source X says" statement must carry a `[[link]]` to that source page.
4. **Source page → original**: `book_id` in the frontmatter is required (see the frontmatter section) — it is the only data source for the "source → original" edge in the graph.

Together, these four rules keep the chain "original → source summary → question → concept" fully visible in every page's local graph. Each time you finish writing or editing a page, check that all the links it should have are there.

## Filing workflow

1. Read the material (get the original from the app's library, all through one tool, `browse_topics`: with no arguments it lists all topics; pass `topic` to see the sources and pages in that topic; pass `book` to read that source's original text — for long texts, page through with `offset` / `max_chars` until you've read it all; pass `query` to search the whole library by keyword).
2. Write/update the `sources/` source page (including book_id).
3. Update the "current answer" of the matching question pages and re-judge status; when sources disagree, record the other page in conflicts_with and describe the disagreement in the body without settling it yourself.
4. Update the concept/entity pages involved.
5. When a new unanswered question comes up, create a new question page (`status: 未解答`).

## Review-friendly (the human reviews your changes one by one)

- For every rewrite of a question / concept / entity page, the app diffs the changes **block by block** (native topics by top-level TipTap node), and the user chooses "Keep / Revert" for each. So: only touch the paragraphs you're changing — **don't reorder or rewrite unchanged paragraphs along the way**. That creates a screen full of meaningless annotations that bury the real changes.
- Source pages aren't reviewed: written once and final; don't go back and edit them afterward (if a factual error needs fixing, tell the user first).
- **Don't rewrite a change the user reverted in the same way** — a revert is a rejection; next time you meet the same material, write it differently or ask first.

## Ground rules

- Just write the files directly; the app detects the changes and lets the user review them.
- Don't modify raw material; cite the original with its source, and don't copy whole passages.
- Better to leave a question unanswered than to make up an answer.
"##;

/// 列树深度上限：wiki 只有「根 + 分类目录 + 少量子层」的形状，兜住误选到家目录时的失控递归。
const MAX_DEPTH: usize = 8;

/// 正文图片的大小上限：base64 走 IPC 会再胀三分之一，10MB 已经远超正文配图的合理体量。
const IMAGE_MAX_BYTES: u64 = 10 * 1024 * 1024;

// ── 路径安全 ──────────────────────────────────────────────────────────────

/// rel 的形状校验：非空、非绝对路径、每一段都是普通名字（`..`、`.`、盘符一概拒绝）。
/// 前端 validateWikiRel 与此保持同一份口径。
fn check_rel_shape(rel: &str) -> Result<(), String> {
    if rel.trim().is_empty() {
        return Err(tr!("wiki 路径为空", "Wiki path is empty"));
    }
    let p = Path::new(rel);
    if p.is_absolute() || rel.starts_with('/') || rel.starts_with('\\') {
        return Err(tr!("wiki 路径不能是绝对路径", "Wiki path can't be absolute"));
    }
    for comp in p.components() {
        match comp {
            Component::Normal(s) if !s.is_empty() => {}
            _ => return Err(tr!("wiki 路径非法", "Invalid wiki path")),
        }
    }
    Ok(())
}

/// 根目录规范化：必须已存在（用户经 dialog 选的目录），软链一并解开。
fn canonical_root(root: &str) -> Result<PathBuf, String> {
    if root.trim().is_empty() {
        return Err(tr!("wiki 根目录未配置", "Wiki root folder isn't set"));
    }
    fs::canonicalize(root).map_err(|e| tr!("读取 wiki 根目录失败: {e}", "Failed to read wiki root folder: {e}"))
}

/// rel → 绝对路径，并保证落点确实在 root 之下（父目录 canonical 后比对，挡住软链外逃）。
/// `require_md` 为真时只放行 .md（读写只允许 markdown）。目标文件可以不存在，但父目录必须存在。
fn safe_join(root: &str, rel: &str, require_md: bool) -> Result<PathBuf, String> {
    check_rel_shape(rel)?;
    if require_md && !rel.to_ascii_lowercase().ends_with(".md") {
        return Err(tr!("wiki 只支持 .md 文件", "Wiki only supports .md files"));
    }
    let root_c = canonical_root(root)?;
    let target = root_c.join(rel);
    let parent = target.parent().ok_or_else(|| tr!("wiki 路径非法", "Invalid wiki path"))?;
    let parent_c = fs::canonicalize(parent).map_err(|e| tr!("目录不存在: {e}", "Folder not found: {e}"))?;
    if !parent_c.starts_with(&root_c) {
        return Err(tr!("wiki 路径越界", "Wiki path is outside the wiki folder"));
    }
    let name = target
        .file_name()
        .ok_or_else(|| tr!("wiki 路径非法", "Invalid wiki path"))?;
    let resolved = parent_c.join(name);
    // 目标自身是软链时，解开后同样必须在根之下
    if resolved.exists() {
        let self_c = fs::canonicalize(&resolved).map_err(|e| tr!("读取失败: {e}", "Failed to read: {e}"))?;
        if !self_c.starts_with(&root_c) {
            return Err(tr!("wiki 路径越界", "Wiki path is outside the wiki folder"));
        }
    }
    Ok(resolved)
}

/// 只有主题有原生文件；对外仍以 .md 路径标识页面。
fn topic_native_rel(rel: &str) -> Option<String> {
    if !rel.starts_with("questions/") || !rel.to_ascii_lowercase().ends_with(".md") {
        return None;
    }
    Some(format!("{}.tiptap.json", &rel[..rel.len() - 3]))
}

fn topic_native_path(root: &str, rel: &str) -> Result<Option<PathBuf>, String> {
    topic_native_rel(rel).map(|native| safe_join(root, &native, false)).transpose()
}

/// metadata 而非 exists：损坏软链与读取权限错误不能被当成「没有原生文档」。
fn file_present(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(tr!("读取文档状态失败: {e}", "Failed to read document status: {e}")),
    }
}

fn validate_topic_document(content: &str) -> Result<(), String> {
    let value: serde_json::Value = serde_json::from_str(content)
        .map_err(|e| tr!("主题原生文档 JSON 损坏: {e}", "Topic document JSON is corrupted: {e}"))?;
    if value["format"] != "reading-topic"
        || value["version"].as_u64() != Some(1)
        || !value["head"].is_string()
        || value["doc"]["type"] != "doc"
        || !value["doc"]["content"].is_array()
    {
        return Err(tr!("主题原生文档格式无效", "Invalid topic document format"));
    }
    Ok(())
}

fn is_topic_document(content: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(content)
        .map(|value| value["format"] == "reading-topic")
        .unwrap_or(false)
}

/// 临时文件与目标同目录，rename 只在整篇写完后替换，避免读取到半份 JSON。
fn write_topic_document(path: &Path, content: &str) -> Result<(), String> {
    static NEXT_WRITE: AtomicU64 = AtomicU64::new(0);
    let temp = path.with_file_name(format!(
        ".topic-write-{}-{}.tmp",
        std::process::id(), NEXT_WRITE.fetch_add(1, Ordering::Relaxed),
    ));
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&temp)
        .map_err(|e| tr!("创建主题临时文件失败: {e}", "Failed to create temporary topic file: {e}"))?;
    let result = (|| {
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result.map_err(|e| tr!("保存主题原生文档失败: {e}", "Failed to save topic document: {e}"))
}

// ── git（尽力而为，失败只打日志）────────────────────────────────────────────

fn run_git(root: &Path, args: &[&str]) -> Result<String, String> {
    let out = Command::new("git")
        .args(args)
        .current_dir(root)
        .output()
        .map_err(|e| tr!("git 调用失败: {e}", "Failed to run git: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            tr!("git {} 失败", "git {} failed", args.join(" "))
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

/// 提交一次当前工作区。无 .git 先 init；用户没配 git 身份时用 `-c` 兜底身份，
/// 免得 commit 因为 "Please tell me who you are" 直接失败。
/// 全程静默降级：没有可提交内容（空提交）也走这一条，不是错误。
fn git_commit(root: &Path, message: &str) {
    if !root.join(".git").exists() {
        if let Err(e) = run_git(root, &["init"]) {
            eprintln!("[wiki] git init skipped: {e}");
            return;
        }
    }
    if let Err(e) = run_git(root, &["add", "-A"]) {
        eprintln!("[wiki] git add skipped: {e}");
        return;
    }
    if let Err(e) = run_git(
        root,
        &[
            "-c",
            "user.name=wiki",
            "-c",
            "user.email=wiki@local",
            "commit",
            "-m",
            message,
        ],
    ) {
        eprintln!("[wiki] git commit skipped: {e}");
    }
}

// ── 命令 ──────────────────────────────────────────────────────────────────

/// 幂等播种骨架：缺什么补什么，已存在的文件一个字节都不动。末尾提交一次。
/// `lang` 只决定缺失时补写哪一版规范文件："en" 写英文版，其余或缺省写中文版。
#[tauri::command]
pub fn wiki_seed(root: String, lang: Option<String>) -> Result<(), String> {
    let root_c = canonical_root(&root)?;
    let files = if lang.as_deref() == Some("en") { SEED_FILES_EN } else { SEED_FILES };
    for (name, body) in files {
        let path = root_c.join(name);
        if !path.exists() {
            fs::write(&path, body).map_err(|e| tr!("写入 {name} 失败: {e}", "Failed to write {name}: {e}"))?;
        }
    }
    for dir in SEED_DIRS {
        let path = root_c.join(dir);
        fs::create_dir_all(&path).map_err(|e| tr!("创建 {dir} 失败: {e}", "Failed to create {dir}: {e}"))?;
        // 空目录进不了 git，各放一枚 .gitkeep（列树时跳过）
        let keep = path.join(".gitkeep");
        if !keep.exists() {
            fs::write(&keep, "").map_err(|e| tr!("创建 {dir}/.gitkeep 失败: {e}", "Failed to create {dir}/.gitkeep: {e}"))?;
        }
    }
    git_commit(&root_c, "wiki: 初始化知识库骨架"); // i18n-exception: git 提交信息写进用户 wiki 的历史，是数据不是界面
    Ok(())
}

/// 递归列出页面，主题 JSON 映射为 .md 并遮蔽同名迁移备份。隐藏项跳过；
/// 单个子目录读失败不打断整棵树（权限问题不该让整个侧栏空掉）。
#[tauri::command]
pub fn wiki_list_tree(root: String) -> Result<Vec<WikiEntry>, String> {
    let root_c = canonical_root(&root)?;
    let mut out = Vec::new();
    walk(&root_c, "", 0, &mut out);
    Ok(out)
}

fn walk(dir: &Path, prefix: &str, depth: usize, out: &mut Vec<WikiEntry>) {
    if depth >= MAX_DEPTH {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let rel_path = if prefix.is_empty() {
            name.clone()
        } else {
            format!("{prefix}/{name}")
        };
        let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
        if is_dir {
            out.push(WikiEntry { rel_path: rel_path.clone(), name, is_dir: true, mtime_ms: None });
            walk(&entry.path(), &rel_path, depth + 1, out);
        } else if rel_path.starts_with("questions/") && name.ends_with(".tiptap.json") {
            let rel_path = format!("{}.md", rel_path.strip_suffix(".tiptap.json").unwrap());
            let name = format!("{}.md", name.strip_suffix(".tiptap.json").unwrap());
            let mtime_ms = mtime_millis(&entry.path());
            out.push(WikiEntry { rel_path, name, is_dir: false, mtime_ms });
        } else if name.to_ascii_lowercase().ends_with(".md") {
            if topic_native_rel(&rel_path).is_some()
                && file_present(&entry.path().with_extension("tiptap.json")).unwrap_or(false)
            {
                continue;
            }
            let mtime_ms = mtime_millis(&entry.path());
            out.push(WikiEntry { rel_path, name, is_dir: false, mtime_ms });
        }
    }
}

/// 文件修改时间（毫秒）。平台不支持、时间早于纪元或读不到元数据一律 None——
/// 前端拿不到就退回「创建日」，不是错误。
fn mtime_millis(path: &Path) -> Option<u64> {
    let modified = fs::metadata(path).ok()?.modified().ok()?;
    let since_epoch = modified.duration_since(std::time::UNIX_EPOCH).ok()?;
    Some(since_epoch.as_millis() as u64)
}

#[tauri::command]
pub fn wiki_read_file(root: String, rel: String) -> Result<String, String> {
    let path = safe_join(&root, &rel, true)?;
    if let Some(native) = topic_native_path(&root, &rel)? {
        if file_present(&native)? {
            let content = fs::read_to_string(native).map_err(|e| tr!("读取 {rel} 失败: {e}", "Failed to read {rel}: {e}"))?;
            validate_topic_document(&content)?;
            return Ok(content);
        }
    }
    fs::read_to_string(&path).map_err(|e| tr!("读取 {rel} 失败: {e}", "Failed to read {rel}: {e}"))
}

/// 写入，默认顺手提交一次。git 失败不影响写入结果（见 git_commit）。
///
/// `commit: false` 只落盘不提交，给编辑器的自动保存用：连续敲字每秒都要写盘保命，
/// 但一次编辑会话该只留一个提交，提交由前端在停笔后单独调 `wiki_commit` 触发。
/// 不传（None）= 提交，老调用方行为不变。
#[tauri::command]
pub fn wiki_write_file(
    root: String,
    rel: String,
    content: String,
    commit: Option<bool>,
) -> Result<(), String> {
    let path = safe_join(&root, &rel, true)?;
    let native = topic_native_path(&root, &rel)?;
    if is_topic_document(&content) {
        let native = native.ok_or_else(|| tr!("原生文档仅支持学习主题", "Native documents are only supported for topics"))?;
        validate_topic_document(&content)?;
        write_topic_document(&native, &content)?;
    } else {
        if let Some(native) = native {
            if file_present(&native)? {
                return Err(tr!("主题已使用原生文档，不能写入 Markdown", "This topic uses a native document; Markdown can't be written to it"));
            }
        }
        fs::write(&path, content).map_err(|e| tr!("写入 {rel} 失败: {e}", "Failed to write {rel}: {e}"))?;
    }
    if commit.unwrap_or(true) {
        let root_c = canonical_root(&root)?;
        git_commit(&root_c, &format!("wiki: 更新 {rel}")); // i18n-exception: git 提交信息写进用户 wiki 的历史，是数据不是界面
    }
    Ok(())
}

/// 单独提交一次工作区（`git add -A` 是全量的，落盘了还没提交的内容一并进去）。
/// 供自动保存在停笔／离开页面时收尾用。没有待提交内容时是一次空转，不是错误。
#[tauri::command]
pub fn wiki_commit(root: String, rel: Option<String>) -> Result<(), String> {
    let root_c = canonical_root(&root)?;
    let message = match rel.as_deref() {
        Some(r) if !r.is_empty() => format!("wiki: 更新 {r}"), // i18n-exception: git 提交信息写进用户 wiki 的历史，是数据不是界面
        _ => "wiki: 更新".to_string(), // i18n-exception: 同上，git 提交信息
    };
    git_commit(&root_c, &message);
    Ok(())
}

/// 建一个根下的子目录（幂等，已存在就什么都不做）。
/// 新建页面前用来兜住「目录还不在」——wiki_create_file 要求父目录已存在，而输出文档
/// 落在骨架之外的 `输出/`，不由播种负责。目录名只收单段普通名字，`..`/多段一律拒。
#[tauri::command]
pub fn wiki_ensure_dir(root: String, dir: String) -> Result<(), String> {
    check_rel_shape(&dir)?;
    if dir.contains('/') || dir.contains('\\') {
        return Err(tr!("只支持根下的一级目录", "Only top-level folders under the root are supported"));
    }
    let root_c = canonical_root(&root)?;
    fs::create_dir_all(root_c.join(&dir)).map_err(|e| tr!("创建 {dir} 失败: {e}", "Failed to create {dir}: {e}"))
}

/// 新建页面：父目录须已存在（safe_join 保证），重名直接报错，不覆盖既有内容。
#[tauri::command]
pub fn wiki_create_file(root: String, rel: String, content: String) -> Result<(), String> {
    let path = safe_join(&root, &rel, true)?;
    let native = topic_native_path(&root, &rel)?;
    if file_present(&path)? || native.as_ref().map(|p| file_present(p)).transpose()?.unwrap_or(false) {
        return Err(tr!("{rel} 已存在", "{rel} already exists"));
    }
    if is_topic_document(&content) {
        let native = native.ok_or_else(|| tr!("原生文档仅支持学习主题", "Native documents are only supported for topics"))?;
        validate_topic_document(&content)?;
        write_topic_document(&native, &content)?;
    } else {
        fs::write(&path, content).map_err(|e| tr!("新建 {rel} 失败: {e}", "Failed to create {rel}: {e}"))?;
    }
    let root_c = canonical_root(&root)?;
    git_commit(&root_c, &format!("wiki: 新建 {rel}")); // i18n-exception: git 提交信息写进用户 wiki 的历史，是数据不是界面
    Ok(())
}

/// 删除逻辑页面与同名迁移备份；先删备份，失败时仍可读取原生文档。
#[tauri::command]
pub fn wiki_delete_file(root: String, rel: String) -> Result<(), String> {
    let path = safe_join(&root, &rel, true)?;
    let native = topic_native_path(&root, &rel)?;
    let has_legacy = file_present(&path)?;
    let has_native = native.as_ref().map(|p| file_present(p)).transpose()?.unwrap_or(false);
    if !has_legacy && !has_native {
        return Err(tr!("{rel} 不存在", "{rel} doesn't exist"));
    }
    if has_legacy {
        fs::remove_file(&path).map_err(|e| tr!("删除 {rel} 失败: {e}", "Failed to delete {rel}: {e}"))?;
    }
    if has_native {
        fs::remove_file(native.unwrap()).map_err(|e| tr!("删除 {rel} 失败: {e}", "Failed to delete {rel}: {e}"))?;
    }
    let root_c = canonical_root(&root)?;
    git_commit(&root_c, &format!("wiki: 删除 {rel}")); // i18n-exception: git 提交信息写进用户 wiki 的历史，是数据不是界面
    Ok(())
}

/// 正文里的本地图片：读盘 → base64，前端拼成 data URL 塞进 <img>。
/// 不走 asset 协议——它的 scope 是编译期静态白名单，覆不住用户运行时自选的 wiki 根（见文件头）。
/// 路径守卫与 .md 那几个命令同一条（safe_join），只是放行非 .md、另按扩展名白名单收口。
#[tauri::command]
pub fn wiki_read_image(root: String, rel: String) -> Result<WikiImageData, String> {
    let mime = image_mime(&rel).ok_or_else(|| tr!("不支持的图片格式: {rel}", "Unsupported image format: {rel}"))?;
    let path = safe_join(&root, &rel, false)?;
    let meta = fs::metadata(&path).map_err(|e| tr!("读取 {rel} 失败: {e}", "Failed to read {rel}: {e}"))?;
    if !meta.is_file() {
        return Err(tr!("{rel} 不是文件", "{rel} is not a file"));
    }
    if meta.len() > IMAGE_MAX_BYTES {
        return Err(tr!("图片超过 10MB: {rel}", "Image exceeds 10 MB: {rel}"));
    }
    let bytes = fs::read(&path).map_err(|e| tr!("读取 {rel} 失败: {e}", "Failed to read {rel}: {e}"))?;
    Ok(WikiImageData {
        mime: mime.to_string(),
        data: BASE64.encode(bytes),
    })
}

/// 图片扩展名白名单 → mime。名单之外一律拒，不去猜内容。
fn image_mime(rel: &str) -> Option<&'static str> {
    let ext = Path::new(rel)
        .extension()?
        .to_string_lossy()
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOPIC_DOCUMENT: &str = r#"{"format":"reading-topic","version":1,"head":"---\nstatus: 未解答\n---\n\n","doc":{"type":"doc","content":[{"type":"paragraph","attrs":{"blockId":"abc123"},"content":[{"type":"text","text":"原生正文","marks":[{"type":"bold"}]}]}]}}"#;

    fn topic_root() -> (PathBuf, String) {
        static NEXT_TEST: AtomicU64 = AtomicU64::new(0);
        let root = std::env::temp_dir().join(format!(
            "wiki-topic-test-{}-{}", std::process::id(), NEXT_TEST.fetch_add(1, Ordering::Relaxed),
        ));
        fs::create_dir_all(root.join("questions")).unwrap();
        fs::create_dir_all(root.join("concepts")).unwrap();
        let r = root.to_string_lossy().to_string();
        (root, r)
    }

    #[test]
    fn topic_migration_keeps_markdown_backup_and_reads_native_exactly() {
        let (root, r) = topic_root();
        fs::write(root.join("questions/a.md"), "旧 Markdown").unwrap();
        assert_eq!(wiki_read_file(r.clone(), "questions/a.md".into()).unwrap(), "旧 Markdown");

        wiki_write_file(r.clone(), "questions/a.md".into(), TOPIC_DOCUMENT.into(), Some(false)).unwrap();
        assert_eq!(fs::read_to_string(root.join("questions/a.md")).unwrap(), "旧 Markdown");
        assert_eq!(wiki_read_file(r.clone(), "questions/a.md".into()).unwrap(), TOPIC_DOCUMENT);
        let updated = TOPIC_DOCUMENT.replace("原生正文", "新正文");
        wiki_write_file(r.clone(), "questions/a.md".into(), updated.clone(), Some(false)).unwrap();
        assert_eq!(wiki_read_file(r.clone(), "questions/a.md".into()).unwrap(), updated);
        assert!(wiki_write_file(r.clone(), "questions/a.md".into(), "旧写入".into(), Some(false)).is_err());
        assert!(wiki_read_file(r, "questions/a.tiptap.json".into()).is_err());
        assert!(fs::read_dir(root.join("questions")).unwrap().all(|entry| !entry.unwrap().file_name().to_string_lossy().starts_with('.')));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn topic_tree_deduplicates_native_and_uses_native_mtime() {
        let (root, r) = topic_root();
        fs::write(root.join("questions/a.md"), "旧正文").unwrap();
        fs::write(root.join("questions/a.tiptap.json"), TOPIC_DOCUMENT).unwrap();
        fs::write(root.join("questions/b.tiptap.json"), TOPIC_DOCUMENT).unwrap();
        fs::write(root.join("questions/legacy.md"), "旧主题").unwrap();
        fs::write(root.join("concepts/ignored.tiptap.json"), TOPIC_DOCUMENT).unwrap();

        let tree = wiki_list_tree(r).unwrap();
        let pages: Vec<_> = tree.iter().filter(|e| !e.is_dir).collect();
        assert_eq!(pages.len(), 3);
        let a = pages.iter().find(|e| e.rel_path == "questions/a.md").unwrap();
        assert_eq!(a.name, "a.md");
        assert_eq!(a.mtime_ms, mtime_millis(&root.join("questions/a.tiptap.json")));
        assert!(pages.iter().any(|e| e.rel_path == "questions/b.md"));
        assert!(pages.iter().any(|e| e.rel_path == "questions/legacy.md"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn topic_corruption_and_invalid_envelopes_never_fall_back() {
        let (root, r) = topic_root();
        fs::write(root.join("questions/a.md"), "不能回退的旧正文").unwrap();
        let native = root.join("questions/a.tiptap.json");
        for invalid in [
            "{broken".to_string(),
            TOPIC_DOCUMENT.replace("reading-topic", "other"),
            TOPIC_DOCUMENT.replace("\"version\":1", "\"version\":2"),
            TOPIC_DOCUMENT.replace("\"head\":", "\"missing_head\":"),
            TOPIC_DOCUMENT.replace("\"type\":\"doc\"", "\"type\":\"paragraph\""),
            TOPIC_DOCUMENT.replace("\"content\":[{", "\"not_content\":[{"),
        ] {
            fs::write(&native, invalid).unwrap();
            assert!(wiki_read_file(r.clone(), "questions/a.md".into()).is_err());
            assert!(wiki_write_file(r.clone(), "questions/a.md".into(), "Markdown".into(), Some(false)).is_err());
        }
        fs::remove_file(&native).unwrap();
        fs::create_dir(&native).unwrap();
        assert!(wiki_read_file(r, "questions/a.md".into()).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn topic_create_detects_both_formats_and_commits_native() {
        let (root, r) = topic_root();
        wiki_create_file(r.clone(), "questions/a.md".into(), TOPIC_DOCUMENT.into()).unwrap();
        assert!(!root.join("questions/a.md").exists());
        assert_eq!(wiki_read_file(r.clone(), "questions/a.md".into()).unwrap(), TOPIC_DOCUMENT);
        assert!(wiki_create_file(r.clone(), "questions/a.md".into(), "Markdown".into()).is_err());
        fs::write(root.join("questions/legacy.md"), "旧正文").unwrap();
        assert!(wiki_create_file(r.clone(), "questions/legacy.md".into(), TOPIC_DOCUMENT.into()).is_err());
        assert!(wiki_create_file(r.clone(), "concepts/a.md".into(), TOPIC_DOCUMENT.into()).is_err());
        assert!(wiki_create_file(r.clone(), "questions/b.md".into(), TOPIC_DOCUMENT.replace("\"version\":1", "\"version\":2")).is_err());
        assert!(!root.join("questions/b.tiptap.json").exists());
        assert_eq!(run_git(&root, &["show", "HEAD:questions/a.tiptap.json"]).unwrap(), TOPIC_DOCUMENT);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn topic_delete_removes_native_and_backup_without_resurrection() {
        let (root, r) = topic_root();
        fs::write(root.join("questions/a.md"), "旧正文").unwrap();
        fs::write(root.join("questions/a.tiptap.json"), TOPIC_DOCUMENT).unwrap();
        wiki_delete_file(r.clone(), "questions/a.md".into()).unwrap();
        assert!(!root.join("questions/a.md").exists());
        assert!(!root.join("questions/a.tiptap.json").exists());
        assert!(wiki_read_file(r.clone(), "questions/a.md".into()).is_err());
        assert!(wiki_delete_file(r.clone(), "questions/a.md".into()).is_err());
        wiki_create_file(r.clone(), "questions/a.md".into(), TOPIC_DOCUMENT.into()).unwrap();
        wiki_delete_file(r.clone(), "questions/a.md".into()).unwrap();
        fs::write(root.join("concepts/a.md"), "普通正文").unwrap();
        wiki_delete_file(r, "concepts/a.md".into()).unwrap();
        assert!(!root.join("concepts/a.md").exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn topic_native_symlink_cannot_escape_or_fall_back() {
        let (root, r) = topic_root();
        let outside = root.with_extension("outside");
        fs::write(&outside, TOPIC_DOCUMENT).unwrap();
        fs::write(root.join("questions/a.md"), "旧正文").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("questions/a.tiptap.json")).unwrap();
        assert!(wiki_read_file(r.clone(), "questions/a.md".into()).is_err());
        assert!(wiki_write_file(r.clone(), "questions/a.md".into(), TOPIC_DOCUMENT.into(), Some(false)).is_err());
        assert!(wiki_delete_file(r.clone(), "questions/a.md".into()).is_err());
        fs::remove_file(&outside).unwrap();
        assert!(wiki_read_file(r, "questions/a.md".into()).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    fn tmp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("wiki-test-{}", std::process::id()));
        fs::create_dir_all(dir.join("concepts")).unwrap();
        dir
    }

    #[test]
    fn rejects_parent_traversal_and_absolute() {
        assert!(check_rel_shape("../x.md").is_err());
        assert!(check_rel_shape("concepts/../../x.md").is_err());
        assert!(check_rel_shape("/etc/passwd.md").is_err());
        assert!(check_rel_shape("./x.md").is_err());
        assert!(check_rel_shape("").is_err());
        assert!(check_rel_shape("concepts/a.md").is_ok());
    }

    #[test]
    fn safe_join_requires_md_and_stays_in_root() {
        let root = tmp_root();
        let r = root.to_string_lossy().to_string();
        assert!(safe_join(&r, "notes.txt", true).is_err());
        assert!(safe_join(&r, "../escape.md", true).is_err());
        let ok = safe_join(&r, "concepts/a.md", true).unwrap();
        assert!(ok.starts_with(fs::canonicalize(&root).unwrap()));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn ensure_dir_is_idempotent_and_single_segment() {
        let root = std::env::temp_dir().join(format!("wiki-dir-test-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let r = root.to_string_lossy().to_string();

        assert!(wiki_ensure_dir(r.clone(), "输出".into()).is_ok());
        assert!(root.join("输出").is_dir());
        // 再来一次仍是 ok（幂等）
        assert!(wiki_ensure_dir(r.clone(), "输出".into()).is_ok());

        assert!(wiki_ensure_dir(r.clone(), "a/b".into()).is_err());
        assert!(wiki_ensure_dir(r.clone(), "..".into()).is_err());
        assert!(wiki_ensure_dir(r, "".into()).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn image_mime_whitelist() {
        assert_eq!(image_mime("assets/a.PNG"), Some("image/png"));
        assert_eq!(image_mime("a.jpg"), Some("image/jpeg"));
        assert_eq!(image_mime("a.jpeg"), Some("image/jpeg"));
        assert_eq!(image_mime("a.gif"), Some("image/gif"));
        assert_eq!(image_mime("a.webp"), Some("image/webp"));
        assert_eq!(image_mime("a.svg"), Some("image/svg+xml"));
        assert_eq!(image_mime("a.pdf"), None);
        assert_eq!(image_mime("a"), None);
    }

    #[test]
    fn read_image_guards_and_encodes() {
        let root = std::env::temp_dir().join(format!("wiki-img-test-{}", std::process::id()));
        fs::create_dir_all(root.join("assets")).unwrap();
        let r = root.to_string_lossy().to_string();
        fs::write(root.join("assets/a.png"), b"\x89PNG\r\n").unwrap();

        let img = wiki_read_image(r.clone(), "assets/a.png".into()).unwrap();
        assert_eq!(img.mime, "image/png");
        assert_eq!(BASE64.decode(img.data).unwrap(), b"\x89PNG\r\n");

        assert!(wiki_read_image(r.clone(), "../a.png".into()).is_err());
        assert!(wiki_read_image(r.clone(), "/etc/hosts.png".into()).is_err());
        assert!(wiki_read_image(r.clone(), "assets/a.exe".into()).is_err());
        // 扩展名对但落点是目录
        fs::create_dir_all(root.join("assets/dir.png")).unwrap();
        assert!(wiki_read_image(r.clone(), "assets/dir.png".into()).is_err());
        assert!(wiki_read_image(r, "assets/missing.png".into()).is_err());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn seed_picks_claude_md_by_lang_and_never_overwrites() {
        let (en_root, en) = topic_root();
        wiki_seed(en.clone(), Some("en".into())).unwrap();
        assert_eq!(fs::read_to_string(en_root.join("CLAUDE.md")).unwrap(), SEED_CLAUDE_EN);
        assert!(en_root.join("sources/.gitkeep").exists());
        // 已存在的规范文件换语言补播也不覆盖
        wiki_seed(en.clone(), None).unwrap();
        assert_eq!(fs::read_to_string(en_root.join("CLAUDE.md")).unwrap(), SEED_CLAUDE_EN);
        let _ = fs::remove_dir_all(&en_root);

        let (zh_root, zh) = topic_root();
        wiki_seed(zh.clone(), None).unwrap();
        assert_eq!(fs::read_to_string(zh_root.join("CLAUDE.md")).unwrap(), SEED_CLAUDE);
        wiki_seed(zh.clone(), Some("en".into())).unwrap();
        assert_eq!(fs::read_to_string(zh_root.join("CLAUDE.md")).unwrap(), SEED_CLAUDE);
        let _ = fs::remove_dir_all(&zh_root);

        let (other_root, other) = topic_root();
        wiki_seed(other, Some("fr".into())).unwrap();
        assert_eq!(fs::read_to_string(other_root.join("CLAUDE.md")).unwrap(), SEED_CLAUDE);
        let _ = fs::remove_dir_all(&other_root);
    }

    #[test]
    fn english_seed_keeps_machine_values_verbatim() {
        for value in ["未解答", "部分回答", "已回答", "reading-topic", "译：", "book_id", "conflicts_with", "browse_topics"] {
            assert!(SEED_CLAUDE_EN.contains(value), "SEED_CLAUDE_EN lost {value}");
        }
        for dir in SEED_DIRS {
            assert!(SEED_CLAUDE_EN.contains(&format!("`{dir}/`")), "SEED_CLAUDE_EN lost {dir}/");
        }
    }
}
