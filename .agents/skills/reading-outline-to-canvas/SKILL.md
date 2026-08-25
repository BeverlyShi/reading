---
name: reading-outline-to-canvas
description: 将 Reading 主题的既有大纲安全规划并呈现到画布。供已配置 Reading MCP 的外部 Codex 在首次呈现、大纲更新或用户要求刷新可视化时使用；不用于修订大纲语义，也不用于创建模板或组件代码。
---

# Reading Outline to Canvas

把大纲语义投影为可更新的画布呈现。大纲管理语义，画布管理视觉状态；AI 选择表达方式并组织内容，Reading 工具负责校验、冲突检测和原子写入。

本 Skill 面向能够调用已配置 Reading MCP 的外部 Codex/MCP 工作流，不表示 Reading 应用内置的 Agent V2 会加载本 Skill。

## 必经流程

1. 调用 `read_outline` 取得最新大纲；若刚调用过 `revise_outline`，必须重新读取。
2. 调用 `inspect_canvas_presentation`，取得最新画布状态、动态 Catalog、版本和可引用资产。
3. 根据当前任务按需读取下方 reference，形成一个完整的 `PresentationPlan`。
4. 调用 `present_outline`。计划字段与合法值以工具输入 Schema 和本次 inspect 返回值为准，不凭记忆补字段。
5. 按工具结果处理：
   - `applied`：说明创建、更新和保留了什么。
   - `needs_decision`：说明全部冲突并等待用户裁定；不得宣称已部分写入。
   - `rejected`：按结构化问题修正。若版本已过期，重新读取大纲和画布、生成新的 `plan_id`。

每次生成新计划前都重新 inspect。不要复用过期的画布状态、Catalog 或版本号。

## 硬规则

- 议题映射为区域，观点文本映射为卡片标题，材料映射为正文块或组件。
- 只引用本次 Catalog 返回的模板和组件；不得发明 ID、参数、槽位数据或组件字段。
- AI 选择语义意图与内容结构；不要直接计算绝对坐标，也不要修改模板或组件代码。
- `topic_id` 必须逐字复用工具返回值，不得推断或自造。
- 用户创建或修改的内容、布局和呈现状态均受保护；只有用户在当前指令中对精确目标预先授权，或在冲突返回后明确裁定，才能覆盖相应目标。
- 不自动认领用户自由区域、自由卡片或已脱离大纲绑定的内容。
- 保持稳定语义块的 `key`，并准确填写其 `outline_node_ids`；不要用整卡重建代替局部更新。
- 冲突未全部解决时，MVP 写入必须是零变更；最终是否存在冲突以 `present_outline` 返回为准。
- 不替用户选择 `accept_ai`，一次授权也不会永久解锁目标。

## 按需读取

- 选择或更换区域模板时，读取 [references/template-selection.md](references/template-selection.md)。
- 生成或重组卡片正文时，读取 [references/card-composition.md](references/card-composition.md)。
- 考虑使用组件时，读取 [references/component-usage.md](references/component-usage.md)。
- inspect 显示用户修改、锁定，用户预先要求覆盖，或工具返回 `needs_decision` 时，读取 [references/conflict-resolution.md](references/conflict-resolution.md)。

## 停止并说明原因

出现以下任一情况时不要强行写入：没有可用大纲；专用模板不满足条件且没有安全 fallback；组件缺少必需数据且无法安全降级为基础内容块；冲突尚未获得用户裁定；Reading MCP 无法完成写入。
