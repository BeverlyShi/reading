# AI 链路：模型网关、对外工具、内置助手与规则

> 最后核实：2026-12-07（架构方案 v2 收尾 C2 重写，对齐 main 8739503）。数据与命令的形状见 [backend-api.md](backend-api.md)，
> 服务里怎么执行见 [knowledge-service.md](knowledge-service.md)，云端中转见 [mcp-relay.md](mcp-relay.md)。
> 旧版里的 `src/services/` 分组表（检索、导入流水线、画布 AI、联网检索服务等）对应的文件大多已删或搬进 core，
> 要查历史用 `git log -p -- docs/architecture/services-ai.md`。

## 1. 服务商与 Key

| 服务商 | 用途 | 钥匙串条目 | 走哪 |
|---|---|---|---|
| DeepSeek | 翻译、主题归类、转写清洗、切块上下文标注；内置助手对话；联网搜索 / 读网页 / 识字 | `deepseek` | 模型网关（§2）；搜索 / 读网页 / 识字是 `core/deepseek`，地址取网关的 `DEEPSEEK_TOOLS_BASE_URL` |
| SiliconFlow | 向量化 BAAI/bge-m3（1024 维）与精排，检索时给查询算向量 | `siliconflow-proxy` | 不走网关（接口形态不同），取数在服务的检索链（`core/retrieval/`、`core/node/retrievalPorts.ts`）；界面只存 Key（`src/services/siliconflowKey.ts`） |
| Dashscope（阿里百炼） | 音视频转写 + 说话人分离 | `dashscope` | 服务里的转写（`core/service/node/transcribe/`，见 knowledge-service.md 第 10 节） |

- **Key 只在钥匙串**：界面经 `src/services/apiKeyStore.ts` 只写不读；主进程读钥匙串后交给服务（父进程消息 `{ type: 'keys' }`，
  起服务时、设置里改 Key 后各交一次），服务进程不碰钥匙串。早年 settings 里的明文行只读兜底，经 `settings.legacy*` 迁走。
  界面要知道「有没有 Key」问 `models.hasKey`。Node 侧命令行、评测先读环境变量（`DEEPSEEK_API_KEY` 等）再读钥匙串（`readProviderKey`）。
- 容错：无 Key 静默跳过（`NoApiKeyError`，调用方各自兜底）；向量化失败退回全文检索；模型调用失败重试后明确报错。

## 2. 模型网关（`packages/core/src/gateway/`，任务 11 / 11b）

三套接入（界面 `llmClient`、`core/deepseek`、助手的 pi-ai）合成一个与进程无关的网关，**跑在知识库服务里**：

```
界面业务（翻译 / 归类 / 转写清洗 / 上下文标注）
  → src/services/llm/llmClient.ts：getApi().call('models.complete' | 'models.stream')（流式按片推，可取消）
  ⇢ 服务 core/service/models.ts（createModelService）
  → gateway.ts   createGateway().chatComplete / chatStream（DSML 兜底、工具调用拼装、用量计量）
  → models.ts    TASK_MODELS（任务 → 服务商 + 模型）· AGENT_MODELS（助手下拉）· EVAL_MODELS（评测台 --model）
  → providers/   登记表（地址、钥匙串条目、环境变量、历史 settings 键）+ 对话适配器（只有 deepseek；anthropic 只登记给评测台，经 Pi 发请求）
  → http.ts      fetchWithRetry（429 / 5xx / 网络错指数退避 + 超时）· readSseStream（空闲超时）
  → usage.ts     用量：按天、任务、模型累加进库（架构 v2 B6，重启不清零），models.usage 读；每次调用另记一笔进诊断日志（不记正文）

内置助手（packages/agent，独立 utilityProcess，origin = agent）
  → 开会话时 models.agentModel 取各下拉模型的服务商、Pi 模型 id 与 Key（只给 agent）；每轮用量 models.recordUsage 报回
  → 对话的 HTTP（流式、思考、图片、工具调用）仍由 Pi 的 ModelRuntime 发，网关只定「哪家、哪个模型、哪把 Key」
```

- **换服务商 / 换模型只改网关**：`providers/` 加适配器登记一行，`models.ts` 改映射。Node 侧用 `@reading/core/gateway/node` 的 `createNodeGateway()`。
- 没有服务进程时（测试、浏览器预览），界面 `getApi()` 在进程内跑同一份 `createModelService`。
- **AbortSignal**：外部 abort 抛 `AbortError` 且不重试，内部超时抛「超时」（默认重试，`retryOnTimeout: false` 可关），`isAbortError(e)` 区分；
  流式正文期靠 `readSseStream` 的 `reader.cancel()` 掐断。
- DeepSeek 适配器的坑：thinking 开启时不传 temperature；thinking 模式下工具回路要原样回传 `reasoning_content`（否则 400）；对话恒传 `thinking:false`。
- `TASK_MODELS` 里还留着老 agent 时代的档位（chat / research / researcher / evidenceSufficiencyJudge / answerComposer / summary / evalJudge / agentResearch），
  现在没有调用方，清理是顺手活。

**Prompt**：界面业务的提示词集中在 `src/services/prompts/`（`category.ts` / `transcript.ts` / `translation.ts`，一服务一文件，只放字符串与 `buildXxx()`）。
**新增 AI 调用一律走网关（界面经 `llmClient`），提示词放 `prompts/`，不在业务里硬编码地址、模型名、请求体。**

## 3. 检索与建索引

- **读侧在服务**：`search.library`、`chunks.*`（任务 15）用 `core/retrieval/` 的召回链（向量 + 全文检索 RRF 融合 + 精排 + 邻段补全）直接在服务的库上跑，
  无头 MCP 用同一份（`core/node/searchBooks.ts`）。
- **写侧（切块、向量化、上下文标注、书籍分析）当前没有触发方**：界面那套流水线（`indexingService` 等）的触发点 2026-11-09 起就断了，
  架构 v2 任务 B3 确认后把界面代码删掉（找回：`git show cb63824:src/services/<文件>`），core 的写入函数保留。
  后果：新导入的书没有段落块与向量，`browse_topics` / 检索把它们当「索引构建中」排除在语义检索外（`core/tools/indexState.ts`）。
  恢复时应在服务里做成后台任务（`jobs.run('indexing', …)`，契约的 job kind 已有 `indexing`），不要再从界面触发。详见 [bookshelf-import.md](bookshelf-import.md)。

## 4. 对外工具（MCP / 云端中转）

**唯一来源 `packages/core/src/tools/defs.ts`**：name / description / inputSchema 写在一处（description 就是给模型的提示词）。
`TOOLS`（中文）与 `TOOLS_EN`（英文）同名同 schema，只差说明文字，按 app 界面语言选版本（`toolDefs(lang)`）；**改说明两版同步改**，
`tests/mcpToolDefs.test.ts` 守结构一致。`.mcpb` 薄桥那份 `tool-defs.generated.js` 由 `pnpm gen:mcp-defs` 派生。

对外 8 件（`MCP_TOOLS` 由 `TOOLS` 派生）：

| 工具 | 读/写 | 定位 |
|---|---|---|
| `check_feeds` | 读 | 订阅里的内容：未看概况、条目清单、读一篇或一份速递 |
| `manage_feeds` | 写 | 订阅源：列目录、关注、取消、更新（含分类）、标已看 / 删除 |
| `browse_topics` | 读 | 主题这一侧唯一的读入口：`list` / `search` / `read` / `map`；kind 取 主题 / 资料 / 页面 / 摘录（2026-12-03 起没有概念 / 实体页） |
| `manage_topics` | 写 | 主题容器：建、改名、改状态、删，`move` 是唯一的收录入口 |
| `manage_files` | 写 | 主题里的文件与文件夹：从外部导入资料、建文件夹、挪动、改名、删除、放置 / 删除替身（不改正文） |
| `edit_page` | 写 | 页面正文：`create` / `edit` / `delete`（含速递、交互模块）；校验全在 core，拒绝就不落盘 |
| `transcribe_media` | 写 | 给音视频转出带时间点与说话人的文字稿（用户自付费，调用前先报时长与费用） |
| `get_app_context` | 读 | 用户此刻在 app 里看着什么（屏、主题、页面、速递日期、选中文字、界面语言） |

- **执行在知识库服务里**（架构 v2 B5）：`core/tools/run.ts` 的 `runMcpTool` 分发，服务端接线 `core/service/node/toolHandlers.ts`
  （`SERVICE_TOOLS = MCP_TOOLS`），界面才做得了的几步经反向调用 `ui.*` 问界面。主进程 `packages/desktop/src/toolDispatch.ts`
  （`dispatchTool`）把本地 MCP、中转来的调用转进服务，`tools/list` 主进程直接按语言给。
- **调用权限**：外部客户端（mcp / relay）只能经 `tools.*` 写，裸命令没有（契约 §7）。
- **无头侧**（`packages/mcp/`，app 没开时）：`dispatch.ts` 先探 app，开着就整件转发；没开时读工具在本进程直开库降级（`dataAccess.ts`，
  `openAppDb({ migrate: false })`，拿数据目录锁，不跑迁移、库版本落后只回提示），`LOCAL_MCP_TOOLS` 之外与写工具要求开 app。
  `browse_topics map` 不降级。
- **写作规范在 skill 与规则真源里**（§6），工具说明只点名；写入检查（`digestRules.checkDigest`、`moduleCheck`、`moduleStyle`）照旧在 core 拦。
- 下架的老工具（`browse_library`、`import_article`、`search_library`、`read_source_context`）不在 defs 里。

## 5. 内置助手（`packages/agent`）

- **进程**：主进程 `packages/desktop/src/agentHost.ts` 用 utilityProcess 起助手（打包产物 `dist/agent-host.mjs`），给它一个服务端口（origin = agent，
  服务重启后再给）；界面经 `src/services/agentService.ts` 发 `agent_*` 命令、收 `agent-event`，面板见 [state-navigation.md](state-navigation.md) §7。
- **工具**（`src/agent.ts` 注册）：Pi 的 read / write / edit / bash（工作目录 = wiki 根），加 `fsTools`、`topicNote`、`bookTextRead`、`fetch_url`、
  `web_search`（DeepSeek 搜索接口）、`ask_user` / `submit_result`、`tool_search`（应用工具延迟加载），以及应用域工具（`AGENT_TOOLS`：
  check_feeds、manage_feeds、transcribe_media、import_file、check_maps）。外部那套 browse_topics / manage_topics / manage_files / edit_page 助手不用。
- **写入经服务**（W1）：`src/tools/wikiWriter.ts` 把 write / edit 落到服务的 `pages.write`（带读到的指纹、原子写、撞写回 `conflict`），
  会话记「读过的版本」，整页覆盖已有页必须先 read。页面、主题介绍、速递、组件页、CLAUDE.md 走服务，其余文件照旧直写。没有服务时直写。
- **bash 之后对账**（W2）：`src/tools/bashReconcile.ts` 在 bash 前后列目录，变了就调 `files.reconcile`（认挪动、改反链等一个事务），摘要回给模型。
- **每轮检查点与撤销**（W3）：每轮开始 / 结束调 `checkpoints.begin / end`，服务（`core/service/node/checkpoints.ts`）记这一轮 AI 的写入，
  `checkpoints.undo` 撤回（可再撤）。有轮开着时监听到的无主改动算 AI，否则算用户。git 忽略的原文快照撤不回。
- **配置目录 `packages/agent/.pi/`**：`SYSTEM.md` / `SYSTEM.en.md`（系统提示词，`{{wiki-rules}}` 占位由 `src/prompt.ts` 换成规则真源）、
  `settings.json`（Pi 原生设置：自动整理、重试）、`skills/<名字>/SKILL.md`（daily-briefing、interactive-modules、learning-plan、unit-assessment，
  助手与插件共用）。读取在 `src/config.ts`；打包后拷成 `resources/pi-config`，主进程用 `WENJI_PI_DIR` 告诉助手。不用 Pi 的原生发现
  （会读 wiki 根的 `.pi/skills`、还会往 agentDir 写）。wiki 根 `CLAUDE.md` 读整个用户区（`core/wiki/claudeMd.ts` 的 `claudeMdForAgent`）。
- **上下文**：系统提示词开会话时拼一次（SYSTEM.md + 规则全文 + 应用清单 + 执行命令节 + 日期；Pi 再接 CLAUDE.md 用户区与技能清单）。
  每轮发问前由扩展附不显示的记录：`extensions/userContext.ts` 的位置行（经 `ui.appContext` 取现场：屏、主题、页面、资料及其摘录页、
  别的开着的标签、订阅文章、速递、选中文字）、`extensions/dateRollover.ts` 的跨天日期。界面「撤销这一轮」后经 `agent_note` 记一条
  `wenji_note`（哪些文件回退了），不触发回答。发给模型前 `extensions/contextTrim.ts` 给历史瘦身（只改这次请求的副本）：最近 2 轮原样，
  更早的长位置行缩到开头、超过 4000 字的工具结果只留开头 1200 字并说明原长。历史超过 10 万 token 由 Pi 自动压缩，留最近约 2 万。
- AI 改 `type: source` 的原文快照会被服务拒绝（R2）。

## 6. 规则单一真源（R1 / R2）

- 真源 `packages/core/src/rules/wiki-rules.zh.md`（为准）与 `wiki-rules.en.md`，每条编号 + 级别。`core/rules/index.ts` 解析并给出
  `wikiRules(lang)`、`readingWikiSkill`、`mcpInstructions` 与 `edit_page` 硬规则摘要。
- 生成：`pnpm gen:wiki-rules`（`scripts/gen-wiki-rules.mjs`，顺带跑 `gen:mcp-defs`），产出 `wiki-rules.generated.ts`、
  `plugin/skills/reading-wiki/SKILL.md`、`relay/src/instructions.generated.ts`；清单在 `core/rules/outputs.ts`，`tests/wikiRules.test.ts` 守生成物不过期。
  **改规则 = 改真源 md → 跑生成 → 提交生成物**。
- wiki 根 `CLAUDE.md` 分维护区（规范全文，带指纹，app 写）与用户区（「## 记住的事」等，用户写）：`core/wiki/claudeMd.ts`；
  老文件由内容迁移器（版本 5 `claude-md-sections`，服务每次起来重跑）升级，规范更新只换维护区。

## 7. 评测台（`pnpm eval`）

入口 `packages/mcp/bin/reading-eval.js`，代码 `packages/mcp/src/eval/`，题目 `evals/cases/*.json`（格式见同目录 README），产物 `evals/runs/`（不入库）。
用 Pi 代替 Claude 调同一套分发，`--kernel full` 跑内置助手本体；写工具默认拦截，`--real-write` 才真写；`pnpm eval serve` 看 trace。
**必须给 `READING_DATA_DIR`**，默认拒绝真实数据目录（真要用加 `READING_EVAL_REAL_DATA=1`），也不跑 schema 迁移。CI 不跑评测。

## 8. 约束

- 新增 AI 调用走网关；提示词放 `src/services/prompts/`（界面业务）或 `.pi/`、规则真源（助手）。
- 给模型看的规则只改真源，不在工具说明、SYSTEM.md、skill 里各写一份。
- 桌面壳才有的能力（文件、钥匙串、主进程 HTTP）用 `src/services/env.ts` 的 `isDesktop()` 分支（判的是 `window.wenji` 在不在）。
- ASR 句子边界不能改动（`boundariesPreserved()` 校验）。
