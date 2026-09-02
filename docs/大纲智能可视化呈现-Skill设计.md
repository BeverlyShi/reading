# 大纲智能可视化呈现：Skill 写作设计

> **⚠️ 本方案所属大纲线已退役，仅作历史记录**：产品方向 2026-08-28 转向以 wiki 为中心的线性页面，
> 大纲线整体退役；相关代码（`read_outline` / `revise_outline` / `inspect_canvas_presentation` /
> `present_outline` 等工具与 outline / presentation 全部实现）已于 2026-08-30 从仓库删除。
> 本文内容不再反映现状，现状见 [docs/architecture/outline.md](architecture/outline.md)（退役记录）。

> 状态：已落地，与实际 Skill 同步  
> 日期：2026-08-25  
> 关联需求：[大纲智能可视化呈现需求评审稿](大纲智能可视化呈现-产品需求评审.md)  
> 共同契约：[大纲智能可视化呈现：共同数据契约](大纲智能可视化呈现-共同数据契约.md)  
> MCP 工具设计：[大纲智能可视化呈现：MCP 工具设计](大纲智能可视化呈现-工具设计.md)

## 1. 目的

本文记录已经落地的 `reading-outline-to-canvas` Skill 的目录结构，以及每个 Markdown 文件应该写什么、什么时候加载、不能写什么。实际入口见 [项目级 Skill](../.agents/skills/reading-outline-to-canvas/SKILL.md)。

该 Skill 面向已配置 Reading MCP 的外部 Codex/MCP 工作流；Reading 内置 Agent V2 不扫描或加载项目级 Skill。

## 2. 已落地目录

```text
reading-outline-to-canvas/
├── SKILL.md
└── references/
    ├── template-selection.md
    ├── card-composition.md
    ├── component-usage.md
    └── conflict-resolution.md
```

第一版不创建：

- `workflow.md`：主流程每次都会用，直接写入 `SKILL.md`。
- `presentation-plan.md`：Plan 结构由共同契约和工具 Schema 管理。
- `schemas/`：避免复制 `PresentationPlan` Schema 后发生漂移。
- 独立 `examples/`：正反例放进对应 reference；案例足够多时再考虑拆分。
- `scripts/`、`assets/`：当前没有重复执行的确定性脚本，也没有需要复制到输出的静态资产。

可选的 `agents/openai.yaml` 只负责显示名称、简介和调用策略，不承载模板、组件或冲突规则，因此不在本次 Markdown 写作范围内。

## 3. 内容放置原则

Skill 按三层逐步加载：

```text
name + description
        ↓ 判断是否触发
     SKILL.md
        ↓ 按当前决策读取
references/*.md
```

写作规则：

1. `SKILL.md` 只放每次都需要的流程、硬边界、停止条件和 reference 路由。
2. reference 只放会改变 AI 决策的领域规则，不写通用写作常识。
3. 同一条规则只保存一处；`SKILL.md` 负责链接，不复制 reference 的详细内容。
4. 动态模板、组件、版本、画布状态和锁定状态只从 `inspect_canvas_presentation` 获取。
5. 数据字段、枚举和 JSON Schema 以共同契约及工具 `inputSchema` 为准，Skill 只解释如何正确选择和填写。
6. 版本校验、组件数据校验、冲突检测和原子写入由 `present_outline` 强制执行，不能只依赖 Skill 文案。
7. 示例必须说明它要纠正的具体误判；没有教学价值的示例不写。

## 4. `SKILL.md`

### 4.1 职责

`SKILL.md` 是入口和路由器，回答五个问题：

1. 这个 Skill 什么时候触发？
2. 最终要产出什么？
3. 必须按什么顺序调用工具？
4. 哪些安全边界永远不能突破？
5. 当前任务需要读取哪个 reference？

### 4.2 Frontmatter

当前 frontmatter：

```yaml
---
name: reading-outline-to-canvas
description: 将 Reading 主题的既有大纲安全规划并呈现到画布。供已配置 Reading MCP 的外部 Codex 在首次呈现、大纲更新或用户要求刷新可视化时使用；不用于修订大纲语义，也不用于创建模板或组件代码。
---
```

`description` 必须同时包含正向触发场景和最容易混淆的边界。不要把所有模板类型、组件能力和工具参数堆进 frontmatter。

### 4.3 正文结构

建议正文使用以下章节：

```markdown
# Reading Outline to Canvas

## Outcome
## Required workflow
## Non-negotiable rules
## Reference routing
## Result handling
## Stop conditions
```

各章节要写的内容如下。

#### Outcome

用两三句话说明目标：根据最新 `OutlineSnapshot`、`PresentationCatalog` 和 `CanvasPresentationState` 生成 `PresentationPlan`，再通过 `present_outline` 安全落地。

必须强调：

- 议题对应区域；
- 观点对应卡片标题；
- 材料对应卡片正文块或组件；
- AI 决定呈现意图，程序决定具体坐标和确定性写入。

#### Required workflow

写入每次都必须遵守的主流程：

```text
read_outline
    → inspect_canvas_presentation
    → 按需读取 references
    → 生成 PresentationPlan
    → present_outline
```

补充规则：

- 如果刚调用 `revise_outline`，必须重新 `read_outline` 获取最新版本。
- 每次生成 Plan 前都重新检查画布，不能复用旧 Catalog 或 State。
- `present_outline` 返回版本冲突后，重新读取并生成新的 `plan_id`。
- `needs_decision` 时停止修改，先请用户裁定。

#### Non-negotiable rules

只写跨所有场景都成立的规则：

- 只能引用 Catalog 当前返回的模板和组件。
- 不编造模板参数、槽位数据或组件数据。
- 观点文本作为卡片标题，不在正文重复。
- 不设置绝对画布坐标，不直接修改模板或组件代码。
- 不自动认领用户自由区域、卡片或已解除绑定内容。
- 不代替用户选择 `accept_ai`。
- 用户单次允许修改锁定属性，不等于解除锁定。
- 相同语义内容保持稳定的 block `key` 和来源节点引用。

不要在此重复完整 Schema、模板清单、材料到组件的详细映射。

#### Reference routing

用明确条件告诉 AI 何时读取哪个文件：

| 当前任务 | 必须读取 |
|---|---|
| 选择或更换区域模板 | `references/template-selection.md` |
| 生成或重组卡片正文 | `references/card-composition.md` |
| 考虑在卡片中使用任何组件 | `references/component-usage.md` |
| 画布存在用户修改、锁定、提前覆盖授权，或工具返回 `needs_decision` | `references/conflict-resolution.md` |

不要要求每次无条件读取四个 reference。空画布的普通富文本方案通常不需要读取冲突处理文件；完全不用组件时也不需要加载组件指南。

#### Result handling

只说明三个状态的后续动作：

- `applied`：简要告诉用户创建、更新和保留了什么。
- `needs_decision`：展示冲突并等待用户裁定，不修改 Plan。
- `rejected`：根据结构化错误修正；版本过期则重新读取，而不是盲目重试。

#### Stop conditions

明确以下情况必须停止：

- 没有可用大纲；
- Catalog 没有合法兜底模板；
- 组件所需数据缺失且没有安全的富文本降级方式；
- 用户尚未裁定未解决冲突；
- Reading App 未运行，写工具不可用。

### 4.4 不应写入

- 当前模板或组件的具体 id、版本和完整清单；
- `PresentationPlan` 的完整 JSON Schema；
- 两个 MCP 工具的完整 description；
- 大量重复的端到端示例；
- 数据库、TipTap 或 React Flow 的实现细节。

## 5. `references/template-selection.md`

### 5.1 何时读取

AI 需要为新议题选择模板，或因大纲结构变化考虑更换已有模板时读取。

### 5.2 要解决的问题

根据议题中观点之间的真实关系，从当前 Catalog 选择合适模板，而不是根据视觉偏好选“更好看”的模板。

### 5.3 建议章节

```markdown
# Template Selection

## Decision order
## Intent recognition
## Constraint checks
## Parameters and slot data
## Fallback
## Examples
```

#### Decision order

按以下顺序写：

1. 从观点内容识别关系意图。
2. 只保留 `intents` 匹配的候选模板。
3. 检查 `use_when` 和 `avoid_when`。
4. 检查 `constraints`，硬约束不满足立即排除。
5. 确认 `params_schema` 和 `slot_data_schema` 所需数据真实存在。
6. 多个候选都成立时，选择表达最直接、参数最少的模板。
7. 没有候选满足时使用 `fallback_template_id`，继续失败则使用 Catalog 的通用兜底。

#### Intent recognition

围绕七类稳定意图说明识别信号：

- `general`：没有更明确的共同关系；
- `chronology`：真实时间、阶段或演变顺序；
- `comparison`：同一组对象沿共同维度比较；
- `hierarchy`：父子、分类或从属关系；
- `matrix`：沿两个共同量化维度进行二维定位；
- `process`：有方向的步骤、因果或状态流转；
- `spatial`：位置、距离、方向或空间邻接是语义的一部分。

这些是意图，不是可以直接写入 Plan 的模板 id。实际资产必须来自 Catalog。

#### Constraint checks

说明硬约束优先于 AI 的主观判断，例如卡片数量、必填轴、时间值完整度、二维坐标或层级字段。缺失数据时不能估造，应选择回退模板。

#### Parameters and slot data

区分两类数据：

- `params`：整个区域共享的模板参数，例如轴名、方向、密度。
- `slot_data`：单张观点卡进入模板槽位所需的数据，例如时间值、分组或二维坐标。

只填写 Schema 要求且大纲中有依据的数据。

#### Examples

每类关系最多提供一个短正例和一个最容易误选的反例。示例重点解释“为什么选”与“为什么不选”，不硬编码资产版本。

### 5.4 不应写入

- 用户模板的完整说明书副本；
- 模板源代码或坐标算法；
- “时间相关主题一律用时间轴”这类关键词捷径；
- 为满足模板要求而编造时间、维度或坐标。

## 6. `references/card-composition.md`

### 6.1 何时读取

AI 需要生成、更新或重新组织卡片正文块时读取。

### 6.2 要解决的问题

卡片是固定富文本容器，不是模板。该文件指导 AI 如何把材料组织成清楚、紧凑且可增量更新的正文。

### 6.3 建议章节

```markdown
# Card Composition

## Title and body boundary
## Material classification
## Block selection
## Sources
## Stable block keys
## Density and ordering
## Examples
```

#### Title and body boundary

- 观点文本直接作为卡片标题。
- 正文不重复标题，也不写“观点：”。
- 材料只补充标题中没有表达的解释、证据、例子、步骤或行动项。

#### Material classification and block selection

写清材料语义与基础块的默认关系：

| 材料语义 | 默认呈现 |
|---|---|
| 解释、背景、定义、例子 | `paragraph` |
| 真正的小节分层 | `heading2`，只有其下再分层时用 `heading3` |
| 并列要点 | `bullet_list` |
| 有先后顺序的步骤 | `ordered_list` |
| 可执行且可勾选的事项 | `task_list` |
| 有明确原文和出处的引语 | `blockquote` |
| 多个对象沿同一组维度比较 | `table` |
| 需要轻量分隔上下文 | `divider`，谨慎使用 |

组件只作为可能的升级呈现；考虑组件时转去读取 `component-usage.md`。

#### Sources

- 引文必须有真实材料来源。
- `source_chunk_id` 有库内锚时原样传递；没有就保持 `null`。
- 普通解释不伪装成引文，也不制造出处。

#### Stable block keys

- 同一语义材料在后续 Plan 中保持稳定 `key`。
- 内容样式改变但语义来源不变时，不随意换 key。
- 一个块引用哪些大纲节点必须准确填写 `outline_node_ids`。

#### Density and ordering

- 先解释观点，再给证据、例子或步骤。
- 每个块聚焦一个表达任务。
- 不为了视觉丰富而把短内容拆成大量标题和分割线。
- 内容过长时优先删去重复表达，不通过组件掩盖信息过载。

#### Examples

至少包含：标题不重复、解释转段落、行动项转待办、引文保留出处、错误滥用标题五类短例子。

### 6.4 不应写入

- “标准卡片、证据卡片、数据卡片”等卡片配方；
- TipTap 内部 JSON；
- 组件的详细选型规则；
- 没有语义价值的装饰性排版规范。

## 7. `references/component-usage.md`

### 7.1 何时读取

AI 判断某组材料可能通过组件比普通富文本表达得更清楚时读取。完全使用段落、列表、引用或表格时不需要加载。

### 7.2 要解决的问题

从实时 Catalog 中选择兼容组件，填写可验证的结构化数据，并在数据不充分时安全降级。

### 7.3 建议章节

```markdown
# Component Usage

## When a component adds value
## Selection procedure
## Data sufficiency
## Schema and constraints
## Fallback
## Examples
```

#### When a component adds value

只有组件能明显改善关系识别、数值比较、流程理解、时间顺序或交互操作时才使用。单纯让卡片“更丰富”不是使用理由。

#### Selection procedure

按以下顺序写：

1. 判断材料的语义类型，例如指标、对比、流程、时间事件或行动项。
2. 从 Catalog 中筛选 `accepted_material_kinds` 兼容的组件。
3. 对照 `use_when`、`avoid_when` 和硬约束。
4. 检查材料是否具备组件所需的全部真实数据。
5. 按 `input_schema` 组织 `JsonObject`，保留数值、数组和对象类型。
6. 多个组件都适用时，选择能最直接表达材料关系的一个。
7. 任一条件失败，按 `fallback_renderer` 回退到段落、列表或表格。

不要硬编码“某种材料必定使用某个组件 id”。Skill 只规定选择方法，组件 id 和版本来自当前 Catalog。

#### Data sufficiency

- 数值组件必须有数值本身；单位、标签或比较基线由 Schema 决定。
- 时间组件必须有真实、可比较的时间或阶段值。
- 对比组件必须有共同维度，不能把无关事实并排。
- 缺失字段不能根据常识补全，也不能把未知值写成零。

#### Schema and constraints

说明 Schema 校验前的自检，但不复制 Schema：字段类型、必填值、数组长度、数量范围、单位一致性和组件自身限制。最终以 `present_outline` 校验结果为准。

#### Fallback

回退不是失败：

- 单值指标 → 普通段落；
- 少量可比较数据 → 表格；
- 流程数据不完整 → 有序列表；
- 时间值不完整 → 段落或列表；
- 行动项 → 待办清单。

图片、音频和视频依赖已有本地资产；当 Catalog 标记 `ai_insertable: false` 时，AI 不得自动插入。

#### Examples

至少包含：指标组件成功、数据缺失回退、对比表格优于组件、流程组件成功、禁止编造单位五类短例子。

### 7.4 不应写入

- 当前用户组件的完整 Catalog；
- 组件源代码；
- `input_schema` 的静态副本；
- 通过猜测补齐数据的示例；
- 仅为装饰而使用组件的建议。

## 8. `references/conflict-resolution.md`

### 8.1 何时读取

以下任一情况发生时读取：

- `inspect_canvas_presentation` 显示相关目标有用户修改或锁定；
- 用户在当前指令中明确授权覆盖某个目标；
- `present_outline` 返回 `needs_decision`；
- 冲突裁定因版本变化而失效。

### 8.2 要解决的问题

AI 可以提出修改，但不能静默覆盖与用户修改或锁定状态重叠的目标。该文件指导 AI 如何使用工具返回的冲突事实，并向用户请求精确裁定。

### 8.3 建议章节

```markdown
# Conflict Resolution

## Conflict boundary
## Preauthorized overwrite
## Presenting conflicts to the user
## Applying resolutions
## Locks
## Stale decisions
## Examples
```

#### Conflict boundary

- 冲突按具体属性或内容块判断，不按整张卡片笼统判断。
- 用户修改正文、AI 修改布局时通常不冲突。
- 用户和 AI 都修改同一正文块、位置、模板或组件数据时产生冲突。
- Skill 可以根据 State 预判风险，但只有 `present_outline` 返回的 `PresentationConflict` 是最终事实。

#### Preauthorized overwrite

- 只有用户当前指令明确要求覆盖时才能填写 `preauthorized_overwrites`。
- 授权必须精确到 `target_path` 并记录具体原因。
- “全部更新”“按新的来”不能自动扩大成永久覆盖整张画布的授权；范围不清时先向用户说明将覆盖的具体对象。

#### Presenting conflicts to the user

每个冲突用用户能理解的形式展示：

- 哪个区域、卡片或内容块；
- 用户当前值；
- AI 建议值；
- 为什么 AI 建议修改；
- 可选操作：保留用户版本、接受 AI 修改，或在允许时手动合并。

多个冲突可以按区域和类型分组展示，但不能隐藏单项差异。

#### Applying resolutions

- `keep_user`：保留用户值，本次 Plan 中对应修改跳过。
- `accept_ai`：仅覆盖该 `conflict_id` 对应的目标。
- `manual_merge`：只有用户给出或确认合并值时使用。
- 必须收集全部未解决冲突的裁定后再重试。
- 重试沿用完全相同的 Plan 和 `plan_id`，只增加裁定结果。

AI 不得因为自己认为方案更合理而替用户选择 `accept_ai`。

#### Locks

- 锁定禁止自动执行，不禁止 AI 提出建议。
- 用户单次接受锁定目标的 AI 修改，不自动解除锁定。
- 是否解锁是单独的用户操作，不能从一次裁定推断。

#### Stale decisions

大纲版本、Catalog 版本、画布版本或 Plan 变化后，旧冲突和旧裁定失效。重新调用 `read_outline` 和 `inspect_canvas_presentation`，生成新 `plan_id`，不能复制旧 resolution。

#### Examples

至少包含：非重叠修改、正文冲突、布局锁定、精确提前授权、版本变化导致裁定失效五类短例子。

### 8.4 不应写入

- 客户端 UI 的具体弹窗样式；
- 冲突 hash 或数据库计算算法；
- 默认替用户接受 AI 修改的规则；
- 一次授权自动解除锁定或永久授权未来更新的规则。

## 9. 文件之间的关系

```text
SKILL.md
    ├─ 需要选模板 ─────────→ template-selection.md
    ├─ 需要组织正文 ───────→ card-composition.md
    │                           └─ 考虑组件 ─→ component-usage.md
    └─ 发现修改或锁定冲突 ─→ conflict-resolution.md
```

典型加载组合：

| 场景 | 需要加载 |
|---|---|
| 空画布，全部用普通富文本 | `SKILL.md`、模板选择、卡片组织 |
| 空画布，需要指标或流程组件 | 上述内容加组件使用 |
| 已有画布但相关目标没有用户修改 | 按实际模板、卡片和组件决策加载 |
| 工具返回 `needs_decision` | `SKILL.md`、冲突裁定；无需重新加载与冲突无关的参考文件 |

## 10. 与契约和工具的边界

| 内容 | 唯一事实源 |
|---|---|
| 模板、组件和卡片能力 | `inspect_canvas_presentation` 返回的 `PresentationCatalog` |
| 当前画布、用户修改和锁定状态 | `CanvasPresentationState` |
| Plan 字段、枚举和约束 | 共同数据契约与 `present_outline.inputSchema` |
| 冲突事实和允许的裁定方式 | `present_outline` 返回的 `PresentationConflict` |
| 模板选择、卡片组织和组件使用方法 | 本 Skill |
| 版本、Schema、安全和原子写入校验 | `present_outline` 实现 |

Skill 中可以引用字段名帮助 AI 理解，但不复制完整 Schema 或动态清单。

## 11. 完成标准

当前实际 Skill 的维护与验收标准：

1. Frontmatter 名称合法，description 能准确触发且不会误触发大纲修订任务。
2. `SKILL.md` 单独加载时，AI 已知道主流程、硬边界和停止条件。
3. 每个 reference 都能从 `SKILL.md` 找到，并明确说明何时读取。
4. 四个 reference 职责不重叠，没有重复保存动态 Catalog 或 Schema。
5. 普通富文本场景不会无条件加载组件和冲突指南。
6. AI 不会把卡片当模板或使用“卡片配方”。
7. AI 不会为满足模板或组件而编造数据。
8. `needs_decision` 时 AI 会停下来请求用户裁定，不会自行覆盖。
9. 版本变化后 AI 会重新检查并生成新 `plan_id`。
10. 正反例聚焦真实误判，不存在未完成占位内容。

## 12. 本次评审重点

1. 是否认可主流程直接写入 `SKILL.md`，不再建立 `workflow.md`。
2. 是否认可 Skill 不保存 `PresentationPlan` Schema 或动态 Catalog。
3. 是否认可四个 reference 的拆分与加载条件。
4. 是否认可组件指南只在考虑使用组件时加载。
5. 是否认可冲突指南以工具返回为最终事实，不在 Skill 中自行判定冲突。
6. 是否需要在第一版加入更多端到端例子；若需要，优先放入对应 reference，而不是建立空 `examples/` 目录。
