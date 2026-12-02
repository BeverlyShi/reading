# 两份示例

## 学习型：照一份 AI 自学路线排计划

用户贴来一张「AI 自学路线」截图：Python → 数学基础 → 机器学习 → 深度学习 → 大模型，每段列了课程和书。

问了三件事：每周 6 小时、12 月 7 日开始、会一点 Python。草案（对话里给）：

> 一共 5 个阶段、11 个单元，每周 6 小时大约 22 周，预计 2027 年 5 月初学完。
> 阶段一 编程基础：u1 Python 补漏（6 小时，自测）、u2 NumPy 与 pandas（8 小时，作业：用 pandas 分析一份数据）
> 阶段二 数学基础：u3 线性代数直觉（10 小时，自测）、u4 概率与统计（10 小时，自测）
> 阶段三之后先粗排：机器学习 3 个单元、深度学习 3 个单元、大模型 2 个单元，快学到时再拆。

确认后定下计划名「AI 自学」、id `ai-self-study`，建的文件（主题叫「AI」）：

```
AI/
  AI 自学/
    学习指南.md
    01 Python 补漏/01 Python 补漏.md
    02 NumPy 与 pandas/02 NumPy 与 pandas.md
    03 线性代数直觉/03 线性代数直觉.md
    04 概率与统计/04 概率与统计.md
  .data/plans.json
  .data/plan-ai-self-study.json
```

plans.json（主题里原来没有，新建；原来有就加一条）：

```json
{ "plans": [{ "id": "ai-self-study", "folder": "AI 自学" }] }
```

plan-ai-self-study.json 里 u1 的 page 写 `01 Python 补漏/01 Python 补漏.md`（相对「AI 自学」文件夹）。

学习指南.md：

````
跟着「AI 自学路线」学，从 Python 补漏到能读懂大模型论文，每周 6 小时。

```reading-module {"version":1,"title":"学习总览","format":"react","layout":"block","width":100,"id":"overview","permissions":["data"]}
import { PlanOverview } from "@/components/plan"

export default function Overview() {
  return <PlanOverview />
}
```

## 全部单元

```reading-module {"version":1,"title":"单元列表","format":"react","layout":"block","width":100,"id":"units","permissions":["data"]}
import { PlanUnits } from "@/components/plan"

export default function Units() {
  return <PlanUnits />
}
```

## 怎么用

点单元的「去学习」进单元页，看材料、做交付。交付由助手批改，通过了这个单元才算完成。后面的阶段快学到时跟助手说一声，再拆成单元。
````

01 Python 补漏.md：

````
补齐写数据脚本要用的 Python，跳过已经会的部分。

## 学习目标

```reading-module {"version":1,"title":"学习目标","format":"react","layout":"block","width":100,"id":"goals-u1","permissions":["data"]}
import { UnitGoals } from "@/components/plan"

export default function Goals() {
  return <UnitGoals />
}
```

## 学习材料

- [Python 官方教程 第 3–6 章](https://docs.python.org/3/tutorial/)：列表、字典、函数、模块，约 3 小时。
- [Corey Schafer 的 Python 入门播放列表](https://www.youtube.com/playlist?list=...)：挑第 5–12 集看，约 2 小时。

想把哪条导入这个单元，跟助手说就行。

## 交付

```reading-module {"version":1,"title":"交付","format":"react","layout":"block","width":100,"id":"deliverable-u1","permissions":["data","assistant"]}
import { UnitDeliverable } from "@/components/plan"

export default function Deliverable() {
  return <UnitDeliverable />
}
```
````

## 研究型：搞懂视频生成模型

用户说：「我想在一个月里搞懂视频生成模型，最后能给团队讲一次。」问了：每周 5 小时、下周一开始、要产出一份分享稿。

研究型的单元是要回答的问题，交付用 notes / homework。计划名「视频生成模型研究」、id `video-models`；如果这个主题里已经有别的计划，plans.json 里再加一条 `{ "id": "video-models", "folder": "视频生成模型研究" }`，两份计划各在各的文件夹里，互不影响。plan-video-models.json：

```json
{
  "startDate": "2026-12-07",
  "hoursPerWeek": 5,
  "units": [
    { "id": "u1", "stage": "弄清楚基本做法", "title": "扩散模型怎么生成视频", "hours": 5,
      "page": "01 扩散模型怎么生成视频/01 扩散模型怎么生成视频.md",
      "goals": [{ "id": "g1", "text": "能讲清楚从图片扩散到视频扩散多了什么", "check": "笔记里有一张自己画的流程" }],
      "deliverable": { "kind": "notes", "text": "一页笔记：流程 + 三个关键概念" } },
    { "id": "u2", "stage": "弄清楚基本做法", "title": "主流模型对比", "hours": 5,
      "page": "02 主流模型对比/02 主流模型对比.md",
      "goals": [{ "id": "g1", "text": "说得出 Sora、Veo、可灵在架构和效果上的差别" }],
      "deliverable": { "kind": "homework", "text": "一张对比表，至少四个维度" } },
    { "id": "u3", "stage": "形成自己的判断", "title": "现在卡在哪", "hours": 5 },
    { "id": "u4", "stage": "形成自己的判断", "title": "写分享稿", "hours": 5 }
  ]
}
```

页面结构和学习型一样：`视频生成模型研究/学习指南.md`、`视频生成模型研究/01 扩散模型怎么生成视频/01 扩散模型怎么生成视频.md`……page 都相对「视频生成模型研究」文件夹。研究型单元页的学习材料放论文、技术报告、讲解视频；材料不够时用 web_search 找几篇，列出来让用户挑，不要一次全导入。
