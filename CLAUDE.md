# 开发流程与门禁

架构内容见文末 `docs/architecture/` 链接，本文件只讲流程与门禁。

## 子 agent 分工

- **读代码 / 找代码**：派 `scout`（haiku），主线不要自己大范围翻文件。
- **写代码**：派 `implementer`（定义默认 Opus + medium，不用再传 model）。方案讨论清楚后再派，prompt 里带完整方案。
  难的批次（数据迁移、核心状态逻辑、并发，或 medium 版返工过一次）改派 `implementer-deep`（Opus + high）——
  派子 agent 只能临时换模型、不能临时换推理强度，所以高档单独一个定义。
- **跑测试 / 查测试失败**：派 `test-runner`，让它吸收几千行日志，只回失败摘要和根因。

其中只有 `test-runner` 随仓库走（`.claude/agents/`）；`scout`、`implementer`、`implementer-deep`、`consultant`、
`code-review` 和 `/ship` skill 都放在开发者全局 `~/.claude/`，换机器 clone 本仓库不会自带，
需要另行同步。

## 分支模型

单人开发，但**走 PR 合入为主流**：`pnpm dev:branch <分支>`（落在 `.claude/worktrees/<分支>`）
开 worktree 开发 → `pnpm sw <分支>` 切预览 app 的码，人肉验收 → 验收通过后 `/ship`：push 分支
→ 开 PR → **PR 的 CI 绿了才合入 main** → 清理 worktree / 本地分支 / 远端分支 → 用户自己
`pnpm sw main` 切回预览。

PR 在这里不是为了 review（没人 review），是为了**把 CI 变成合并前门禁**：main 永远不带着红。
用 `--merge` 保持 `merge: 中文描述` 的 no-ff 历史形状，不用 squash。

唯一例外：一行文档、typo 这类小改动可以直接在 main 上 commit + push，不必开分支。但这条路径
没有前置门禁，push 后必须 `gh run watch` 确认 CI（见下）。

## 两道门禁

1. `.githooks/pre-push`（本地，拦在 push 之前）：跑 `pnpm tsc --noEmit` + **只跑这次改动
   牵连到的测试**（`vitest related`，按 import 关系反查；改到 `packages/core` 另在 core 包里反查）。
   改了配置 / 依赖 / 测试环境 / 门禁本身（package.json、lock、tsconfig、vitest/vite 配置、
   test-setup、`.githooks/`、`.github/`）牵连面算不出来，退回全量 `pnpm test`；`FULL_TESTS=1 git push ...`
   强制全量。纯文档/非代码改动跳过检查。逃生口 `SKIP_CHECKS=1 git push ...`。
2. GitHub Actions CI（`.github/workflows/ci.yml`，远端）：`push: main` 与 `pull_request`
   触发，跑 tsc + **全量** `pnpm test`，是合入前的硬门禁；也兜住「只在 CI 环境才暴露」的问题
   （比如本地有 `.env` 掩盖了缺失的环境变量，CI 没有就会红）。

为什么本地不跑全量：全量与 CI 重复，几个 worktree 同时开发时还互相抢 CPU、按 5 秒超时误报
（2026-10-10 合 PR#696 时连着两次被无关用例超时拦下）。按 import 反查会漏掉少数间接依赖
（靠 mock 连着的测试），漏掉的在 PR 的 CI 上红，合入前照样拦得住。

两者不是互相替代——pre-push 只是早一点发现问题，挡不住只在纯净 CI 环境才出现的问题。所以走
`/ship` 时必须**在合入前**用 `gh pr checks --watch` 确认 PR 的 CI 结论，绿了才 merge；直改
main 的例外路径没有 PR，则 push 后必须 `gh run watch` 确认。**CI 红了必须立刻修，不允许带着
红继续推进**：曾经 `tests/embeddingService.test.ts` 隐式依赖本机 `.env`，CI 连续红了 12 次、
5 天没人发现，就是没人看 CI 状态的后果。

注意：仓库是免费计划下的 private repo，GitHub 的 branch protection 和 ruleset 都用不了
（API 直接 403，`--auto` 合并同理不可用），**没有服务器端强制**——PR 门禁完全靠 `/ship` 的流程
纪律，别绕过去手动合。

改 `.github/workflows/*` 不能走本地 merge 直推 main 的常规流程——推开发分支不触发 CI，改动
等于没验证就上线；要么开 PR 用 `pull_request` 触发验证，要么合入后用 `gh workflow run CI
--ref <分支>` 手动跑一遍。

## 测试必须自足

测试不依赖 `.env`、不依赖开发者本机状态。需要环境变量（`import.meta.env.VITE_*`）的一律在
`vitest.config.ts` 的 `test.env` 里给桩值，不要指望本机 `.env` 兜底。

worktree 开发目录里天然没有 `.env`（gitignore，纯净检出），所以**在 worktree 内跑
全量 `pnpm test` 约等于跑 CI**——这是验证「push 后 CI 会不会绿」最快的办法，不用真推一次去看。

## 常用命令

- `pnpm test` — 跑全部单元测试（vitest）
- `pnpm vitest related --run <文件…>` — 只跑这些文件牵连到的测试（pre-push 用的就是它）
- `pnpm tsc --noEmit` — 类型检查
- `pnpm dev:branch <分支>` — 开一个 worktree 开发分支，并起该分支的 Electron 开发版（带内置助手）。
  端口从 1430 起自动挑空闲的（跳过预览独占的 1420），几个 worktree 可同时开；界面热更新，
  主进程（`packages/desktop/src`、core）改了自动重启窗口
  - **数据默认隔离**：每个 worktree 用自己的数据目录 `.claude/dev-data/<分支>`，第一次启动从真实数据拷快照
    （库用 VACUUM INTO，wiki 根 Mac 上 APFS 克隆，库里指向真实数据的路径改指拷贝），窗口标题带「快照数据」。
    `--fresh-data` 重拷，`--real-data` 用真实目录。worktree 删了，快照在下次跑 dev:branch 时清掉
  - 一份数据目录同一时刻只有一个进程能写：知识库服务启动时拿数据目录下的 `reading.lock`（持锁进程死了自动接管），
    拿不到就弹窗。schema 迁移只由服务跑；无头 MCP、内置助手、评测脚本都不迁移。评测（`pnpm eval`）必须给
    `READING_DATA_DIR`，默认拒绝真实目录（真要用加 `READING_EVAL_REAL_DATA=1`）
  - worktree 里**不要直接 `pnpm add`**（node_modules 是软链接主仓库的，会报
    ERR_PNPM_UNEXPECTED_VIRTUAL_STORE，绕过去装也只该落在 worktree 本地）。装新依赖的
    正确姿势：回主仓库 `pnpm add --filter @reading/<包> <依赖>`，再重跑
    `pnpm dev:branch <分支>` 重建软链。
- `pnpm sw <分支>` — 切换预览 app 正在跑的代码（分支/主仓库间切换）。预览是 `_preview` 里的
  Electron 开发版，独占 1420；没在跑就顺手起一个。1420 若被换壳前的 Tauri 预览占着会报错，
  先 Cmd+Q 关掉它再重跑。早于 PR#720 的老分支没有 Electron 壳，dev:branch 和 sw 都不再支持（报错退出）
  预览默认连云端中转（Claude 插件/连接器能直接用），本机开着正式版时用 `WENJI_RELAY=0 pnpm sw <分支>` 避免互相顶掉
  预览默认用真实数据；起预览时真实数据被占着（正式版开着等）就自动退到快照（`.claude/dev-data/_preview`，每次重拷），
  窗口标题注明「快照数据」，且默认不连中转

## 架构文档

- `docs/architecture/backend-api.md`
- `docs/architecture/bookshelf-import.md`
- `docs/architecture/build-release.md`
- `docs/architecture/canvas.md`
- `docs/architecture/data-model.md`
- `docs/architecture/design-patterns.md`
- `docs/architecture/design-spec.md`
- `docs/architecture/knowledge-service.md`
- `docs/architecture/mcp-relay.md`
- `docs/architecture/outline.md`
- `docs/architecture/reader.md`
- `docs/architecture/services-ai.md`
- `docs/architecture/state-navigation.md`
