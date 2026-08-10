---
name: ship
description: 需求验收通过后的收尾流程：commit → 开 PR → CI 绿了才合入 main → 清理分支和 worktree。用户说 /ship、"提交合入"、"这个需求收尾" 时使用。前提是用户已在预览 app 里验收过该分支。
---

# ship — 需求收尾流程

需求在预览 app 里验收通过后，走 PR 把开发分支合入 main，再清理本地/远端痕迹。
**逐步执行，任何一步失败就停下报告，不要强行继续。**

> 配套流程：开发完成 → commit + push（分支保留）→ 用户在 app 的分支切换器切到该分支验收 →
> 验收通过才走本 skill。如果用户还没验收就喊 /ship，提醒一句再继续。

**核心原则：CI 绿了才合入。** PR 的 `pull_request` CI 是合并前门禁，main 不该带着红跑。
旧流程是「先合先推、再看 CI」，红了 main 已经脏了——不要退回那个顺序。

**执行位置**：/ship 可能跑在开发分支自己的 worktree 里。所有动主仓库的 git 命令一律带
`-C /Users/shiboyang/Documents/reading`（下称 `$ROOT`），不要靠 cd，也不要在 worktree 里 checkout main。

---

## 1. 前置检查

- `git status` + `git log origin/main..HEAD --oneline`——确认在开发分支、看清要合入什么。
- 工作区干净且无领先提交：没东西可交，报告后结束。
- 有未提交改动：先 `pnpm tsc --noEmit`，类型报错就停下报告，不提交坏代码；通过后 commit。
  提交信息遵循仓库惯例——`feat:/fix:/docs: 中文描述`，结尾带
  `Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>`。
- **例外：当前就在 main 上**（用户直接在主仓库改了小东西）→ 跳到文末「直改 main 的例外路径」。

## 2. PR 门禁

```
git push -u origin <分支>                      # pre-push 跑 tsc + test，第一道
gh pr create --title "merge: <中文描述>" --body "<改动要点；已在预览 app 验收>"
gh pr checks <分支> --watch --fail-fast
```

- ⚠️ PR 刚建时 checks 还没注册，`--watch` 可能直接以 "no checks reported" 退出——**这不是失败**。
  遇到就等几秒重试（最多试几轮），确认拿到真的 check 列表再判断结论。
- **CI 红了：停下报告，不要合。** main 保持干净，先修分支再重来。
- 绿了才合：

```
gh pr merge <分支> --merge \
  --subject "merge: <与 PR 标题一致的中文描述>" \
  --body "Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>"
```

- 用 `--merge` 保持 `--no-ff` 的历史形状，**不要用 squash**（会压平分支内的多个提交）。
- `--subject`/`--body` 必须显式给，否则 GitHub 写成 `Merge pull request #N from ...`，
  丢掉仓库一贯的中文 `merge:` 标题、并在 body 里重复一遍标题。
- **不要用 `--delete-branch`**：它连本地分支一起删，而本地分支被 worktree 占着，行为不可控
  （最坏情况把 main checkout 进一个即将被删的 worktree）。删除放到第 3 步显式做。

## 3. 同步与清理

```
git -C $ROOT fetch origin main:main            # 不切分支就把本地 main 快进到远端
```

- 主仓库当前 checkout 的通常不是 main，所以别写 `git checkout main && git pull`。
- 万一 main 正是主仓库的当前分支，改用 `git -C $ROOT pull --ff-only origin main`。
- 该命令在本地 main 与远端分叉时会拒绝并非零退出——这是保护，停下报告，别 force。

然后按顺序清理（每步失败都停下报告，不要 force）：

1. **worktree**：`git -C $ROOT worktree remove .claude/worktrees/<目录名>`
   - 目录名是分支名把 `/` 换成 `-`（见 `scripts/dev-branch.sh`）。
   - 里面有未提交 WIP → 停下报告，让用户决定，不要 `--force`。
   - **如果 /ship 正跑在这个 worktree 里，删不掉自己**：跳过，在收尾报告里写明让用户回主仓库执行。
2. **本地分支**：先确认已合入再删——
   `git -C $ROOT merge-base --is-ancestor <分支> main && git -C $ROOT branch -D <分支>`
   （刚 merge 过，ancestor 必真；`branch -d` 会因主仓库 HEAD 不是 main 而误报 "not fully merged"）
3. **远端分支**：`git push origin --delete <分支>`

## 4. 收尾报告

6 行以内：

- 合入了哪些提交、PR 号
- `push: main` 触发的那条 CI run 的链接（**不用等它**，见下）
- worktree / 本地分支 / 远端分支各自的清理结果，删不掉的明确写出来
- 提示用户自己跑 `pnpm sw main` 把预览 app 切回 main（**不要替用户跑**：脚本必须在主仓库根执行，
  worktree 内有防嵌套检查会直接报错；而且切预览一向由用户自己操作）

**为什么不等 push:main 那条 run**：`pull_request` 的 CI 跑的就是 PR head 与 main 的合并预览，
单人开发 base 在 PR 期间不会动，合并后那条 run 内容完全相同，等它是纯耗时。
唯一例外：**PR 建立后 main 又有过新提交**（自己直推过），这时合并结果与 PR 验过的不是一回事，
必须 `gh run watch <run-id> --exit-status` 确认。

---

## 直改 main 的例外路径

一行文档、一个小 typo 这类，为它开分支+PR 不值得。直接在 main 上 commit + push 即可，
但**这条路径没有 PR 前置门禁，是新流程下唯一还能把红带上 main 的口子**，所以 push 后必须确认 CI：

```
gh run list --branch main -L 3 --json databaseId,headSha,status
gh run watch <run-id> --exit-status
```

⚠️ push 后 run 要几秒才被创建，`-L 1` 很可能拿到**上一次**的旧 run（往往已完成，看着像"已经绿了"
其实与本次无关）。必须拿 `headSha` 跟 `git rev-parse HEAD` 比对确认是本次的 run；没出现就等几秒重查。
红了立刻修，不允许带着红继续推进。
