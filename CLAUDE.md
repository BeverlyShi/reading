# 开发流程与门禁

架构内容见文末 `docs/architecture/` 链接，本文件只讲流程与门禁。

## 分支模型

单人开发，直推 main 为主流：`pnpm dev:branch <分支>`（落在 `.claude/worktrees/<分支>`）开
worktree 开发 → `pnpm sw <分支>` 切预览 app 的码，人肉验收 → 验收通过后本地
`git merge --no-ff <分支>` 进 main → push → 删分支。

什么时候才开 PR：外部/codex 生成的分支、或改动需要他人 review 时，走 `pull_request`，其余
情况不必开 PR。

## 两道门禁

1. `.githooks/pre-push`（本地，拦在 push 之前）：跑 `pnpm tsc --noEmit` + `pnpm test`。纯
   文档/非代码改动会自动跳过重检查。逃生口 `SKIP_CHECKS=1 git push ...`。
2. GitHub Actions CI（`.github/workflows/ci.yml`，远端）：`push: main` 与 `pull_request`
   触发，跑同一组命令，兜住「只在 CI 环境才暴露」的问题（比如本地有 `.env` 掩盖了缺失的环境
   变量，CI 没有就会红）。

两者跑同一组命令，但不是互相替代——pre-push 挡不住只在纯净 CI 环境才出现的问题，所以走
`/ship` 时 push 后必须用 `gh run watch` 确认 CI 结果。**CI 红了必须立刻修，不允许带着红继续
推进**：曾经 `tests/embeddingService.test.ts` 隐式依赖本机 `.env`，CI 连续红了 12 次、5 天没
人发现，就是没人看 CI 状态的后果。

改 `.github/workflows/*` 不能走本地 merge 直推 main 的常规流程——推开发分支不触发 CI，改动
等于没验证就上线；要么开 PR 用 `pull_request` 触发验证，要么合入后用 `gh workflow run CI
--ref <分支>` 手动跑一遍。

## 测试必须自足

测试不依赖 `.env`、不依赖开发者本机状态。需要环境变量（`import.meta.env.VITE_*`）的一律在
`vitest.config.ts` 的 `test.env` 里给桩值，不要指望本机 `.env` 兜底。

worktree 开发目录里天然没有 `.env`（gitignore，纯净检出），所以**在 worktree 内跑
`pnpm test` 约等于跑 CI**——这是验证「push 后 CI 会不会绿」最快的办法，不用真推一次去看。

## 常用命令

- `pnpm test` — 跑全部单元测试（vitest）
- `pnpm tsc --noEmit` — 类型检查
- `pnpm dev:branch <分支>` — 开一个 worktree 开发分支
- `pnpm sw <分支>` — 切换预览 app 正在跑的代码（分支/主仓库间切换）

## 架构文档

- `docs/architecture/agent-v2.md`
- `docs/architecture/bookshelf-import.md`
- `docs/architecture/build-release.md`
- `docs/architecture/canvas.md`
- `docs/architecture/data-model.md`
- `docs/architecture/design-spec.md`
- `docs/architecture/reader.md`
- `docs/architecture/services-ai.md`
- `docs/architecture/state-navigation.md`
