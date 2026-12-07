# 服务层与 AI 链路

> **部分过时（2026-12-07）**：知识库服务进程、接口契约、模型网关上线后，本文不少内容已不准，以 [backend-api.md](backend-api.md)、[knowledge-service.md](knowledge-service.md) 为准；重写排在架构方案 v2 收尾（C2）。

> 最后核实：2026-10-16（MCP 写入口跟上概念 / 实体属于主题的口径，见「主题的真源」下一段）· 更早核实 2026-09-06（app 内置 agent 整体退役后）· 应用内不再有对话 / agent 链路：
> `agentV2/`（单 Agent tool loop、上下文与持久化）、`aiChat*`（V1 对话层、证据账本、守门、
> trace 落盘）连同评测配套（投资覆盖评测、RAG 评测、指标脚本）已整体删除，`agent_*` 系列表
> 一并退役。检索取数口抢救进 `src/services/search/`，供 MCP 侧继续使用。
> 画布 AI 那一族服务（提炼落卡 / 关系判定 / 落位 / 去重 / 分岛 / 生成文章）连同 `prompts/skills/`
> 早于 2026-08-23 删除，画布线本身也已整体退役（见 [canvas.md](canvas.md) 的退役记录）。
> 本文档现在只讲还活着的部分：服务商与 Key、LLM 统一适配层、prompt 管理、服务分组、MCP 对外工具。

## AI 服务商（3 家，Key 全部走 Keychain）

| 服务商 | 用途 | Key provider | 入口 |
|---|---|---|---|
| DeepSeek | 翻译、主题归类、切块上下文标注、转写清洗；助手对话；联网搜索 / 读网页 / 识字 | `deepseek` | **模型网关 `@reading/core/gateway`，跑在知识库服务里**（界面经 `llm/llmClient` → `models.*`，Key 不进界面；助手经 `models.agentModel` 向服务取服务商、模型与 Key） |
| SiliconFlow | 向量化 BAAI/bge-m3（1024 维，经 `VITE_EMBEDDING_PROXY_URL` 代理） | `siliconflow-proxy` | `embeddingService`（不走 llm 层：embedding 接口形态不同） |
| Dashscope（阿里百炼） | 音视频转写 ASR + 说话人分离 | `dashscope` | `transcriptionService`（Rust invoke，不走 llm 层） |

- **Key 存取统一走 `apiKeyStore.ts`（BEV-298 P0）**：保存只写 Keychain（dev 构建保留 SQLite settings 兜底）；读取时对历史明文行做一次性懒迁移（回写 Keychain 成功后删行）。`translationService.getApiKey` 保留为兼容薄封装（部分服务仍用它预检 Key 后经 `opts.apiKey` 透传），**禁止再直接读写 settings 表存 Key**。
- 容错哲学：无 Key 静默跳过（llm 层抛 `NoApiKeyError`，调用方识别后走各自的静默/兜底口径）；向量化失败退回全文检索；LLM 调用失败经重试后明确报错（不静默）。

## 联网检索残余（**链路已随 agent 退役**）

工具层（`web_search` / `read_webpage`）、W 证据账本、出口守门与 [W n] 前端渲染随 agent 整体删除，
应用内已无任何联网检索入口。仅两个服务文件留在原地、当前无调用方：`webSearchService.ts`
（中文→博查 / 英文→Tavily 的语言路由 + fallback + rerank 弱命中判定）与 `webReadService.ts`
（Tavily Extract 主 + 原生 `appFetch` 抓取降级）。两家供应商的 Key 仍由设置页写入 Keychain
（提供名 `tavily` / `bocha`）。要么将来接新消费方，要么连同 Key 入口一起清掉，别当成现行链路读。

## 模型网关（`packages/core/src/gateway/`，2026-12 架构任务 11：三套接入合一）

此前界面的 `llmClient`、`core/deepseek`、助手里的 pi-ai 各管各的 Key、重试、超时、用量，换服务商要改三处。
现在三方都经同一个与进程无关的网关（`@reading/core/gateway`，不碰 `node:*`，界面可直接引）：

```
界面业务服务（翻译 / 归类 / 转写清洗 / 切块上下文标注）
  → src/services/llm/llmClient.ts：getApi().call('models.complete' | 'models.stream')（流式按网络批次推片，可取消）
  ⇢ 知识库服务进程（core/service/models.ts 的 createModelService，任务 11b）
  → gateway.ts  createGateway(deps).chatComplete / chatStream（DSML 兜底、用量计量）
  → models.ts   TASK_MODELS（任务 → 服务商 + 模型）· AGENT_MODELS（助手下拉）· EVAL_MODELS（评测台 --model）
  → providers/  登记表（服务商名、地址、钥匙串条目、环境变量、历史 settings 键）+ 对话适配器（现仅 deepseek；
                anthropic 只登记给评测台，经 Pi 发请求，没有适配器）
  → http.ts     fetchWithRetry（429/5xx/网络错指数退避 + 超时）· readSseStream（空闲超时）
  → usage.ts    UsageMeter：服务里一份，models.usage 查；每次调用另记一笔 model-call 进诊断日志（不记正文）

Key：主进程读钥匙串交给服务（{ type: 'keys' }，服务起来时、设置里改 Key 后各交一次），服务进程不碰钥匙串；
     都没有时服务再看 settings 里早年的明文行（只读，迁进钥匙串仍由设置页做）。界面只问 models.hasKey。

助手（packages/agent，独立 utilityProcess）
  → 主进程给它一个知识库服务端口（serviceHost.subscribeServicePort，服务重启后再给）
  → models.ts 的 AgentModelSource：开会话时经 models.agentModel 取各下拉模型的服务商、Pi 模型 id 与 Key；
    每轮用量经 models.recordUsage 报回服务。命令行、评测台没有服务端口，本进程直接查网关的表 + readProviderKey
  → Pi 的 ModelRuntime 仍负责对话的 HTTP（流式、思考、图片、工具调用由 Pi 处理），网关只定「哪家、哪个模型、哪把 Key」

评测台（packages/mcp/src/eval/models.ts）：--model 落到哪家哪个模型取 EVAL_MODELS，Key 经 readProviderKey

core/deepseek（搜索 / 读网页 / 识字）：地址取自网关的 DEEPSEEK_TOOLS_BASE_URL，Key 仍由调用方传（助手里是服务给的 DeepSeek Key）
```

- **换服务商 / 换模型只改网关**：`providers/` 加一个适配器并登记一行，`models.ts` 改映射；界面业务、助手代码都不动。
- Node 侧（服务进程、助手、命令行、评测）用 `@reading/core/gateway/node` 的 `createNodeGateway()` / `readProviderKey()`。
- 没有服务进程时（测试、浏览器预览），界面的 `getApi()` 在进程内跑同一份 `createModelService`。
- 遗留：翻译 store（`src/stores/translationStore.ts`）和阅读页 / 转写页仍读一次 Key 只为判断「有没有」，
  `translate()` 已不用它；改成 `models.hasKey` 后界面就完全不碰 Key（等 stores 那条线放开）。

**AbortSignal 透传**：`chatComplete/chatStream` 的 opts 收 signal，`aiFetch` 与 `readSseStream`
（网关 `http.ts`）都认它——内部超时抛「超时」错误（默认继续重试，`retryOnTimeout: false` 可让超时即
放弃），外部 abort 抛 `DOMException('Aborted','AbortError')` 且**不重试**，两者由 `isAbortError(e)`
（网关 `errors.ts`，`llm/types.ts` 转出）区分。流式正文期靠 `readSseStream` 的 `reader.cancel()` 物理掐断——`aiFetch` 的
signal 监听器在返回 Response 时就移除了，此后的 SSE 读取不感知 signal，这层兜住。

- 按功能混搭服务商（如对话 A 家、提炼 B 家）也只改网关的 `models.ts`。
- 任务→模型现状见 `models.ts`（单一来源）：翻译 / 切块上下文标注 / 转写清洗走 v4-flash，主题归类走 v4-pro；对话与 agent 那一族档位（`chat` / `research` / `researcher` / `agentResearch` / `evidenceSufficiencyJudge` / `answerComposer` / `summary` / `evalJudge`）随 agent 退役删除。**2026-08-23 随老画布删除的档位**：`cardExtract` / `cardExtractLead` / `frameworkDims` / `materialMerge` / `articleDraft` / `dedup` / `clusterDedup` / `relation` / `placement` / `island` / `agentLab`（连同各自的 max_tokens 常量）。
- DeepSeek 适配器兜住的坑：thinking 开启时不传 temperature；`errorLabel` 保持既有报错口径（`DeepSeek <status>: …`）；thinking 模式下 tool 回路必须把 `reasoning_content` 原样传回（parseResponse 已捕获、ChatResult.reasoningContent 透出，assistant 回灌消息带 `reasoning_content` 字段，否则 DeepSeek 400）。**对话（chat）恒传 `thinking:false`**——v4-flash 服务端默认开思考，漏传曾致线上 400（2026-07-05）。
- 本轮重构收口的历史欠账：2 份手写 SSE 解析（aiChat / canvasExtract）删除；6 处 `appFetch` 裸调（relation / placement / dedup / clusterDedup / island / translation）自动获得超时+重试；`deepseek-chat`（2026-07-24 弃用）两处残留（转写清洗 / 翻译）已换 v4-flash。

## Prompt 集中管理（`src/services/prompts/`）

一服务一文件，只放字符串常量与 `buildXxx()` 模板函数；解析、容错、编排逻辑留在服务内。
**2026-08-23 起只剩 3 个文件**：`category.ts` / `transcript.ts` / `translation.ts`——画布那一族
（cardExtract / canvasExtract / relation / placement / dedup / clusterDedup / island / articleDraft）
与 `prompts/skills/` 子目录（skill 预设机制：`outlineExtraction` / `articleWriting` / `skillPresetStore`）
随老画布系统一并删除。**改 prompt 措辞只动这个目录。**（历史：拆分时曾把 `buildSystemPrompt` / `defineTools` / `buildPlacementUser` / `ISLAND_MIN`/`MAX` / `EVIDENCE_EXTRACT_PROMPT` 等符号由原服务 re-export 保持导入面不变——这些符号与它们的服务现已全部删除。）

## 服务分组（src/services/）

| 组 | 文件 | 一行职责 |
|---|---|---|
| LLM 接线 | `llm/llmClient.ts`（经服务调模型网关，业务唯一入口）、`llm/types.ts`（转出网关类型）；实现在 `packages/core/src/gateway/` | 见上节 |
| Prompt | `prompts/`（3 个文件，一服务一文件） | 见上节 |
| 画布 AI | **整组已删除（2026-08-23）**：`cardExtractService`（提炼落卡）、`canvasExtractService`（回复→节点图）、`canvasRelationService`（跨簇关系）、`canvasPlacementService`（落位）、`canvasDedupService` + `canvasClusterDedupService`（去重）、`islandGroupingService`（分岛）。删除后画布再无任何 AI 链路，画布线本身也已于 2026-08-30 整体退役 |
| 画布落库（**残余，画布线 2026-08-30 退役**） | `canvasService.ts`（barrel，再导出 `canvas/*`：只剩 `types` / `cardDocs`，另有内部 `dbUtil`；组件库、区域、卡内媒体等实现均已删除）——`canvas_cards` 在 `read_excerpts` 删除后已无生产读写方；`projectService.ts`（项目 CRUD + `ensureBookProject` / `promoteTopicToProject`）仍在用。详见 [canvas.md](canvas.md) 的退役记录 |
| 生成文章 | **已删除（2026-08-23）**：`articleDraftService.ts`（取材 + 写作执行器 `executeWriteArticle`）、`canvas/articles.ts`、`canvas/articleEvents.ts` 与 agent 的 `write_article` 工具整条链路随老画布退役 |
| 检索 | `semanticSearchService.ts`（query→向量→top-k，BEV-41；BEV-328 精排插入：单书 top30 经精排返回 topk、跨书每本 8 候选合并 ≤50 经精排返回；重排后命中接 rerankScore）、`rerankService.ts`（BEV-328：bge-reranker-v2-m3 精排服务、弱命中双条件判定 T_high=0.25/T_low=0.15、query 语言检测）、`clusterEmbeddingService.ts`（簇向量懒回填） |
| 导入流水线 | `indexingService.ts`（编排）、`sentenceExtractor.ts`、`chunkingService.ts`、`embeddingService.ts`、`bookAnalysisService.ts`、`deepParse/chapterExtractor.ts` |
| 转写 | `transcriptionService.ts`（编排）、`transcriptIndexService.ts`（并入 RAG）、`transcriptReadService.ts`（读侧分块）；`transcriptExtractService.ts`（提炼上画布）**已随老画布删除** |
| 内容获取 | `bookService.ts`、`parsers/`、`fileService.ts`、`zhihuFetch.ts`、`podcast/`、`contentRawService.ts`、`articleImageService.ts`（正文外链图片本地化，下载走 Rust） |
| 对外接入 | `mcpBridgeService.ts`（MCP 工具在 app 侧的执行端，语义层在 `@reading/core/tools`）、`search/`（`searchBooks` / `coverageBooks` / `resultRef`，agent 退役时抢救出来的检索取数口）、`chatImportService.ts`（导入编排，MCP `manage_topics(move)` 的底层）、`extensionImportService.ts`（浏览器扩展导入） |
| 翻译/定位 | `translationService.ts`（翻译 + Key 兼容封装，**仍存活**）、`citationLocator.ts`（引用→句级 CFI，BEV-155；逐字校验门 BEV-304：验真 + 信任分档） |
| 工具 | `httpClient.ts`、`aiHttp.ts`（网关 fetchWithRetry 的界面薄封装，BEV-298）、`apiKeyStore.ts`（Key 统一存取，BEV-298）、`jsonParse.ts`（LLM JSON 容错）、`env.ts`（isTauri：是否在桌面壳里）、`readingStatsService.ts`、`lightweightAiService.ts` |

## MCP 对外工具（工具面 V3，共 6 件）

**按 app 的 tab 切，不按数据表切**：一件工具吃掉一条完整工作流，多档/多动作靠必传的 `action` 区分
（工具面 V3 起读工具也一样）。信息速递原先单独一件 `write_feed_digest`，V3 并进 `edit_page` 的
`create`（`kind=速递`），这一档和读工具同路：app 开着转发、没开在无头侧直写 `digests/`。V3 批 4（2026-10-17）
再把 `get_relation_map` 并进 `browse_topics` 的 `map`，七件收成六件。

**写作规范在 skill 里，不在工具说明里**：速递写作规范（`daily-briefing`）与交互模块写作规范（`interactive-modules`）
做成 skill（真源在 `packages/agent/.pi/skills/`，app 内置助手直接读），打插件时和 `plugin/` 里的远程连接器清单一起组装；`edit_page` 的说明只在新建速递 / 新建模块那两处各点一次名。
写入检查（`digestRules.checkDigest`、`moduleCheck`）照旧在 core 里拦，没装 skill 的客户端靠退回的提示改。
新写 / 单改的 React 模块还会过一遍样式自查（`packages/core/src/tools/moduleStyle.ts`：色板类名、写死色值、`dark:`、`space-x/y`、规范外字重字号），只在回执 warnings 里逐类提醒、不拒写，和「没用 EditableText」的提醒并列各一条。

| 工具 | 读/写 | 一句话定位 |
|---|---|---|
| `check_feeds` | 只读 | 订阅里的**内容**，两动作：`list`（什么都不传 = 未看更新概况 + 拉取失败的源；传 `category`/`feed`/`period`/`query`/`status` = 条目清单，`period` 只按拉到本机的时间 `fetched_at` 算，支持 `YYYY-MM-DD HH:mm..YYYY-MM-DD HH:mm`）/ `read`（传 `item` 读一篇；传 `digest`（日期或 `latest`）读一份速递：正文、是否被用户改过、素材时间范围、上一份的总结与各节首句、往期清单） |
| `manage_feeds` | **写** | 订阅的**源**，五动作：`list`（内置目录与已关注合成一张表）/ `follow`（可带 `category`，多个订阅地址列候选）/ `unfollow`（目录源直接删；用户自己导入的源第一次只回 `needs_confirm`，带 `confirm: true` 再调才删）/ `update`（暂停恢复、频率、显示名、放进分类，分类的新建 / 改名 / 删除）/ `mark`（按条目 / 源 / 分类标已看或删除，可叠 `period`） |
| `browse_topics` | 只读 | 主题这一侧的唯一读入口，`action` 四选一：`list`（`kind` 与 `topic` 至少一个：`kind=主题` 列主题可传 `status` 筛，只传 `topic` 看一个主题的全貌，`kind=原文 / 总结 / 概念 / 实体 / 摘录` 列清单）、`search` = 关键词搜索、`read` = 读一篇（原文与页面同一入口，`title` 必传；页面带所属主题）、`map` = 以 `title` 那一篇为中心、最多两跳的邻域子图（`center` 老名照收，超过 50 个节点只留连线最多的，边三种：主题收录 / 正文链接 / 摘录挂原文；不再有整库概览）；kind 六个固定值 主题 / 原文 / 总结 / 概念 / 实体 / 摘录；缺必传参数的报错附一条正确调用示例（`args.missingArgError`） |
| `manage_topics` | **写** | 主题这个**容器**，五动作：`create` / `rename`（级联改反链）/ `set_status` / `delete`（删主题时资料退回未归类；`items` 删原文，只认完整标题 / 短 ID / 链接，相近的不删、给候选）/ `move`（**唯一的收录入口**，接手原 `import_article`；`items` 认原文标题，模糊匹配同 `browse_topics read`） |
| `edit_page` | **写** | 页面的正文，三动作：`create` / `edit` / `delete`。`edit` 按参数分四种用法：默认 `old_text`+`new_text` 精确替换、`position:"end"` 页尾追加、`rewrite:true` 整页重写、`module` 改已有模块。参数 `page` 改叫 `title`、模块标题叫 `module_title`、kind 叫「总结 / 概念 / 实体 / 速递」，老名与老动作（`append` / `replace` / `edit_module`）照收、回执里说一句；`set_meta` 下架 |
| `get_app_context` | 只读 | 用户此刻在 app 里看着什么（哪一屏 / 主题 / 原文 / 页面 / 正在看哪天的速递 / 选中文字 / 标签 / 界面语言 / 采集时间），无参；速递日期由 `DigestWorkspace` 经 `publishDigestDate` 发布；类型在 core `tools/appContext.ts`，app 侧由 `appContextService.ts` 从 App / WikiPageShell 发布的导航与标签状态组装，app 没开在无头侧回 `app_running: false`（评测台里恒走这一档） |

**分层**：工具的语义层全在 `packages/core/src/tools/`（一件一文件），**纯函数、取数与写入一律走
`McpToolDeps` 注入**，两个宿主共用同一份实现。app 侧 `mcpBridgeService.ts` 只做三件事：生产 app
链路的依赖、实现写入动作、把结果 invoke 回主进程（`mcp_tool_result`）写回应答；无头侧
`packages/mcp/src/server.ts` 用 `createNodeToolDeps` 直开用户的 SQLite（WAL，与 app 同开也安全）。
两条纪律不变：**取数复用既有链路**（不为 MCP 另写一套查询）、**出参是给 Claude 看的纯数据**
（字段名语义化、正文截断、条数有上限，不返回 app 内部对象）。

**分发规则**（`server.ts` 的 `execute`）：

- **读两件与 `get_app_context` 先探 app**（`isAppRunning`）：开着就整件转发过去——那侧的依赖带着「让调度器拉一遍」
  「现抓全文」「读 wiki 页面」这些 app 独有的能力，答案更全；没开才在本进程里直读 SQLite。
  本地这一档是**降级路径，不是错误**，工具自己在返回里注明降了什么。
- **`browse_topics map` 不降级**：页面之间的关系存在 wiki 文件里，无头侧根本读不到，半张图比没有
  更误导，本地档直接回 `RELATION_MAP_APP_REQUIRED` 那句话让用户开 app。
- **写三件只在 app**：`manage_feeds` / `manage_topics` / `edit_page` 一律经 `appBridge` 转发
  （端口 17872–17876 + `X-Import-Token`，同浏览器插件）。app 没开时的话术点明「读的两件照常可用」。
  等待窗口 `manage_topics` 320 秒（它接了导入，要抓取解析转写），其余 130 秒。

**主题的真源是 wiki 主题文件**（`questions/` 下的 question 页），归属 = 页头 `book_ids`（单一归属：
一份资料只属于一个主题，正文 `[[book:…]]` 只是引用、不算归属；总结 / 概念 / 实体同理只看页头 `topic`（2026-10-17 需求四前是 `relations.parent`），
见 `data-model.md`「单一归属」）。`topics` 表 + `books.topic_id` 只是主题书架
合并前的旧分组：写入时按**名字**对齐顺手同步一份，读的时候一律不看表——只有 app 没开的降级路径才
拿它兜底列主题，并在 `data_note` 里说清「可能与 app 里的主题不一致」。

**MCP 写入口的归属口径**（2026-10-16，同 `data-model.md`「概念 / 实体归到主题下」）：主题总结、概念页、实体页都只属于
一个主题，和原文之间只有正文引用。`edit_page create` 建这三类都必须给恰好一个 `topic`；概念 / 实体的 `books` 可选，
经桥传 `bookIds` 由 `createKnowledgePage` 写成正文开头的书引用行，不进页头。`set_meta` 已下架（工具面 V3 批 4）：
换主题走 `manage_topics move`，页面之间的关系写正文 `[[链接]]`；app 侧 `writeWikiMeta` 已删。`manage_topics move` 按标题在总结 / 概念 / 实体里找，只改页头 `topic`，三类都不能挪到未归类；挪原文只带走总结页与摘录，概念 / 实体不跟着书走。
读侧：桥的 `listWikiPages` 给概念 / 实体交 `topicNames`（`pageTopicRels`，按页头 topic）与 `bookIds`（正文引用到的书，
`referencedBookIds`），core 里「属于哪个主题」一律看 `topicNames`（`pickNamed.ownedByTopic`），`browse_topics` 主题详情的
「以主题为中心」层列这个主题的主题总结 + 概念 + 实体，「以原文为中心」层下的概念 / 实体只是引用了这份原文。

**`edit_page` 的校验全在 core**（纯函数、可单测），拒绝就不落盘：正文里不许有 `---` 页头块、
`[[链接]]` 必须指向存在的页（悬空给候选）、行尾块 id 一个都不能少、精确替换必须唯一命中、标题全库
唯一、建已有的页拒绝；能建三种（总结 / 概念 / 实体），外加速递，**摘录只读**（阅读器生成、带块
id 与位置角标），**主题文件没有正文**。页头不让模型手写 YAML，一律结构化传参后由
`serializeWikiMeta` 序列化。app 侧只负责落盘（复用既有建页与写盘链路，`attribution` 参数让 MCP
写入跳过 `markUserEdit`）。内容总结已退役（见 data-model「内容总结迁成总结」），工具面 V3 批 3b 起 core 也不再建
`sources/` 页：老调法 `kind="总结页"` + `book` 落成一篇总结（主题取该原文所在主题、标题默认原文标题），
总结与原文的关系靠正文开头的 `[[book:<id>]]` 链接（`books` 里没链到的自动补一行，口径同 app 迁移）；
app 的 `listWikiPages` 不再交出 `sources/` 下的页。

**撞写防护**：页面落盘后除了刷单页索引，还调 `wikiStore.noteExternalWrite(rel)` 做进程内广播；
正开着这一页的编辑器（`useWikiDocument`）没有未保存改动就自动重载磁盘版本，脏了就挂提示条并暂停
自动保存，由用户选「载入磁盘版本」还是「保留我的改动」。

**工具清单的唯一来源是 `packages/core/src/tools/defs.ts`**：name / description / inputSchema 三样写在
同一处（description 就是发给模型的提示词）。`.mcpb` 薄桥（`mcpb-bridge/`）是独立打包的纯 JS 包、
只做转发，它那份 `tool-defs.generated.js` 由 `pnpm gen:mcp-defs` 从 defs.ts 派生，
`tests/mcpToolDefs.test.ts` 钉死两边一致。用户侧安装说明见 `docs/mcp桥安装指南.md`。
Claude 的主接入路径已改为云端中转（远程连接器 `mcp.readingwiki.com`，app 侧 `relay_client.rs`），
`.mcpb` 薄桥是过渡路径，见 `mcp-relay.md`。

**工具说明中英两版**：defs.ts 里 `TOOLS`（中文，原样保留、评测结论继续有效）与 `TOOLS_EN`（英文）
同样六件、同名、同 inputSchema，只差 description 文字（与 annotations.title）；`toolDefs(lang)` 按语言取一版。**改说明必须
两版同步改**，`tests/mcpToolDefs.test.ts` 守结构一致（去掉 description 后深度相等、英文说明除白名单
里的中文数据值外不夹中文）。主题状态、kind 取值、「未归类」「未分类」「主题介绍」这类中文数据值在英文版里
原样出现并配英文解释，提醒 Claude 照原值传。宿主在 Claude 列工具时按 app 界面语言选版本：无头侧
`listTools`（packages/mcp）每次现读 settings 的 `ui_language`；`.mcpb` 薄桥先带 token 调
`GET /mcp/lang`（`mcp_endpoint::handle_lang`，回 `ui_language: "zh" | "en"`），问不到（app 没开 /
旧版 app）按中文，薄桥自己的报错用最近一次问到的语言。说明只在列工具时取，切语言后要开新对话才换。

**已下架的工具**（代码留着，不删）：`browse_library` 由 `browse_topics` 取代；`import_article` 整件
退役，导入链路由 `manage_topics(move)` 在 core 里接手；`search_library` / `read_source_context`
建在索引产物上，RAG 写侧已断，等 RAG 恢复后加回 `defs.ts` 与两侧分发各一行即可重新上架。
更早的历史：`read_excerpts`（2026-09-02 删）与往画布写内容的三件（2026-08-23 删）随画布线退役。

### 工具评测台（`pnpm eval`）

用开源 agent 内核 Pi（`@earendil-works/pi-agent-core` + `pi-ai`）代替 Claude 调同一套分发
（`packages/mcp/src/dispatch.ts`），批量跑用户写的评测题、落 trace、出报告：代码在
`packages/mcp/src/eval/`，题目在 `evals/cases/*.json`（格式见同目录 README），产物在 `evals/runs/`（不入库）。
`pnpm eval run` 跑批（默认 DeepSeek flash，**写工具默认拦截**，`--real-write` 才真写），`pnpm eval serve`
起本地网页看 trace。方案与 trace / 题目格式见 `docs/需求-工具评测台-技术方案-20261015.md`。

### 助手配置目录（`packages/agent/.pi/`）

app 内置助手（`packages/agent`，基于 Pi coding agent）的文字类配置按 Pi 的命名放在这里，代码只管读：

- `SYSTEM.md` / `SYSTEM.en.md`：系统提示词开头段（中 / 英）；日期、时区、界面语言那一行由 `prompt.ts` 在代码里拼上。
- `settings.json`：Pi 原生设置键（自动整理 `compaction`、重试 `retry`）；按模型算的 `modelOverrides` 由 `agent.ts` 合并进去。
- `skills/<名字>/SKILL.md`：助手与插件共用的 skill。**新增 skill 就是在这里加一个文件夹**；`pnpm plugin:pack`
  从这里取 skill，和 `plugin/` 的清单、`.mcp.json` 一起在 `dist/reading-plugin/` 组装后压 zip；评测台的 skill 模拟也读这里。

读取在 `packages/agent/src/config.ts`；打包后的 app 把整个目录拷成 `resources/pi-config`，主进程用 `WENJI_PI_DIR` 告诉助手子进程。
代码类（工具、守门扩展）在 `src/tools/`、`src/extensions/`。

不用 Pi 的原生发现（不把 agentDir 指到 `.pi`）：一是原生发现还会读 wiki 根目录的 `.pi/skills`，用户 wiki 里的东西会混进来；
二是 Pi 会往 agentDir 写（migrations、bin）。所以 agentDir 仍是 app 数据目录下的 `agent/pi`，`.pi` 的内容由我们读出来，
经 `DefaultResourceLoader`（`noSkills` + `additionalSkillPaths`、`systemPrompt` 字符串）与 `SettingsManager.inMemory` 喂给 Pi。

## 约束

- ASR 句子边界绝不能改动（`boundariesPreserved()` 校验）。
- `sentenceExtractor` 必须主线程（依赖 epubjs Section DOM），但不依赖 rendition、不打扰阅读。
- 凡桌面壳才有的能力（fs/Keychain/主进程 HTTP）必须 `isTauri()` 分支（名字是历史沿用，判的是 Electron 桥 `window.wenji`）。
- **新增 AI 调用一律走模型网关（界面经 `llm/llmClient`），prompt 一律放 `prompts/`；禁止再在业务服务里硬编码 endpoint / 模型名 / 手拼请求体。**
