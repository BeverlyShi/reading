# 开发工作流全景

> 最后核实：2026-07-08 · 本文描述从需求讨论到合并收尾的完整流程，以及各环节的模型分工与机器把关。
> 相关约定的单一事实源：`.claude/CLAUDE.md`（模型与子代理分工、探索规则）、`.claude/agents/*.md`（子代理定义）、`~/.claude/skills/linear-github-pm/`（PR 流程，全局技能不入库）。

## 设计原则

- **先方案后编码**：主开发者是无技术背景的产品经理，方案讨论清楚、获得明确许可才动代码。
- **advisor 模式**：主会话只编排（讨论、拆计划、审产出），不亲自写大段代码；打字 token 交给便宜模型，贵模型只花在决策关口。
- **验收不靠自觉**：子代理有谎报前科，质量靠机器关卡层层把守，不靠纪律。

---

## 一、方案阶段（智力密集，贵模型花在这里）

| 步骤 | 做法 | 模型 |
|---|---|---|
| 1. 产品方案讨论 | 主会话多轮讨论交互与形态；重大方案建议 Shift+Tab 进 Plan Mode（批准前物理上写不了文件），或手动 `/model` 切 Fable/Opus | Sonnet 5（默认） |
| 2. 技术评审 | 派 `tech-architect-reviewer` 子代理做可行性/风险/工作量评审，输出结构化报告。全流程最值得花钱的关口 | Opus |
| 3. 立项 | 「看一下 BEV-XX / 开始做」触发 linear-github-pm：读 issue、把关验收标准（模糊即打回）、建分支、状态 In Progress | — |

## 二、施工阶段（便宜模型干活，人不等着）

| 步骤 | 做法 | 模型 |
|---|---|---|
| 4. 代码定位 | 「X 在哪 / 谁调用」派 `code-reader`（codegraph 优先），只回结论 + 文件:行号 | Haiku |
| 5. 派工实施 | 计划定稿后派 `code-writer` 到**独立 worktree** 后台施工。派工 prompt 必须含完整计划（子代理看不到主会话历史）。其纪律：只执行不设计、单文件 300 行红线、进场先软链 node_modules、自检在 worktree 里跑、只提交本分支 | Sonnet；热区/疑难升 Opus |
| 6. 并行流水线 | 派完 A **立刻开聊需求 B**，完工自动通知。并行度 2~3 封顶；避开同一热区（同时改 `ConversationCanvas/`、`useEpub` 必冲突）；权限切自动接受编辑模式防堵塞 | — |

## 三、验收合并阶段（机器层层把关）

| 关卡 | 内容 |
|---|---|
| 7. `/wrap-up` 收工核验 | git 改动清单 → tsc → eslint 门禁 → vitest → doc-sync 预演，输出 ✅/❌ 核验单。核验单必须基于真实命令输出；有待处理项不许下「可以提交」结论 |
| 8. 提 PR（场景 2） | 自查 checklist → **自动跑 `/code-review` 独立评审**（全新上下文的第二双眼睛；热区用 high 档；数据库迁移/阅读器核心提示可手动 `/code-review ultra`）→ 发现逐条处理完 → PR 模板（含 Fixes BEV-XX）→ Linear 改 In Review |
| 9. push 关卡 | doc-sync 两级钩子：改了 `src/`/`src-tauri/`/`.github/` 却没动架构文档 → 硬拦 |
| 10. CI 复检 | `.github/workflows/ci.yml`：PR 与 main push 上跑 tsc + eslint + vitest（约 2-3 分钟）。本地自检谎报到这里现形 |
| 11. 合并把关（场景 2.5） | 「可以合并了」→ 查 CI 状态，**绿才合，红的拒绝**；坚持合红的需明确确认一次。注：私有仓库 + 免费套餐下 GitHub ruleset 不生效，此步骤即实际执法层 |
| 12. 收尾（场景 3） | 确认 Linear 自动 Done、删分支、列 cycle 剩余 issue |

## 疑难升级路径

排查两轮无果 → 主会话升 Opus → 仍卡 → 手动切 Fable。
（规划中：热区测试补齐后，可用 `/goal 修到测试全绿，最多试 5 次` 把修复循环交给机器。）

## 模型阶梯

| 模型 | 岗位 |
|---|---|
| Haiku | 代码侦察（code-reader） |
| Sonnet 5 | 主会话编排、code-writer 施工 |
| Opus | 技术评审（tech-architect-reviewer）、热区施工、疑难二阶 |
| Fable 5 | 仅手动切换：最难的方案设计与疑难终审 |

## 待办（按优先级）

1. `verify-ui-change` 真机验证技能：UI 改动必须起 dev 真机操作 + 截图才算完（教训：原型成立 ≠ 真机成立）。
2. Plan Mode 养成默认习惯。
3. 定期 `/usage` 复盘 token 去向，按数据调整分工。
4. GitHub 升 Pro 后，已建好的 `main-protection` ruleset 自动生效，成为合并必过的第二道锁。
