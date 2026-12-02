# 计划数据与组件

## plan.json

放在 `<主题>/.data/plan.json`，用 write 写（已存在用 edit 改，或读出来改完整体 write）。必须是一个 JSON 对象，不超过 256 KB。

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
      "page": "01 Python 基础/01 Python 基础.md",
      "goals": [
        { "id": "g1", "text": "能用列表、字典写小脚本处理数据", "check": "自测里能写出代码思路" },
        { "id": "g2", "text": "会用函数和模块组织代码" }
      ],
      "deliverable": { "kind": "quiz", "text": "做一组自测题，答到要点就算通过" }
    },
    {
      "id": "u5",
      "stage": "阶段三 · 深度学习",
      "title": "神经网络入门",
      "hours": 12
    }
  ]
}
```

- `startDate`：开始日期 YYYY-MM-DD。`hoursPerWeek`：每周小时（1–80）。用户在日历里能改这两项。
- 单元按数组顺序排。每个单元从新的一周开始，占 ceil(hours / hoursPerWeek) 周，模块自己算周次和日期，不写进数据。
- `id`：u1、u2……建好后不改（进度按 id 记）。插入新单元用没用过的号（如 u9），顺序看数组位置。
- `stage`：所属阶段，单元列表按它分组；相邻单元同一阶段才归成一组。
- `page`：单元页路径，相对主题文件夹；还没拆的单元不写，指南上显示「快学到时让助手拆这一单元」。
- `goals`、`deliverable`、`page`：只给已经拆出单元页的单元写；还没拆的单元只写 id、stage、title、hours，拆的时候再补。
- `goals`：学习目标，每条一句话写「学完能做到什么」；`check` 可选，写怎么算做到。
- `deliverable.kind`：`quiz`（自测：助手按单元材料出题、用户作答、助手批改）、`homework`（作业：用户写在单独的页面，链接到单元页，交给助手批改）、`notes`（笔记：同作业，批改只提意见）。`text` 一句话说明交什么。研究型单元一般用 notes 或 homework。

## progress.json（不要主动改）

`<主题>/.data/progress.json` 由模块和后台批改任务写，平铺的键：

- `quiz-<单元id>`：出题任务，`{status, result: {questions: [{id, q}]}}`。
- `answers-<单元id>`：用户的回答。
- `grade-<单元id>`：批改任务，`{status, result: {verdict: "pass" | "revise", summary, comments}}`。verdict 为 pass 就算这个单元完成。
- `manual-<单元id>`：用户自己标了完成（`{at}`）。

单元完成 = 批改通过或手动完成。总进度 = 完成的单元数 / 单元总数。

## 模块

组件都从 `@/components/plan` import，页面里只写引用。每个模块要有 id（本页内唯一，小写字母数字和 -），permissions 照下表。

这一节就是全部用法：照下面的写法原样写，只改 title、id 和 unit。组件只有 `unit` 这一个参数（单元页的两个组件要，指南页的不要），文字、样式、状态都由组件按 plan.json 和 progress.json 自己画。不用 EditableText，不用读「写交互模块」技能，也不用找组件源码（app 里看不到）。

| 组件 | 放在哪 | 显示什么 | permissions |
| --- | --- | --- | --- |
| `PlanOverview` | 学习指南 | 总进度、开始日期 / 每周小时（点开是按周月历，可以改）、现在学哪个单元和「去学习」 | `["data"]` |
| `PlanUnits` | 学习指南 | 全部单元按阶段分组：状态、第几周、交付方式、「去学习」 | `["data"]` |
| `PlanCalendar` | 任意（可选） | 单独的按周月历 | `["data"]` |
| `UnitGoals unit="u1"` | 单元页 | 这个单元的学习目标 | `["data"]` |
| `UnitDeliverable unit="u1"` | 单元页 | 交付：「去测试」（自测）、「交给助手批改」，批改中 / 需要修改 / 通过 / 手动完成 | `["data","assistant"]` |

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

单元页（unit 填这个单元的 id）：

````
```reading-module {"version":1,"title":"学习目标","format":"react","layout":"block","width":100,"id":"goals-u1","permissions":["data"]}
import { UnitGoals } from "@/components/plan"

export default function Goals() {
  return <UnitGoals unit="u1" />
}
```

```reading-module {"version":1,"title":"交付","format":"react","layout":"block","width":100,"id":"deliverable-u1","permissions":["data","assistant"]}
import { UnitDeliverable } from "@/components/plan"

export default function Deliverable() {
  return <UnitDeliverable unit="u1" />
}
```
````

用户第一次在模块里操作时，app 会问一次是否允许这个模块读写本主题的数据、请助手做事。
