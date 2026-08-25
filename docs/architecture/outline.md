# 主题大纲（Outline）

> **最后核实：2026-08-25（大纲修订与画布呈现职责拆分、v91 呈现元数据与七类模板接线）** ·
> 本文是索引：数据模型的逐列说明在 [data-model.md](data-model.md)（v90 / v91 条目），画布那一侧的
> 呈现口径在 [canvas.md](canvas.md)「大纲智能呈现」。这里只讲整条线怎么串起来。
> 注意与老画布系统里那个「大纲」区分：那一套（岛/簇/节点/大纲 rail/`apply_outline_change_op`）
> 2026-08-23 已整体退役，与这里的三表毫无关系。

## 定位

**一个主题至多一份大纲，它是这个主题「已经想明白的东西」的语义事实源。** 画布另行管理布局、模板、
组件、用户编辑和锁定状态；大纲页仍是语义大纲的只读视图。

三层定死，宁浅勿深（层级不由调用方指定，**由父节点推出**）：

- 一级 **议题**（issue）：短语，圈定讨论范围，本身不主张任何事（如「衰退的成因」）。
- 二级 **观点**（claim）：独立可读的完整陈述句。讨论到结论为止时，观点下面可以没有材料。
- 三级 **材料**（material）：可见的人机讨论中已经形成的可选展开（机制、步骤、数据、例子、清单）。
  只有可见回答本身已经展开、且能比观点多总结出信息时才创建；否则观点下面没有材料。隐藏思考、搜索
  命中和工具结果中未展示给用户的内容不能用于补全材料。出处是可选元数据：可见内容没有引文或出处时
  不传 `source`，有库内锚（`chunk_id`）时可点回原文。材料正文是解释性总结，不能写成标签加引文拼贴；
  材料下面不能再挂东西。

观点之间还有一层横向关系：**链接**（`conflict` 冲突 / `contrast` 对比），无向。

**语义大纲的写入口只有 agent**（MCP 的 `revise_outline`）。用户这一侧只读，加两个整份粒度的操作——
版本回滚与整份删除，都是「agent 直改不审批」的安全绳。

## 数据模型（v90 三表）

| 表 | 是什么 |
|---|---|
| `outline_nodes` | 一个节点。`parent_id` 自引用定层级，`position` 定同层顺序，`attrs_json` 放语义扩展；`canvas_region_id` / `canvas_card_id` 保留为兼容旧投影的快速映射，v91 bindings 才是托管关系事实源 |
| `outline_links` | 观点之间的一条链接。规范序 `a_node_id < b_node_id` + `UNIQUE(a,b,kind)` 防重 |
| `outline_versions` | 一次修订 = 一版：`seq` / `note`（人话说明）/ `author`（agent·user·rollback）/ `ops_json` + **全量 `snapshot_json`** |

逐列说明与「为什么这么定」见 [data-model.md](data-model.md) 的 v90 条目。三条要点：

- **纯函数是唯一的规则源**：校验与应用都在 `packages/core/src/outline/ops.ts`，命令层只做持久化。
  谁来写（app 渲染进程 / 测试 / 将来别的入口）都是同一套规则，工具层**不许再抄一份校验**。
- **写入是整主题重写**：读快照 → 应用原语 → DELETE 该主题三表的行 → 按新快照重插 → 记一版，
  单事务。换来「库里的状态永远等于最后一版快照」这条硬保证。
- **整批原子**：一批 ops 里有一条不合法，整批拒绝、一行不落库，报错说人话中文——那些话会原样
  回给 agent 看，它得据此改正重发。

## 8 个原语

| op | 语义 |
|---|---|
| `add` | 加一个节点。`parent_id: null` = 加议题，否则 kind 由父推出；`after_id` 定插在同层哪一条后面；材料的 `source` 可选（有明确出处时给 `{chunk_id}` 库内锚或 `{label}` 自由出处）；`temp_id` 供同批后续 op 引用这个还没落库的新节点 |
| `remove` | 删一个节点，**级联整棵子树 + 相关链接** |
| `update` | 改 `text` / `body` / `attrs`（attrs 浅合并）。出处四个字段一律挡回去——锚点落定就不许改，换出处只能删了重加 |
| `move` | 换父或调同层顺序（`new_parent_id` 缺省 = 不换父） |
| `merge` | 两条并一条：`from` 的子节点与链接归入 `into`，`from` 自身删除 |
| `split` | 一条拆两条：`into` 恰好两项，原子节点的分配**不重不漏** |
| `link` / `unlink` | 观点之间加/去一条 `conflict` \| `contrast` 链接 |

每次应用后同层 `position` 重排为 `0..n-1`——顺序是画布槽位顺序的唯一来源。

## 版本与回滚

**每版存全量快照而非逆操作**：大纲规模小（几十节点），回滚就退化成「恢复那一版的快照 + 记一个
`author='rollback'` 的新版本」，绕开逆原语的复杂度，历史也永远只增不改。

回滚有一处刻意的例外：**画布映射两列按节点 id 保留当下的值**，不跟着快照退回去。大纲页回滚只写
大纲事务，不隐式修改画布；若要同步呈现，必须随后显式 inspect / present。

**整份删除是唯一不留痕的写操作**（`deleteOutline` / `outlineDeletionStatements`）：三表的行一起清掉，
**版本历史也一起没**，所以回滚找不回来——它不是「清空内容记一版」，而是让这个主题回到「从没有过
大纲」，下一次修订从 v1 重新起步。安全感全靠页面上的二次确认；删除也不会隐式修改画布。

## MCP 大纲与呈现工具

工具的语义层在 `packages/core/src/tools/`；发给模型的 description 与 inputSchema 都写在
`tools/defs.ts` 里对应工具那一条上（那份定义即唯一来源）。对外 MCP 当前共 9 件工具，其中 6 件只读；
这条链路直接相关的是下面四件。

- **`read_outline`（只读，双路都能跑）**：平表 → 三层嵌套的 JSON，每个节点把 `node_id` 摆最前面
  （修订时引用节点全靠它，藏起来 agent 就只能瞎编）。主题还没有大纲时返回空 `outline` + 一句
  「这不是错误，用 revise_outline 从零建」——**空大纲不是失败**。两条路：无头的 reading-mcp
  在本进程直开 SQLite 执行（app 关着也能读，见 `packages/mcp/src/server.ts`），app 在跑时经薄桥
  进来的走 `src/services/mcpBridgeService.ts`，共用同一份实现。
- **`revise_outline`（写，只在 app 里执行）**：一批 ops + 一句人话 `note` = 一版。无头侧**不执行**，
  只把调用转发给正在跑的 app（`packages/mcp/src/appBridge.ts` → Rust `mcp_endpoint` → 渲染进程），
  由 app 统一执行大纲事务并广播 `outline:changed`。app 没在跑就如实说一句人话，并点明
  「只读工具不受影响」——这句话不说清楚，模型会以为整套工具都废了。
  工具层只做三件事：ops 归一（模型偶尔把整个数组塞成 JSON 字符串）、拦掉一眼就不合法的形状、
  把落库时的中文报错原样带回去；**深校验一律不在这里做**。成功后只返回新大纲版本并提示继续
  `inspect_canvas_presentation` / `present_outline`，不调用 projector，也没有 `projection_warning`。
- **`inspect_canvas_presentation`（只读，双路都能跑）**：在调用方已通过 `read_outline` 取得完整大纲后，
  读取当前大纲版本、v91 托管状态、用户修改和锁，并返回与运行时一致的模板、组件和卡片能力 Catalog。
  主题尚无项目时返回空 state，不创建项目。
- **`present_outline`（写，只在 app 里执行）**：接收完整 `PresentationPlan`，重查版本、约束和冲突后
  原子写入。`needs_decision` 与 `rejected` 都是正常结构化结果；有未裁定冲突或校验失败时零写入。

## 显式呈现链路

```
revise_outline（core/tools）
  → deps.writeOutline  → commands/outline.writeOutlineRevision（落库 + 记一版）
                       → outlineEvents.emitOutlineChanged（大纲页正开着就自己重读）

read_outline
  → inspect_canvas_presentation（读取 Catalog + 当前呈现状态）
  → 外部 Codex 按 reading-outline-to-canvas Skill 生成 PresentationPlan
  → present_outline（校验 → 冲突检测 → 原子应用或零写入返回）
```

呈现口径全部写在 [canvas.md](canvas.md)「大纲智能呈现」，不在这里重复。一句话：**议题 ↔ 区域、
观点 ↔ 卡片标题、材料 ↔ 卡片中的稳定生成块或组件**；用户自由块没有 `presentationBlockId`，不会被自动认领。
Catalog 暴露 `general`、`chronology`、`comparison`、`hierarchy`、`matrix`、`process`、`spatial`
七类真实可执行模板。旧 projector / projectionHook 文件仅剩历史测试引用，生产路径无调用者。

## 大纲页

- **入口两个**：左栏主题行 hover 出的大纲按钮，与右键菜单「查看大纲」。点进去整栏切成
  `mode='outline'`（同「主题树 ↔ 书籍列表」的切法，带返回）。侧栏整体宽度可拖（240~480px，记本地）。
- **只读**：人看，改走 agent。所以页面上没有逐条编辑入口，写操作只有两个整份粒度的：**版本回滚**
  （底部版本历史折叠区 → 二次确认 → 回滚 → 重读）与**整份删除**（顶部主题名旁的垃圾桶
  → 红色二次确认 → 清三表 → 重读）。两者都不隐式修改画布；没有大纲也没有版本历史时不摆删除键。
- 内容自上而下：主题名 + 最新版本一行小字 → 议题（可折叠，缺省全展开）/ 观点（链接记号、点开看
  可选材料）两级树 → 版本历史。材料正文完整展示；有 chunk 锚时出处可点，跳原文走的是**画布那条同款
  链路**（`resolveSourceCitation` → `agentShellStore.citationJump`，没注册才退 `citationJumpStore`）。
- **数据靠自己重读**：进来读一次 + 手动刷新按钮 + 听 `outline:changed` 窗口事件（agent 刚写完同一个
  主题就重读）。V1 不做实时订阅，漏掉一次不影响正确性——刷新按钮兜底。

## 关键文件

| 文件 | 职责 |
|---|---|
| `packages/core/src/db/schema/v70_plus.ts` | v90 大纲三表与 v91 呈现元数据三表的建表 SQL（迁移只追加不改写） |
| `packages/core/src/outline/types.ts`（181 行） | 快照与 8 原语的类型。原语侧用 snake_case（就是 agent 发来的 JSON），快照侧 camelCase |
| `packages/core/src/outline/ops.ts`（474 行） | **规则唯一源**：8 原语的校验与应用，快照进快照出的纯函数，整批原子、报错说人话 |
| `packages/core/src/outline/serialize.ts`（175 行） | 快照 ↔ 库行 / JSON 的形状转换，解析一律容错（脏一行不该让整份读不出来） |
| `packages/core/src/commands/outline.ts`（423 行） | 读写命令：`readOutlineTree` / `listOutlineVersions` / `writeOutlineRevision`（整主题重写 + 记一版）/ `rollbackOutline` / `deleteOutline`（三表清空，不留版本） |
| `packages/core/src/tools/{readOutline,reviseOutline,inspectCanvasPresentation,presentOutline}.ts` | 大纲读取/修订与画布检查/呈现的语义层（描述与 schema 在 `tools/defs.ts`） |
| `packages/core/src/presentation/` | 共享契约、Schema、七模板 Catalog、组件说明解析和呈现状态构建器 |
| `packages/mcp/src/server.ts` / `appBridge.ts` | 无头侧执行只读工具；`revise_outline` / `present_outline` 转发给在跑的 app |
| `src/services/mcpBridgeService.ts` | app 侧接线：大纲修订、画布检查与原子呈现分发；修订后只广播 `outline:changed` |
| `src/services/presentation/` | App 侧 Catalog 适配、状态读取、内容块对账与原子应用 |
| `src/services/outline/projector.ts` / `projectionHook.ts` | 已无生产调用者的旧投影实现；目前只被历史测试直接引用 |
| `src/services/outline/outlineTemplates.ts` | 七类内置模板的可执行资产与兼容映射 |
| `.agents/skills/reading-outline-to-canvas/` | 外部 Codex/MCP 的模板选择、卡片组织、组件使用与冲突处理指南 |
| `src/services/outline/outlineEvents.ts` | `outline:changed` 窗口事件的收发 |
| `src/services/outline/outlineViewModel.ts`（120 行） | 快照 → 大纲页那棵树的纯函数（链接按两端双向挂） |
| `src/components/LibrarySidebar/OutlineView.tsx`（407 行） | 大纲页本体（只读树 + 版本历史 + 回滚 + 整份删除） |
| `src/components/ConversationCanvas/SourceRefMark.ts` | 材料出处的 TipTap mark（点击由卡片容器认，见 canvas.md） |

## 待决项

- **用户改不了大纲**：V1 只读 + 回滚 + 整份删除，页面上没有增删改**单个节点**的入口
  （`author='user'` 这条路留着但没人走）。改一个错别字也得让 agent 改，要么就整份删了重来。
- **画布修改尚不能反向采纳到大纲**：当前能安全保留用户编辑并在 AI 再次呈现时形成冲突，但页面还没有
  「采纳到大纲」的直接入口。
- **版本历史只给最近 20 版**，再往前得去库里翻；也没有版本间的 diff 视图（回滚全靠 `note` 认版本）。
- **大纲没有跨主题视图**：一个主题一份，主题之间的观点冲突看不见。
