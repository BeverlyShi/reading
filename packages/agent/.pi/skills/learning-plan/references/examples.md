# 示例

示例里的链接只是写法示范；真做计划时每一条都要自己 web_search 找到、fetch_url 核实过再写。

## 学习型：照一份 AI 自学路线排计划

用户贴来一张「AI 自学路线」截图：Python → 数学基础 → 机器学习 → 深度学习 → 大模型，每段列了课程和书。

问了三件事：每周 6 小时、12 月 7 日开始、会一点 Python。草案（对话里给，只到单元，不列材料、不写交付）：

> 一共 5 个阶段、11 个单元，每周 6 小时大约 22 周，预计 2027 年 5 月初学完。
> 阶段一 编程基础：u1 Python 补漏（6 小时，能写处理数据的小脚本）、u2 NumPy 与 pandas（8 小时，能用 pandas 清洗和汇总一份表）
> 阶段二 数学基础：u3 线性代数直觉（10 小时）、u4 概率与统计（10 小时）
> 阶段三 机器学习：u5–u7；阶段四 深度学习：u8–u10；阶段五 大模型：u11

用户说「可以」。11 个单元不到 12 个，**全部展开**：每个单元按路线里列的课程找材料，web_search + fetch_url 核实后写进数据。定下计划名「AI 自学」、id `ai-self-study`，写的文件（主题叫「AI」）：

```
AI/
  AI 自学/
    学习指南.md
  .data/plans.json
  .data/plan-ai-self-study.json
```

单元文件夹和单元页**不建**：用户在学习指南上点「去学习」时 app 按数据建。

plans.json（主题里原来没有，新建；原来有就加一条）：

```json
{ "plans": [{ "id": "ai-self-study", "folder": "AI 自学" }] }
```

plan-ai-self-study.json（只列前两个单元，后面九个同样写全）：

```json
{
  "startDate": "2026-12-07",
  "hoursPerWeek": 6,
  "units": [
    {
      "id": "u1", "stage": "阶段一 · 编程基础", "title": "Python 补漏", "hours": 6,
      "goals": [
        { "id": "g1", "text": "能用列表、字典写小脚本处理数据" },
        { "id": "g2", "text": "会用函数和模块组织代码", "check": "能把一段脚本拆成几个函数" }
      ],
      "materials": [
        { "title": "The Python Tutorial", "url": "https://docs.python.org/3/tutorial/", "note": "第 3–6 章：列表、字典、函数、模块，已经会的跳过", "minutes": 180 },
        { "title": "collections — Container datatypes", "url": "https://docs.python.org/3/library/collections.html", "note": "看 Counter 和 defaultdict，处理数据最常用", "minutes": 30 }
      ]
    },
    {
      "id": "u2", "stage": "阶段一 · 编程基础", "title": "NumPy 与 pandas", "hours": 8,
      "goals": [{ "id": "g1", "text": "能用 pandas 读一份表、清洗、分组汇总" }],
      "materials": [
        { "title": "NumPy: the absolute basics for beginners", "url": "https://numpy.org/doc/stable/user/absolute_beginners.html", "note": "数组、索引、广播", "minutes": 90 },
        { "title": "10 minutes to pandas", "url": "https://pandas.pydata.org/docs/user_guide/10min.html", "note": "从头跟着敲一遍", "minutes": 60 }
      ]
    }
  ]
}
```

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

点单元的「去学习」进单元页，看材料。学完在单元页选「做自测」或「写笔记」，助手出题、批改，通过了这个单元才算完成。
````

告诉用户：「建好了学习指南和 11 个单元的计划。打开学习指南，点第一个单元的『去学习』开始。」

## 研究型：搞懂视频生成模型

用户说：「我想在一个月里搞懂视频生成模型，最后能给团队讲一次。」问了：每周 5 小时、下周一开始、要产出一份分享稿。

研究型的单元是要回答的问题，材料放论文、技术报告、作者讲解。计划名「视频生成模型研究」、id `video-models`；如果这个主题里已经有别的计划，plans.json 里再加一条，两份计划各在各的文件夹里，互不影响。plan-video-models.json：

```json
{
  "startDate": "2026-12-07",
  "hoursPerWeek": 5,
  "units": [
    { "id": "u1", "stage": "弄清楚基本做法", "title": "扩散模型怎么生成视频", "hours": 5,
      "goals": [{ "id": "g1", "text": "能讲清楚从图片扩散到视频扩散多了什么", "check": "笔记里能画出流程" }],
      "materials": [
        { "title": "Video Diffusion Models", "url": "https://arxiv.org/abs/2204.03458", "note": "第 3 节：怎么把图像扩散扩到时间维", "minutes": 90 },
        { "title": "Video generation models as world simulators", "url": "https://openai.com/index/video-generation-models-as-world-simulators/", "note": "时空 patch 和缩放的部分", "minutes": 40 }
      ] }
  ]
}
```

（只列了 u1。另外三个单元：u2「主流模型对比」、u3「现在卡在哪」、u4「写分享稿」，写法同 u1，goals 和 materials 都写全；找不到合适材料的在对话里说明，不编链接。）

## 展开一个阶段

另一份 20 个单元的计划（id `ml-roadmap`），建的时候展开了前三个阶段（u1–u12），u13–u20 只写了 id、stage、title、hours。用户学到第 12 单元，在单元列表上点了「阶段四 · 大模型」旁边的「展开这一阶段」，助手面板里发来「/学习计划 展开阶段四 · 大模型」。

1. 读 plans.json、plan-ml-roadmap.json、progress-ml-roadmap.json。
2. progress 里 `grade-u10` 的 comments 两次提到「注意力的矩阵形状说不清」：新阶段第一个单元的目标加一条「能写出自注意力每一步的矩阵形状」，材料加一篇带图解的讲解。
3. 对话里给草案：u13–u16 每个一句话目标、小时、两三条已核实的材料。结束这一轮。
4. 用户确认后，只改 plan-ml-roadmap.json 里 u13–u16 的 goals、materials（需要时调 hours、拆单元）。不建页面，不碰 progress。
