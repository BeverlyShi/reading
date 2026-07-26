# Agent V2 焦点冻结:假 currentBook 问题与修复方案

> 2026-07-26 讨论定稿。背景:Agent V2 入口环节将「当前焦点」冻结成 FrozenTask 时,
> `currentBook` 在主题工作台情境下是代码兜底出来的假信号,不是用户真实的阅读状态。

## 一、问题背景

### 现象

Agent V2 工作流程描述中,入口环节会把「当前焦点冻结成 FrozenTask」。曾有说法称
「入口处永远存在用户正在阅读哪一本书」——这在实现层是真的,但在语义层是错的:
**主题工作台(研究画布)入口下,那本"当前书"是代码兜底选出来的,用户可能根本没在读它。**

### 假 currentBook 的完整链路

1. **画布页兜底选锚点书** — `src/pages/CanvasWorkspacePage.tsx`(chatBook 的 useMemo):
   `chatBook = openBookId 对应的书 ?? memberBooks[0]`。用户从主题直接进画布、没开任何书时,
   chatBook 就是**首本成员书**。注释自己承认是权宜(「项目级对话归 BEV-188 后续」)。
   根源是 V1 时代对话是书的附属:消息落库(`saveMessage(book.id, ...)`)、历史读取都锚在 book.id 上。

2. **入口无条件冻结** — `src/services/agentV2/appEntry.ts` 的 `focusFor`:
   不做任何判断,直接 `focus.currentBook = bookRef(bookCtx.bookId)`。
   而系统里已有正确信号 `ResearchScope.focusBookId`(明确定义 `null = 纯画布、未打开任何书`),
   但 `focusFor` 组装焦点时只用 scope 生成 `currentTopic` / `mentionedResources`,
   **focusBookId 根本没被读过**。

3. **防幻觉机制被架空** — `src/services/agentV2/probe/payload.ts` 的 `focusBlock`:
   专门处理「焦点为空时要显式告诉模型『本轮没有当前书』,否则模型会脑补」。
   但因为上游永远塞一本假书,这个分支在主题入口下永远不会触发。

### 为什么「打开的书」也不能当信号(比想象的更严重)

进一步排查 `src/pages/CanvasWorkspacePage/useBookScope.ts`,发现画布里**不存在任何
可靠代表「用户正在读这本书」的状态**:

- **`openBookId` 是粘性的,永不清空**。`closeReader()` 只把 `readerOpen` 置 false,
  `openBookId` 保留。用户开过书 A、关掉面板,一小时后在纯画布提问,冻结的"当前在读"依然是 A。
- **`openBookId` 会被非阅读意图改写**。点引用「进原书这一处」、点节点「看原文」都会调
  `openReader`。用户只是核对一眼出处,那本书就成了"当前在读"。
  在「讨论到哪本打开哪本」的使用方式下,它是浏览痕迹,不是阅读意图。
- **`focusBookId`(画布聚焦)语义是视图过滤器**(「收起其他来源只看这本」),
  拿它当"在读"同样是过度解读。

### 实际影响

- **探测环**:模型在纯画布场景收到 `currentBook: 《首本成员书》`,会把「这本书怎么说」
  错误消解到首本成员书,且在 `confidence: 'high'` 下最难查。
- **研究环**:`resourceResolver` 把 selection / prior_turn 类范围兜底回落到 currentBook,
  纯画布下会兜到一本用户没在读的书。

## 二、修复方案

原则:**按信号的真实强度分层——只给真的,不给猜的。**

### 1. 主题工作台入口(有 scope):不冻结 currentBook / currentChapter

`focusFor`(appEntry.ts)改为:`bookCtx.scope` 存在时,不设置 `currentBook` 与
`currentChapter`。模型拿到 `currentTopic` + `mentionedResources`(成员书清单)。
用户问「这本书怎么说」而无法消解时,走探测环既有的 clarify 决策卡问一句
「你指的是哪本」,比拿着可能错的书名自信作答要好。

副作用即收益:payload 里「本轮没有当前书籍」的显式声明终于能正常触发,防幻觉机制闭环。

### 2. 单书阅读器入口(无 scope):保留 currentBook / currentChapter

用户就是在读这本书,信号是真的,对指代消解(「这本书」「作者这里想说什么」)有实际价值。
行为不变。

### 3. 选区例外:书跟着选区走,不跟着全局状态走

用户选中一段文字追问时,那段文字出自哪本书是确凿事实(选区发生时
`readerOpen && openBookId` 必然指向正确的书)。改法:

- 冻结选区时,把**来源书**一并存进 selection 焦点(类型层面唯一的净变化:
  selection 结构加来源书字段)。
- `resourceResolver` 的 selection / prior_turn 兜底改为用选区自带的来源书,
  不再依赖全局 `focus.currentBook`。

### 4. `fallbackScope`:修复重试优先于范围放宽(probe/normalize.ts)

模型给的范围全部非法、但用户有来源约束时,现兜底落到 currentBook。

初版方案曾定为兜底分层「currentBook → currentTopic → 抛错」,但被
「仅根据 HBM 上篇……」场景推演否定(见第三节):用户明确点名单篇时,
兜底到 currentTopic 等于**默默把范围放宽到整个主题**,恰恰违背「仅根据」——
比抛错更糟,因为它安静。

修正后的顺序,即探测环新增的一个环节:

1. `currentBook` 存在(单书入口)→ 照旧兜底到它,confidence low。
2. 否则**先抛 `ProtocolValidationError` 走修复重试**——重试报错文案里
   `describeRefIndex` 会把合法 ref 清单完整列一遍,给模型第二次匹配机会。
3. 重试仍失败 → 不做 topic 兜底,走 blocked 交付,把「没找到你说的那篇」
   明说出来。宁可多问一句,不做安静的范围放大。

## 三、场景推演:「仅根据 HBM 上篇,用文章的『接驳车』比喻解释……」

用来验证修复后点名来源的指代消解是否成立。前提:主题「投资与产业链分析」下
不存在一篇明确叫「HBM上篇」的文章——它是用户起的**别名**。

### 消解不依赖 currentBook,原材料是成员书清单

主题画布入口下 `mentionedResources` 装着全部成员文章(带真实标题),经
`refIndex.ts` 以 `named_book` 进入 `available_refs` 白名单。消解 = 探测模型拿
别名和清单 label 做**语义匹配**(systemPrompt 指代消解顺序第 2 条
「用户明确点名且 focus 中存在的对象」)。模糊别名 → 真实标题正是 LLM 擅长的,
不需要精确字符串匹配。本次修复(去掉假 currentBook)对这条链路零影响。

### 三种结局,各有机制接住

1. **唯一匹配**(如《HBM 深度报告(上)》)→ `resolved` + `named_book`,
   resolvedQuestion 写成真实标题,「仅根据」落成 `book_only`。
2. **多个候选**(两篇 HBM 文章、没标上下)→ `ambiguous` + candidates →
   clarify 决策卡;用户点选后 selectedOption.targetRefs 在重探时依然合法
   (refIndex.ts 挂起决策规则)。
3. **完全匹不上** → prompt 规定「无法不猜测地生成唯一 resolvedQuestion → clarify」,
   问用户,不硬猜。

护栏:模型编造 ref → `validateTargets` 按白名单剔除 + 外发 `probe_ref_rejected`;
全剔光 → 走第二节第 4 条的「修复重试 → blocked」链路(不做 topic 兜底,
理由见该条)。

边界:探测环只负责把「HBM上篇」落到某篇文章,**不验证文中真有「接驳车」比喻**——
那是内容层的事,研究环检索不到就走 blocked / partial 交付。

### 实操依赖:成员文章标题质量

这条链路的匹配质量完全取决于成员文章标题。导入的网页文章标题被截断或是乱的
(比如全叫「微信公众平台」),别名匹配就会大量退化成 clarify。数据层问题,
不在本次改动范围,但直接决定该场景体验,记录在此。

## 四、讨论中排除的改法(为什么不这么做)

- **删掉输入类型 `ProbeContextFocus` 的字段** — 不删。`currentBook?` / `currentChapter?`
  本来就是可选字段,「主题情境下缺席」靠组装逻辑实现,类型不用动;反而要**加**
  selection 的来源书字段。
- **删掉 `ScopeTarget` 的 `'current_book'` 枚举值** — 不删。它表达「用户说的『这本书』
  指他正在读的那本」这个判定,单书入口下依然每天发生;且 type 决定检索路径,
  `current_book` 与 `named_book` 行为不同(见 refIndex.ts 注释)。主题画布下模型
  天然产生不了 current_book target——available_refs 白名单里没有那个 ref,已被挡住。
- **删掉 `ResolvedScope` 类型** — 绝对不能删。它是探测环核心输出、研究环输入合同
  (`resolveResources` 消费 `targets` 决定检索范围),`named_book` / `current_topic` /
  `ambiguous` 澄清等全不依赖 currentBook,删了整条研究链路断掉。
- **拿 `readerOpen && openBookId` 或 `focusBookId` 当弱信号传给模型** — 不传。
  如上分析,画布里这些状态都不代表阅读意图,弱信号 + 高自信模型 = 更隐蔽的错误。

## 五、涉及文件清单

| 文件 | 改动 |
| --- | --- |
| `src/services/agentV2/appEntry.ts` | `focusFor`:有 scope 时不填 currentBook/currentChapter;冻结选区时带上来源书 |
| `src/services/agentV2/protocol/shared.ts` | selection 焦点结构加来源书字段(唯一类型变化) |
| `src/services/agentV2/research/resourceResolver.ts` | selection/prior_turn 兜底改用选区自带来源书 |
| `src/services/agentV2/probe/normalize.ts` | `fallbackScope`:currentBook → 修复重试 → blocked(不做 topic 兜底) |

不在本次范围:`chatBook = memberBooks[0]` 兜底不能直接删——消息落库/历史读取仍锚在
book.id 上(V1 遗留绑定),彻底解耦(会话落库改挂 conversationId)是另一件事,单独立项。
