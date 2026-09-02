# 研究画布（ConversationCanvas）——已退役

> **最后核实：2026-09-02（退役记录）** · 本线已整体退役：2026-08-28 产品转向拍板（wiki 为中心的
> 线性页面，画布冻结、大纲线退役），2026-08-30 代码清退落地（`refactor(purge)` 两批：应用侧
> `76fd856`、core/MCP 包侧 `f57813c`）。本文由现状文档改写为退役记录，只回答「这条线曾经是什么、
> 现在还剩什么、历史去哪找」。

## 这条线曾经是什么

**两次清退要分开看**，退掉的是两套不同的东西：

- **老画布系统（更早，2026-08-23 单独清退）**：「岛 island → 簇 cluster → 节点 node → 大纲 →
  文章产出物」那一整套自动提炼与空间聚类（`canvas_clusters` / `canvas_nodes` / `canvas_islands`
  / `canvas_articles` 等一族表）。
- **写作卡片画布（本次，2026-08-30 清退）**：老系统退场后重建的形态——主题 / 单书两种镜头下的一块
  自由画布，一个 scope 一排平铺卡片，没有层级。最终形态由这几条线叠成：
  - **写作卡片**：一张卡是一个子主题的短文（固定 380×460，内部 Notion 式 TipTap 文档流），双击空白
    就地开写；静止 / 编辑两态分掉「滚轮归画布还是归卡内」。表 `canvas_cards`（v83，v89 加 `collapsed`）。
  - **布局模板与区域**：模板代码在 Worker 里求值、皮肤在 iframe 里显，区域按骨架摆一排槽位，卡片放进
    槽位；两条口径是「编辑区域只改 `slots_json` 不改模板代码」与「插入即快照」。表 `canvas_templates`
    （v85）/ `canvas_regions`（v86）。
  - **组件库与我的资产**：卡内可插沙箱 iframe 组件方块（`canvas_components`，v84）；风格 / 组件 / 模板
    三类资产统一走「AI 造草稿 → 送审 → 用户裁定」的审核链，批准只签一次性凭证、发布仍由 AI 回来做。
  - **卡片引用与关联卡**：引用是正文里的一个 `cardRef` mark（**没有引用表**），画布上唯一的一种边就是
    从引用派生的只读连线；被引用的卡可以「收起」，只从引用处弹出。
  - **卡内媒体块**：图片 / 音频 / 视频落进 app 数据目录，正文只留一个 id，登记在 `canvas_card_media`
    （v88），两条 GC 负责回收。
  - **大纲智能呈现**：v91 三张 presentation 表 + 七类模板 Catalog，外部模型经
    `inspect_canvas_presentation` / `present_outline` 把 v90 语义大纲显式呈现成区域与卡片，
    托管绑定与 AI 基线保护用户改动，冲突整批零写入。见 [outline.md](outline.md)。

## 现在还剩什么

- **代码基本删净**：`src/components/ConversationCanvas/`（含 `canvas.css`、模板引擎与 Worker、组件 /
  媒体方块、我的资产面板、引用那一族组件）、画布工作台页 `src/pages/CanvasWorkspacePage*`、四个画布
  store（卡片 / 区域 / 样式 / 资产审核）、`src/services/presentation/` 与 `src/services/outline/`、
  MCP 侧四件画布资产工具，均已不存在。
- **只剩一条读路径**：`src/services/canvas/` 留下 `cardDocs.ts` / `dbUtil.ts` / `types.ts`，
  `canvas_cards` 的唯一生产读方是 MCP 的 `read_excerpts`（读用户当年写下的卡片正文，book 与 project
  两个镜头各读一遍按 id 去重）；应用侧没有任何写入口。`CanvasScope` 类型仍被阅读器与 agent 外壳当作
  「书 / 主题镜头」的范围标识复用。
- **入口已摘**：侧栏点主题只展开折叠，不再开画布；设置 / 新建主题 / 拖书归类保留。
- **表还在，但无读写**：v83–v91 的画布相关表（`canvas_cards` / `canvas_components` /
  `canvas_templates` / `canvas_regions` / `canvas_card_media` 与 v91 三张 presentation 表）建表 SQL 仍留在
  `packages/core/src/db/schema/v70_plus.ts`，迁移只追加不改写；除上面那条 `canvas_cards` 读路径外没有
  任何读写方（老画布那一族另有 Rust 删书 / 删主题级联清理会顺手清行）。逐列说明见
  [data-model.md](data-model.md)（历史口径）。
- **文档归档**：`docs/画布布局模板-实施方案-20260823.md`、`docs/写作卡片内嵌媒体块-实施方案-20260823.md`、
  `docs/卡片引用与关联卡-实施方案-20260823.md`、`docs/画布资产V2-技术方案-20260826.md` 等方案稿仅作
  历史记录；本文旧版（完整的现状描述，含全部组件清单与工程约束）见 git 历史。

## 为什么退役

2026-08-28 产品定位收敛为「wiki 为中心的个人内容工作台」：知识沉淀走线性 wiki 页面（见 wiki / 输出
tab 相关需求线），不再维护「空间画布 + 卡片摆位」这条平行结构——同一份内容既要在画布上摆一遍、又要在
页面里写一遍，维护成本与认知成本都翻倍。大纲线同期退役（那是与老画布的「大纲」无关的另一套东西），
见 [outline.md](outline.md)。
