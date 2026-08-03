---
name: ship
description: 需求验收通过后的收尾流程：commit → push → 合入 main → 删除开发分支 → 预览 app 切回 main。用户说 /ship、"提交合入"、"这个需求收尾" 时使用。前提是用户已在预览 app 里验收过该分支。
---

# ship — 需求收尾流程

需求在预览 app 里验收通过后，把开发分支合入 main 并让常驻预览 app 切回 main。**逐步执行，任何一步失败就停下报告，不要强行继续。**

> 配套流程：开发完成 → commit + push（分支保留）→ 用户在 app 里的分支切换器切到该分支验收 → 验收通过才走本 skill。如果用户还没验收就喊 /ship，提醒一句再继续。

## 前置检查

1. `git status` + `git log main..HEAD --oneline`——确认当前在开发分支、看清要合入什么。
   - 如果当前就在 main 且有未提交改动：直接在 main 上 commit + push（跳过合并和删分支），然后到第 5 步。
   - 如果工作区干净且无领先提交：说明没东西可交，报告后结束。
2. 有未提交改动时先跑 `pnpm tsc --noEmit`；类型报错就停下报告，不提交坏代码。

## 执行步骤

3. **commit**：遵循仓库惯例——`feat:/fix:/docs: 中文描述`，结尾带 `Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>`。
4. **合入 main 并推送**：
   ```
   git checkout main && git pull --ff-only
   git merge --no-ff <开发分支>
   git push origin main
   ```
   - pull 或 merge 出现冲突：停下，报告冲突文件，等用户决策。
5. **确认远端 CI**：pre-push 钩子只能拦住本地能复现的问题，拦不住「只在 CI 环境才出现」的失败（.env 缺失这类）；push 后必须看一眼远端结果才算数：
   ```
   gh run list --branch main -L 3 --json databaseId,headSha,status
   gh run watch <run-id> --exit-status
   ```
   - ⚠️ push 后 run 要几秒才被创建，`-L 1` 很可能拿到的是**上一次**的旧 run（往往已经是完成态，看着像"CI 已经绿了/红了"其实与本次无关）。必须用 `headSha` 跟 `git rev-parse HEAD` 比对，确认拿到的是本次推送的 run；没出现就等几秒重查，别拿旧 run 交差。
   - CI 红了：**停下报告**，不要继续删分支——main 已经带着红跑，得先修。
   - CI 绿了才继续第 6 步。
6. **删除开发分支**：本地 `git branch -d <分支>`；远端存在同名分支时问一下用户是否也删远端（`git push origin --delete <分支>`），不要默认删远端。
   - 分支绑着 worktree（`git worktree list` 里出现）时不能直接删，先报告。
7. **预览 app 切回 main**（app 跑在 `.claude/worktrees/_preview`，验收时往往停在刚被删的分支的 detached HEAD 上）：
   - 先查 `git -C .claude/worktrees/_preview status`；有未提交 WIP 就先 `git -C .claude/worktrees/_preview stash` 并告知用户。
   - 然后 `pnpm sw main`。
   - src-tauri 没变动时 Vite HMR 会自动刷新，不用重启窗口；src-tauri 有变动则 tauri dev 自动重编译重启，提醒用户稍等即可。app 里分支切换器的列表下次展开时自然不再有已删分支。

## 收尾报告

用 6 行以内说明：合入了哪些提交、main 推送结果、CI 状态（run id + 结论）、分支删除情况、预览 app 是否已指向最新 main。
