# 计划数据与组件

一份计划 = 主题里的一个计划文件夹 + 主题 `.data/` 下的三样东西：

```
<主题>/
  Agent Infra 学习/                 ← 计划文件夹（名字就是计划名，你建）
    学习指南.md                      ← 你写
    01 推理服务/01 推理服务.md         ← 单元页：用户点「去学习」时 app 建
    01 推理服务/01 推理服务 笔记.md    ← 笔记作答页：用户选了写笔记时 app 建
  .data/
    plans.json                      ← 登记表：这个主题有哪几份计划、各在哪个文件夹（你写）
    plan-agent-infra.json           ← 计划数据（你写）
    progress-agent-infra.json       ← 进度（只由 app 写，你只读）
```

数据文件都用 write 写（已存在用 edit 改，或读出来改完整体 write）。都必须是一个 JSON 对象，不超过 256 KB。

## plans.json（登记表）

```json
{
  "plans": [
    { "id": "agent-infra", "folder": "Agent Infra 学习" },
    { "id": "video-models", "folder": "视频生成模型研究" }
  ]
}
```

- `id`：英文小写字母、数字和 -，最多 30 个字符，主题里不重复；建好不再改。计划数据叫 `plan-<id>.json`，进度叫 `progress-<id>.json`。
- `folder`：计划文件夹，相对主题文件夹。名字随便起（中文、空格都行），就是计划名。
- 新建计划：读出已有的 plans.json，加一条再整体写回；没有这个文件就新建。别删掉别的计划的条目。
- 模块从自己所在的页面往上找，第一个登记过的计划文件夹就是自己的计划。用户在左栏改了计划文件夹的名字，app 会自己改登记；带 `"migrating": true` 的条目是 app 正在迁移老计划，不要动。

## plan-<id>.json

```json
{
  "startDate": "2026-12-07",
  "hoursPerWeek": 6,
  "units": [
    {
      "id": "u1",
      "stage": "阶段一 · 编程基础",
      "title": "Python 基础",
      "hours": 8,
      "goals": [
        { "id": "g1", "text": "能用列表、字典写小脚本处理数据", "check": "自测里能写出代码思路" },
        { "id": "g2", "text": "会用函数和模块组织代码" }
      ],
      "materials": [
        { "title": "The Python Tutorial（第 3–6 章）", "url": "https://docs.python.org/3/tutorial/", "note": "列表、字典、函数、模块，跳过已经会的", "minutes": 180 },
        { "title": "Python 标准库：collections", "url": "https://docs.python.org/3/library/collections.html", "note": "看 Counter 和 defaultdict 两节", "minutes": 30 }
      ]
    },
    {
      "id": "u13",
      "stage": "阶段四 · 大模型",
      "title": "Transformer 结构",
      "hours": 10
    }
  ]
}
```

- `startDate`：开始日期 YYYY-MM-DD。`hoursPerWeek`：每周小时（1–80）。用户在日历里能改这两项。
- 单元按数组顺序排。每个单元从新的一周开始，占 ceil(hours / hoursPerWeek) 周，模块自己算周次和日期，不写进数据。
- `id`：u1、u2……建好后不改（进度按 id 记）。插入新单元用没用过的号（如 u20），顺序看数组位置。
- `stage`：所属阶段，单元列表按它分组；相邻单元同一阶段才归成一组。「展开这一阶段」按它找单元。
- `goals`：学习目标，每条一句话写「学完能做到什么」；`check` 可选，写怎么算做到。出题和批改都对着它。
- `materials`：2–4 条，每条 `title`（照页面写）、`url`（**web_search 找到、fetch_url 核实过**）、`note`（看哪部分、为什么看）、`minutes`（大概多久）。
- **展开** = 写了 goals 和 materials。一共 12 个单元以内全部展开；超过的，后面没展开的只写 id、stage、title、hours，单元列表上显示「展开」按钮。
- **不写** `page`、`deliverable`：单元页由 app 建、路径记在进度里；交付方式由用户进单元后选。老计划里有这两个字段的照样能用，不用删，也不要再写。
- 单元页建好以后以页面为准：用户可能在页面上改了材料，之后再加材料加到页面上，不改这里。

## progress-<id>.json（只读，不要改）

`<主题>/.data/progress-<id>.json` 只由 app 写（模块操作、助手用 submit_result 交回的结果），平铺的键：

- `page-<单元id>`：单元页建在哪（`{page}`，相对计划文件夹）。有它就说明用户已经开始学这个单元。
- `choice-<单元id>`：用户选的交付方式（`{kind: "quiz" | "notes"}`）。
- `quiz-<单元id>`：出的题（`{status, result: {questions} | {prompts}}`）。
- `answers-<单元id>`、`locked-<单元id>`、`sheet-<单元id>`：作答、重做时锁住的题、笔记作答页。
- `grade-<单元id>`：批改结论（`{status, result: {verdict: "pass" | "revise", summary, comments: [{ref?, text}]}}`）。verdict 为 pass 就算这个单元完成。**展开后面的单元时参考这里的 comments**。
- `manual-<单元id>`：用户自己标了完成。

单元完成 = 批改通过或手动完成。总进度 = 完成的单元数 / 单元总数。用户要改进度，让他在单元页交付里操作。

## 模块

组件都从 `@/components/plan` import，页面里只写引用。每个模块要有 id（本页内唯一，小写字母数字和 -），permissions 照下表。

这一节就是全部用法：照下面的写法原样写，只改 title 和 id。组件按自己所在的计划文件夹找到 plan-<id>.json 和 progress-<id>.json，文字、样式、状态都自己画，所以学习指南和单元页都要放在计划文件夹里（PlanCalendar 也一样）。不用 EditableText，不用读「写交互模块」技能，也不用找组件源码（app 里看不到）。

单元页、作答页由 app 建，上面的模块也由 app 放好；你只在学习指南上写模块。

| 组件 | 放在哪 | 显示什么 | permissions |
| --- | --- | --- | --- |
| `PlanOverview` | 学习指南 | 总进度、开始日期 / 每周小时（点开是按周月历，可以改）、现在学哪个单元和「去学习」 | `["data"]` |
| `PlanUnits` | 学习指南 | 全部单元按阶段分组：状态、第几周、「去学习」；没展开的单元「展开」、阶段旁「展开这一阶段」（打开助手对话叫你展开） | `["data"]` |
| `PlanCalendar` | 任意（可选） | 单独的按周月历 | `["data"]` |
| `UnitGoals` | 单元页（app 放） | 这个单元的学习目标 | `["data"]` |
| `UnitDeliverable` | 单元页（app 放） | 交付：选做自测 / 写笔记、作答、交卷、批改结论 | `["files","data","assistant"]` |
| `DeliverableSheet` | 笔记作答页（app 放） | 作答页页顶：状态、交给助手批改、批改意见 | `["data","assistant"]` |

写法（学习指南页）：

````
```reading-module {"version":1,"title":"学习总览","format":"react","layout":"block","width":100,"id":"overview","permissions":["data"]}
import { PlanOverview } from "@/components/plan"

export default function Overview() {
  return <PlanOverview />
}
```

```reading-module {"version":1,"title":"单元列表","format":"react","layout":"block","width":100,"id":"units","permissions":["data"]}
import { PlanUnits } from "@/components/plan"

export default function Units() {
  return <PlanUnits />
}
```
````

这些模块只引用 `@/components/plan`，app 直接放行，不会问用户要权限。
