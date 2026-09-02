# 主题大纲（Outline）——已退役

> **最后核实：2026-09-02（退役记录）** · 本线已整体退役：2026-08-28 产品转向拍板（wiki 为中心的
> 线性页面，大纲线退役、画布冻结），2026-08-30 代码清退落地（`refactor(purge)` 两批：应用侧
> `76fd856`、core/MCP 包侧 `f57813c`）。本文由现状文档改写为退役记录，只回答「这条线曾经是什么、
> 现在还剩什么、历史去哪找」。

## 这条线曾经是什么

一个主题至多一份**三层语义大纲**（议题 / 观点 / 材料，v90 三表：`outline_nodes` /
`outline_links` / `outline_versions`），写入口只有 agent（8 个修订原语、整主题重写、每版全量快照）；
在此之上是**画布智能呈现**（v91 三张 presentation 表 + 七类模板 Catalog），外部模型经
`read_outline` → `inspect_canvas_presentation` → `present_outline` 把大纲显式呈现到画布。
配套还有只读大纲页（回滚 + 整份删除）与 MCP 工具评测线。

## 现在还剩什么

- **代码已全部删除**：`packages/core/src/outline/`、`packages/core/src/commands/outline.ts`、
  四件大纲/呈现工具（`read_outline` / `revise_outline` / `inspect_canvas_presentation` /
  `present_outline`）、`packages/core/src/presentation/`、`src/services/outline/`、
  `src/services/presentation/`、大纲页 `OutlineView.tsx` 等生产路径均不存在。
  对外 MCP 工具面现状见 [services-ai.md](services-ai.md)。
- **表还在，但无读写**：迁移只追加不改写，v90 / v91 六张表的建表 SQL 仍留在
  `packages/core/src/db/schema/v70_plus.ts`，生产代码没有任何读写方（与画布老表同款处理）。
  逐列说明见 [data-model.md](data-model.md) 的 v90 / v91 条目（历史口径）。
- **文档归档**：`docs/大纲智能可视化呈现-*.md` 五份方案稿已加退役横幅，仅作历史记录；
  本文旧版（完整的现状描述）见 git 历史。

## 为什么退役

2026-08-28 产品定位收敛为「wiki 为中心的个人内容工作台」：知识沉淀走线性 wiki 页面
（见 wiki / 输出 tab 相关需求线），不再维护「语义大纲 + 画布空间呈现」这条平行结构。
画布同期冻结，老画布系统更早（2026-08-23）已单独清退——注意区分：那是另一套与 v90 无关的「大纲」。
