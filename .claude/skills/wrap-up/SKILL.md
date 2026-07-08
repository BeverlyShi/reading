---
name: wrap-up
description: >
  收工核验单：一键跑 git 改动清单、类型检查、ESLint 门禁、单元测试、doc-sync 预检，输出 ✅/❌ 核验单。
  触发场景：收工、准备提交、验收 code-writer 产出、push 之前想确认会不会被钩子拦。
---

# 收工核验（/wrap-up）

按顺序执行以下检查。**任何一步失败不要中断**——继续跑完剩余项，最后汇总在一张核验单里报告。在 worktree 中同样适用（先确认 `node_modules` 软链存在，缺了先按 code-writer.md 的 worktree 须知补上）。

## 检查项

1. **改动清单**：`git status --short` + `git diff --stat HEAD`。留意两类问题：
   - 未跟踪文件里有没有该入库的遗漏（尤其新建的组件/文档）；
   - 改了 `src/`/`src-tauri/` 代码但没动任何 `docs/architecture/*.md`（push 会被硬拦）。
2. **类型检查**：`pnpm tsc --noEmit`。失败时在核验单里列出前 5 个错误的文件:行号。
3. **ESLint 门禁**（条件执行）：改动涉及 `src/components/ConversationCanvas/` 时，跑
   `pnpm exec eslint 'src/components/ConversationCanvas/**/*.{ts,tsx}'`。
   重点：不得出现**新的** `missing dependency` 警告（陈旧闭包 = 真 bug）；存量 warning 不算失败。
4. **单元测试**：`pnpm test`。记录通过/失败数。
5. **doc-sync 预检**：模拟 push 钩子，提前知道会不会被拦：
   ```bash
   git diff --name-only origin/main...HEAD | bash .claude/hooks/doc-sync-check.sh
   ```
   （脚本从 stdin 读文件清单；exit 2 = 会被硬拦，stderr 有警告 = 二级提醒。工作区未提交的改动也要考虑进去：可再用 `git diff --name-only HEAD` 的清单跑一遍。）

## 输出格式

```
📋 收工核验单 · {分支名}

✅/❌ 类型检查
✅/❌ ESLint 门禁（无新 missing dependency / 不适用）
✅/❌ 单元测试（{n} passed）
✅/❌ 文档同步（doc-sync 预检通过 / 会被硬拦：缺 {文档名}）
📂 改动：{N} 个文件（+{a}/-{b}），未跟踪：{列出或「无」}

结论：可以提交 ✅ / 待处理：{逐条列出}
```

## 纪律

- 核验单必须基于真实命令输出，禁止凭记忆或推测填写结果。
- 「待处理」不为空时，不许下「可以提交」的结论。
- 这是本地快速核验；CI（`.github/workflows/ci.yml`）在 PR 上会再跑一遍 tsc/eslint/test 作为最终兜底。
