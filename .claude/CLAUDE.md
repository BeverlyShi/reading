# CLAUDE.md

本文件为 Claude Code 在此代码库中工作时提供指导。**本文件只做索引，模块细节在 docs/architecture/ 按需查阅。**

## 重要协作须知

**本项目的主要开发者是一个没有技术背景的产品经理。** 开发前必须先充分讨论产品方案和技术方案，获得明确许可后再动手写代码。

## 项目概述

macOS 深度阅读应用（Tauri 2 + React 19 + TS + Tailwind v4 + Zustand + SQLite）。核心形态：内容库（书/文章/播客/视频）→ 研究画布（AI 对话提炼结论卡）→ 多格式阅读器。脑图与 KG 功能已全部下线，画布是唯一知识可视化载体。当前活跃开发区：画布结论卡（BEV-294）。

## 架构地图（详情按需查阅对应文档，不要盲扫代码）

- `docs/architecture/canvas.md` —— 研究画布：结论卡/版式/岛/簇、编辑模式、对话↔画布联动。**改 ConversationCanvas、ChatPanel 落卡、canvasStore 时先读**
- `docs/architecture/reader.md` —— 四格式阅读器、CFI、选区/翻译气泡、嵌入模式。**改阅读体验、useEpub、选区交互时先读**
- `docs/architecture/data-model.md` —— 全部表清单（v43）、17 个 Rust 命令、前端 SQL vs Rust 分界。**加字段、改表、动删除逻辑前必读**
- `docs/architecture/services-ai.md` —— 3 家 AI 服务商链路、30+ 服务文件分组、容错哲学。**改 AI 调用、prompt、导入流水线时先读**
- `docs/architecture/state-navigation.md` —— 全部 stores/hooks、页面路由、导航栈约束。**加页面、改跨面板通信、动 store 时先读**
- `docs/architecture/bookshelf-import.md` —— 书架、内容导入解析、语义索引流水线、主题分类。**改导入、书架、主题逻辑时先读**
- `docs/architecture/build-release.md` —— 构建打包、tauri.conf.json、capabilities 权限、安全隐患清单。**动 CI、打包、App 权限时先读**
- `docs/architecture/design-spec.md` —— 设计规范：色彩 token、字号 7 档、圆角 6 档、间距/阴影/动效。**写任何 UI、改任何颜色/字号/圆角前必读；违反规范的写法视为 bug**

## 改动热区（大文件/高耦合，只读相关片段，勿顺手重构）

- 画布 `ConversationCanvas/`—— 活跃开发区，多功能共用。已按领域拆分：`index.tsx`（外壳）+ `CanvasInner.tsx`（编排 ~540 行）+ `hooks/*` 12 个单职能 hook + `CanvasOverlays.tsx`。**改画布逻辑先定位到对应 hook**（见 canvas.md）；本目录配 eslint exhaustive-deps 门禁，改 hook 后须跑 `pnpm exec eslint` 无新 missing 依赖。`ConclusionCardNode.tsx`（~1040 行，目录内最大文件）同为热区
- `useEpub.ts`（40KB）—— 阅读器核心，改后必须回归翻页/选区/高亮
- `ReaderPage/` —— 已由单文件拆为目录（容器 hook `useReaderPage.ts` 集中编排 + 视图组件纯渲染）；编排改动集中在 `useReaderPage.ts`，注意 useEpub 的「进出参数环」与子 hook 调用顺序不可乱

**硬规则：改动某模块代码时，必须同步更新对应架构文档（含头部「最后核实」日期）。文档与代码不一致时以代码为准并立即修正文档。**

push 前置钩子（**两级**，逻辑在 `.claude/hooks/doc-sync-check.sh`，同时被 Claude Code 钩子 `check-doc-sync.sh` 与真 git 钩子 `.githooks/pre-push` 共用，故人肉终端 push 也拦得住；`pnpm install` 会自动 `git config core.hooksPath .githooks`）：

- **第一级 · 硬拦**：改了 `src/`/`src-tauri/` 代码却一个架构文档（`docs/architecture/*.md` 或本文件）都没碰 → 直接拦 `git push`。
- **第二级 · 仅警告**：按下方「模块→文档」映射，改了某模块但对应那份文档没同步 → 打印提示、放行不拦（映射难免不完美，故只提醒）。
- 豁免：`SKIP_DOC_CHECK=1 git push ...`，并向用户说明理由。**豁免不等于文档可以不管**——盖「最后核实」日期戳 ≠ 真核对过，钩子只防"忘了动文档"，防不了"动错/动漏"，实质正确性仍靠人。

模块→文档映射（改映射同步改 `doc-sync-check.sh` 的 `expected_docs`）：`ConversationCanvas/`·`ChatPanel/`·画布 store→canvas.md｜`ReaderPage/`·`useEpub`·各阅读器→reader.md｜`db.ts`·`src-tauri/`（整目录，抗拆分）→data-model.md｜AI 服务→services-ai.md｜`stores/`·`hooks/`·路由→state-navigation.md｜书架·导入·`parsers/`→bookshelf-import.md｜`tauri.conf.json`·`capabilities/`→build-release.md。

## 模型与子代理分工（advisor 模式）

**主会话是顾问/编排者，不是打字员**：负责和产品经理讨论方案、拆解计划、审查子代理产出，不亲自写大段代码。模型选择：日常开发主会话用 Sonnet 5；方案设计、技术评审、疑难诊断由用户手动 `/model` 切 Fable 5 或 Opus——切到贵模型时上述「只编排不亲写」纪律必须更严格执行。

子代理分工（定义在 `.claude/agents/`）：

- `code-writer`（sonnet）—— 计划定稿后照计划实施。派发时必须把完整计划写进 prompt（它看不到主会话历史）；热区文件或疑难任务用 model 参数临时升 opus。
- `code-reader`（haiku）—— 只读定位/理解代码，见下方「代码探索规则」。
- `tech-architect-reviewer`（opus）—— 技术评审、架构设计、面向产品经理的技术解释。评审是全流程最值得花钱的关口，故用强模型。

**收工核验**：子代理回报不可尽信（有谎报「文档已提交」的前科），主会话收工前必查 `git status`/`git diff` 与自检输出。

## 代码探索规则（控制 token 消耗）

- **纯定位/读懂代码的任务（不改代码）一律派 `code-reader` 子代理（跑在 haiku 上），不要用主会话（Opus）读。** 例：「X 在哪实现」「这块怎么跑的」「谁调用了 Y」。它先走 codegraph、只回报结论+`文件:行号`，是当前最省 token 的读代码方式。
- 架构/定位类问题优先用 codegraph MCP（`codegraph_explore` / `codegraph_search`），禁止直接派 Explore 子代理全库扫描。
- codegraph 覆盖不到的（配置、文档）用限定目录的定向 Grep/Read。
- **索引维护**：codegraph 是快照。已建索引（`.codegraph/`，不入库）；Edit/Write 后有 PostToolUse 钩子（`.claude/hooks/codegraph-sync.sh`）自动后台增量 `codegraph sync`。若查询结果明显滞后于最新代码，手动跑一次 `codegraph sync`；索引损坏则 `codegraph init` 重建。

## 构建命令

```bash
pnpm tauri dev        # 开发模式（热重载）
pnpm dev              # 仅前端
pnpm tsc --noEmit     # 类型检查
```

CI：`.github/workflows/ci.yml` 在每个 PR 和 main push 上跑 tsc + ESLint 门禁 + vitest（约 2-3 分钟，不碰 Tauri 打包）——这是合并前的机器兜底，本地自检谎报到这里会被拦下。收工/提交前可跑 `/wrap-up` 技能本地预检同一套检查 + doc-sync 预演。签名打包仍为规划项，详见 build-release.md。

## 全局工程约束

- 位置标识只用 CFI（EPUB）或 `page:N`/`para:N`（非 EPUB），禁止裸页码/字符偏移。
- 数据库迁移只在 `src/services/db.ts` 的 MIGRATIONS 追加，禁止修改已有版本。
- Tauri-only 能力（fs/Keychain/原生 HTTP）必须用 `src/services/env.ts` 的 `isTauri()` 分支。
- API Key 一律存 macOS Keychain（`get_api_key`/`set_api_key`），禁止入库/入代码。

## 文件体积与拆分规则（防巨型文件）

- **写代码前**：若预计单个 `.tsx`/`.ts` 会超过 300 行，先说明拆分方案（分几个文件、各自职责）再动手，不许闷头写成一个大文件。
- **改代码时**：现有文件超过 400 行且你要往里加功能，先停下来和产品经理讨论「加进去还是先拆」，不许默默继续堆。
- 新建组件默认独立成文件；一个文件只放一个主组件 + 它的私有子组件。重逻辑（派生态/副作用/事件处理）下沉到单职能 hook，视图组件保持纯渲染。
- 拆分范例照抄已有目录：`ReaderPage/`（容器 hook `useReaderPage` 编排 + 视图组件）、`ConversationCanvas/`（外壳 + `CanvasInner` 编排 + `hooks/*` 单职能 hook + 浮层）、`ChatPanel/`（容器 hook + 域 hook + 纯逻辑模块）。
- **拆分是纯搬家、零行为改动的高风险操作**：必须单独成 commit/PR，与新功能分开做、分开测；改 hook 后跑 `pnpm exec eslint` 确认无新 missing 依赖。
