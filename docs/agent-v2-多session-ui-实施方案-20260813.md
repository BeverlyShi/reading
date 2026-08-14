# Agent V2 多 Session UI · 实施方案

> 依据：用户交互 demo `reading-agent-loop-hard-cut/docs/prototypes/multi-session-agent-panel.html`
> （交互定稿，样式仅供参考——实现一律用本仓库的 Tailwind v4 + shadcn/ui 体系，不照抄 demo CSS）。
> 数据层已通（阶段 3）：`setActiveSessionId` / `listSessions` / `createSession` / `renameSession` /
> `deleteConversation` 都在等 UI 接。本方案是唯一实施依据。

## 0. 范围裁定

**做**：标题即会话切换入口（下拉历史 + 搜索 + 分组）、新建临时会话（首条消息才落历史、
标题取自首问）、切换、重命名、删除（含当前会话删除后的落点）、后台完成 + 未读点 + 运行中
指示、草稿按会话保留。

**不做（本期明确裁掉）**：
- demo 里 composer 上方的「本轮检索范围 + 调整范围」编辑器——scope 是每轮提问时
  「模型建议 + 代码验真」自动解析的，没有用户手动设定的数据通道（PRD §4.1：UI 本期只负责
  选择与创建 Session）。整条 scope-row 不实现。
- 会话滚动位置逐会话恢复——切换后直接落底（聊天惯例）。demo 有此细节，成本高收益低。
- 「最近选中的 Session」跨启动持久化——activeSession 是内存态，重启回默认会话，本期接受。

## 1. 现状锚点（scout 已核对）

- 面板：`src/components/ChatPanel/ChatPanel.tsx`（标题栏 :90-95，删除按钮 :138-146，
  确认弹窗 :320-353）；编排 hook `useChatPanel.ts`（历史加载 effect :99-104 依赖
  `[convKey]`，`convKey = useActiveSessionId()`）。
- **切换会话 = `setActiveSessionId(id)`，历史加载与断点投递（useResumeDelivery）自动跟随。**
  全仓目前没有任何 `setActiveSessionId` 调用方。
- 删除现状：`useChatPanel.handleClearConversation`（:163-182）= `deleteAgentConversation(convKey)`
  + `clearConversation(convKey)`，成功后清 UI。
- 样式：Tailwind v4 行内类 + `cn()` + shadcn/ui（`src/components/ui/`），ChatPanel 无独立 CSS。

## 2. 新增模块

| 文件 | 职责 |
|---|---|
| `src/stores/agentSessionUiStore.ts` | zustand：sessions 缓存、runningSessionId、unread 集合、temp 会话态、drafts 映射。**不持有消息数据**（与 agentShellStore 同纪律） |
| `src/components/ChatPanel/SessionSwitcher.tsx` | 标题触发按钮 + 历史 popover（搜索/分组/行/行菜单）+ 重命名/删除 Dialog |
| `src/components/ChatPanel/sessionUiHelpers.ts` | 纯函数：标题派生、相对时间、分组（今天/过去7天/更早），配单测 |

## 3. 交互规格（与 demo 对齐处逐条标注）

### 3.1 标题触发与历史 popover

- ChatPanel 标题栏左侧改为会话标题按钮（当前会话 title + chevron，hover 底色，
  aria-expanded）；临时会话显示「未保存」小徽标。标题来源：sessions 缓存中 active 行的
  title；临时态显示「新对话」。
- 点击展开 popover（面板内绝对定位，Esc/外点关闭）：顶部「历史会话」+「新对话」小按钮 +
  搜索框（按 title 过滤即可，demo 里的 scope 搜索无数据来源，不做）；列表按 lastActiveAt
  分组「今天 / 过去 7 天 / 更早」，行 = 状态点（运行中 spinner / 未读实心点 / 默认灰点）+
  标题 + 相对时间，active 行高亮；行 hover 出「…」菜单（重命名 / 删除会话）。
- popover 每次打开时 `listSessions()` 刷新缓存；增删改后也刷新。

### 3.2 新建临时会话（demo 语义：首条消息才落历史）

- 「＋」（标题栏与 popover 内各一个入口）：**不写库**。本地生成 id（沿用 sessionStore
  `session_${Date.now()}_${random}` 的格式），存进 store 的 temp 态，`setActiveSessionId(tempId)`
  ——历史加载对不存在的会话返回空，自然出空状态。焦点落输入框。
- 空状态在临时会话下补一行提示文案：「发送第一条消息后才会保存到历史会话」（复用/扩展
  ChatEmptyState，成本高就在其下方加一行小字）。
- **首条消息发送时**：先 `await createSession({ id: tempId, title: 派生标题 })` 再走原
  发送链路（appEntry 的 createConversation 幂等，撞行无害），随后清 temp 态、刷新列表。
  标题派生：取首问压缩空白、去标点换行，超 18 字截断加省略号（同 demo createTitle）。
- 临时会话被切走且从未发送 → temp 态丢弃，无任何残留（不写库所以无需清理）。

### 3.3 切换

- 行点击 / Enter：保存当前草稿到 drafts 映射 → `setActiveSessionId(id)` → 关 popover →
  清该会话 unread。输入框回填目标会话草稿（drafts 映射，无则空）。
- 草稿映射只在内存（store），不落库。

### 3.4 流式进行中的切换（本方案最关键的正确性约束）

答案**永远写回发起任务的会话**（数据层已保证：assistant turn 按 task.request.conversationId
落库）。UI 层必须补齐三件事：

1. **发送时记下 `streamSessionId`**（= 发送那一刻的 convKey），存 store 的 runningSessionId。
2. **切走后 token 不许灌进当前视图**：useChatPanel 里所有流式期间的 setMessages 类回调
   （onToken / onProgress / onCitations / onDone / onError…具体名单以 useChatStream 现实现
   为准）统一加守卫——仅当 `activeSessionId() === streamSessionId` 时才更新 UI 状态。
   守卫加在 useChatPanel 的回调包装层，不改 useChatStream 内部协议。
3. **完成时的三种落点**：
   - 全程没切走：现有就地 finalize 路径原样保留，一行不改。
   - 中途切走过、完成时人已回来（曾发生过 convKey ≠ streamSessionId 的时刻）：完成后
     `loadHistory(convKey)` 重载一次（流式占位已被切换时的历史重载冲掉，就地 finalize
     无处可挂）。用一个「切走过」标记区分这两种情况。
   - 完成时人在别的会话：把 streamSessionId 加进 unread 集合，toast「“<标题>”已完成」；
     不动当前视图。runningSessionId 清空。
4. **切回运行中的会话**：历史重载后，若 runningSessionId === convKey，在消息尾部补一个
   「正在研究」占位指示（复用现有 thinking/进度组件里最便宜的一种；不要求恢复逐 token
   流式），完成后按第 3 条重载。
5. **停止按钮**：只在当前视图就是 streamSessionId 时可用/生效；在别的会话不展示停止态。
6. 运行中允许在别的会话发起新提问吗？——**本期不允许并发两个 run**（现有单 controller
   架构），运行中切到别的会话时输入框禁用并提示「另一个会话的回答正在进行中」。这与 demo
   略有出入（demo 演示了后台并行），但并发多 run 是执行层改造，不属于 UI 期。

### 3.5 重命名 / 删除

- 重命名：行菜单 → shadcn Dialog（输入框，最长 42 字，空值不提交）→ `renameSession` →
  刷新列表；改的是 active 会话时标题栏同步。
- 删除：行菜单 + 标题栏删除按钮（现「删除全部对话记录」按钮改语义为「删除当前会话」，
  文案与确认弹窗同步改）。确认弹窗沿用现有 Dialog，文案含消息不可恢复提示。
- 执行：`deleteAgentConversation(id)` + `clearConversation(id)`（沿用 handleClearConversation
  的顺序与失败口径），但**必须按 id 参数化**：删非当前会话不许清当前视图。
- 删除当前会话后的落点：`listSessions()` 取最新一条 → `setActiveSessionId`；一条不剩 →
  进临时新会话态（3.2）。删除运行中的会话：先走现有 stop/cancel，再删。
- 默认会话 `global:main` 可删（行为同普通会话；下次启动 ensureDefaultSession 会重建空行，
  但只要用户已有别的会话，落点逻辑不受影响）。

## 4. 边界与纪律

- agentShellStore 保持「不持有对话数据」；session UI 状态一律进新 store。
- ChatPanel.tsx 已超 400 行债务线，SessionSwitcher 必须独立成组件文件，ChatPanel 只加
  挂载点与少量接线，不许把列表渲染写进 ChatPanel。
- 服务层调用全部走现有导出（sessionStore / appEntry / aiChatService），不新开持久化通道。
- `listSessions` DB 不可用返回 []（浏览器预览）：popover 显示空态文案，不报错。

## 5. 测试与验收

- 单测：sessionUiHelpers（标题派生/分组/相对时间）、agentSessionUiStore 状态迁移
  （temp 建立→首发落库态、unread 置入/清除、runningSessionId 生命周期）、切换守卫逻辑
  （可测的纯函数部分）。
- `pnpm tsc --noEmit` + `npx vitest run --maxWorkers=4` 全绿。
- 人工验收清单（用户在预览 app 做）：建临时会话→首发→出现在历史；运行中切走→切回→
  完成落原会话 + 未读点；删除当前/非当前会话；重命名；草稿保留；搜索与分组。
