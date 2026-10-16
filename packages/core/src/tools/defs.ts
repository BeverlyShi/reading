/**
 * tools/defs.ts — 工具清单的唯一来源（name / summary / rules / inputSchema）。
 *
 * 这份定义**框架无关**：MCP server（packages/mcp）、.mcpb 薄桥、将来的 DSH 插件各自用几行
 * 胶水把它导出成自家的工具清单，谁都不该另写一份。
 *
 * **一件工具的东西都在这里**：name / summary / rules / inputSchema 写在同一处，不再从别处
 * 取字符串拼装。说明分两层（工具面 V3）：summary 是参数层（这件工具是什么、每个 action 怎么调、
 * 返回长什么样），rules 是规则层（什么时候停下问用户、先读后改、不做什么、和别的工具怎么衔接）。
 * 发给宿主时由 `toolDefs(lang, { layout })` 拼成 description：默认 'mcp' 拼法 = summary + 空行 + rules；
 * 'split' 拼法只发 summary，rules 由 `toolRulesPrompt(lang)` 汇总进系统提示词（评测台用）。
 *
 * 原址是 mcpb-bridge/bridge.js 的 TOOLS；薄桥是独立打包的纯 JS 包（批 6 随 .mcpb 改造一并
 * 删除），它的副本由 `pnpm gen:mcp-defs` 从本文件派生，由 tests/mcpToolDefs.test.ts 钉死两边一致。
 *
 * 工具说明有中英两版（TOOLS / TOOLS_EN），宿主列工具时按界面语言用 `toolDefs(lang)` 取一版；
 * 两版只差 summary / rules 文字（与 annotations.title），改说明必须两版同步改，切分也要对称。
 */

import type { McpUiLanguage } from './types.js';

/** MCP 工具会暴露完整的嵌套对象、联合类型和约束，因此 Schema 必须递归表达。 */
export interface McpJsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, McpJsonSchema>;
  items?: McpJsonSchema;
  required?: string[];
  oneOf?: McpJsonSchema[];
  anyOf?: McpJsonSchema[];
  allOf?: McpJsonSchema[];
  enum?: unknown[];
  const?: unknown;
  [key: string]: unknown;
}

export interface McpToolSchema extends McpJsonSchema {
  type: 'object';
  properties: Record<string, McpJsonSchema>;
}

/**
 * MCP 工具注解（协议的 ToolAnnotations）：给宿主看的提示，一件工具一组、不能按 action 分。
 * 不填时协议默认把工具当成会改数据、有破坏性的，读工具也一样，所以七件都填上。
 */
export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** 工具的源定义：说明分参数层 summary 与规则层 rules 两段，两段原样拼起来就是 MCP 路线的 description */
export interface McpToolDef {
  name: string;
  /** 参数层：一句话定位 + 每个 action 一行怎么调 + 返回长什么样 */
  summary: string;
  /** 规则层：什么时候停下问用户、先读后改、不做什么、和别的工具怎么衔接 */
  rules: string;
  inputSchema: McpToolSchema;
  annotations?: McpToolAnnotations;
}

/** 发给宿主 / 模型的工具形态（MCP tools/list 的一项） */
export interface McpToolDefOut {
  name: string;
  description: string;
  inputSchema: McpToolSchema;
  annotations?: McpToolAnnotations;
}

/** 说明怎么拼：'mcp' = summary + 空行 + rules（MCP 路线）；'split' = 只发 summary，rules 进系统提示词 */
export type ToolDefLayout = 'mcp' | 'split';

/**
 * 对外六件工具（工具面 V2，2026-09-21 封版六件；2026-10-10 信息速递加过第 7 件 write_feed_digest，
 * 工具面 V3 2026-10-15 并进 edit_page(create, kind=速递)），**按 app 的 tab 切，不按数据表切**：
 *
 * - 订阅 tab：check_feeds 管内容（按分类的更新、读单篇、速递素材），manage_feeds 管源（目录 / 已关注 /
 *   关注 / 取关）
 * - 主题 tab：browse_topics 是唯一读入口（六个 action），manage_topics 管主题这个容器（含唯一的收录入口 move），
 *   edit_page 写页面正文（含当天的信息速递）
 * - 地图：get_relation_map 看关系（只看不改）
 * - 现场：get_app_context 看用户此刻在 app 里看着什么（工具面 V3 批 2c 新加的第七件，无参、只读）
 *
 * 工具面 V3 起六件统一显式选档：`action` 必传、固定列表，读三件也一样；某个 action 用不上的参数传了
 * 就忽略，并在返回里注明。get_app_context 只有一个动作，不带 action、也没有参数。
 *
 * 读三件（check_feeds / browse_topics / get_relation_map）不写数据：前两件在无头侧本地查库，
 * app 关着也能用；get_relation_map 只在 app 侧跑（页面之间的关系存在 wiki 文件里，无头侧读不到）。
 * 写三件（manage_feeds / manage_topics / edit_page）**会真实写入用户的数据**，一律转发给在跑的 app。
 * 例外是 edit_page 的速递 create：只写 wiki 根下不进索引的 digests/，app 开着转发给 app，没开在无头侧
 * 直接写文件（定时任务跑的时候 app 大概率没开），选路见 packages/mcp 的 dispatch。
 *
 * browse_library 与 import_article 已下架：前者由 browse_topics 取代，后者并入 manage_topics(move)；
 * 两份实现仍留在代码里供后面批次复用。search_library / read_source_context 同样只下架不删
 * （RAG 写侧已断，索引产物对新书是空的），等 RAG 恢复后重新上架。
 */
export const TOOLS: McpToolDef[] = [
  {
    name: 'check_feeds',
    summary: `看用户订阅里的**内容**：哪些分类、哪些源有未看，某个分类 / 源 / 某段时间更新了什么，读某一篇的全文，以及写信息速递要用的素材。**\`action\` 必传，四选一**，不靠参数组合隐式判断。

**什么时候用**

1. 用户问「有什么更新」「今天有什么新东西」「某某源最近发了什么」「AI 那个分类有什么」时。
2. 要总结订阅里的文章时——先列清单，再逐条读全文，读完再答，不要凭一行摘要臆测内容。
3. 写当天的信息速递时——先用 \`digest_material\` 拿素材，写好用 \`edit_page\`（\`action=create\`、\`kind=速递\`）写入。
4. 订阅相关的查和读全在这一件里。**资料库里已收录的原文用 browse_topics**；源本身的关注 / 取消关注 / 内置目录用 manage_feeds。

「分类」是用户给订阅源分的组（如「AI科技」「投资」），和研究主题不是一回事；没分组的源算「未分类」。

**四个 action 怎么调**

- **\`overview\`**（不用别的参数）= 更新概览：按分类列源（分类按用户排的顺序，末尾「未分类」），每个源给未看几条、今天新增几条、拉取失败的原因；末尾给源总数、未看总数、数据截至时间。站点、拉取间隔、是否暂停这些管理信息不在这里，去 manage_feeds。
- **\`list\`** · \`category\` / \`feed\` / \`period\` / \`query\` / \`status\` 至少传一个（可叠加）= 条目清单：按发布时间倒序，每条给条目短 ID、标题、来源、分类、发布时间、一行摘要、状态（已收录的带主题名）；详细模式再加原文链接。默认 30 条，超出时尾行会说还有多少条、怎么缩小范围。
- **\`read\`** · 必传 \`item\` = 读这一篇：标题、来源、发布时间、链接、正文。正文优先用库里的全文，没有就让 app 现抓一次；抓不到会给摘要并注明。正文超长按 \`max_chars\` 截断，尾行给下一段 \`offset\`，把它原样填回 \`offset\` 接着读。默认读完标已看；传 \`mark_seen: false\` 只读不改状态。
- **\`digest_material\`**（\`date\` 可选，默认今天）= 信息速递的素材：这次速递覆盖的到达时间窗口、窗口内全部条目按分类分组（每条短 ID、标题、来源、发布时间、≤1500 字摘录）、用户的「主题介绍」全文、上一份速递的今日总结与各节第一句（别连着两天说同一件事）、今天的速递是否已存在 / 是否被用户编辑过、写作规则 \`rules\`。**这一档不改任何条目的状态。** 最多 80 条，超出按到达时间取最新的并注明。

某个 action 用不上的参数传了会被忽略，返回里注明忽略了哪些。`,
    rules: `**默认行为**

- 用户问「有什么更新」默认就是**未看**，不要自作主张加时间窗；用户问「今天」才传 \`period=today\`。
- \`status\` 默认 \`unseen\`；传了 \`period\` 没传 \`status\` 时会自动放宽成 \`all\`——按时间回看本来就该看到已读的。
- **列清单不改状态，读全文才标已看**，与 app 里的未看蓝点是同一个口径。所以别为了「看看有什么」把几十条挨个读一遍。写速递时细看某一篇要传 \`mark_seen: false\`。
- app 在运行时 \`overview\` / \`list\` / \`digest_material\` 会先拉一遍到期的源（限时 10 秒）再返回；app 没开就直接读库，返回里会注明「数据截至上次拉取」。

**报错时怎么办**

- \`category\` / \`feed\` 不命中：返回里列了相近的名字，**照着问用户是哪一个，不要自己挑一个接着做**。
- \`item\` 不存在：条目可能已归档，用 \`status=all\` 重新列一次。
- \`period\` 格式不对：返回里列了接受的写法，照着改。

**接下来**：要把某几条收进主题，记下 \`list\` 给的条目短 ID，交给 \`manage_topics\` 的 \`move\` 动作，不用重新读一遍。`,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['overview', 'list', 'read', 'digest_material'],
          description: '要做哪件事，必传：更新概览 / 条目清单 / 读一篇 / 信息速递的素材',
        },
        category: {
          type: 'string',
          description: 'list：只看这个分类下的源，按分类名模糊匹配；没分组的源传「未分类」。不命中会返回候选',
        },
        feed: {
          type: 'string',
          description: 'list：只看这个来源，按来源名模糊匹配；不命中会返回最接近的候选',
        },
        period: {
          type: 'string',
          description:
            'list：时间窗，按**发布时间**与本机时区的自然日算。'
            + '可传 today / yesterday / week / 7d 这类预设，或 YYYY-MM-DD..YYYY-MM-DD 区间',
        },
        status: {
          type: 'string',
          enum: ['unseen', 'seen', 'saved', 'all'],
          description:
            'list：条目状态筛选，默认 unseen（未看）；all 含已归档。'
            + '传了 period 而没传本参数时自动按 all 处理',
        },
        query: {
          type: 'string',
          description: 'list：关键词，搜标题与摘要；别把几百条拉回来自己筛',
        },
        item: {
          type: 'string',
          description: 'read 用，必传：条目短 ID，原样抄自 list / digest_material 的清单；读这一篇的全文',
        },
        mark_seen: {
          type: 'boolean',
          description: 'read：读完是否标已看，默认 true；写速递时细看某一篇传 false，不替用户改状态',
        },
        offset: {
          type: 'number',
          description: 'read：字符偏移，可选，默认 0；接着读就填上一次返回的 next_offset',
        },
        max_chars: {
          type: 'number',
          description: 'read：单次返回的正文字符数上限，可选',
        },
        date: {
          type: 'string',
          description: 'digest_material：速递日期 YYYY-MM-DD，可选，默认本机今天',
        },
        format: {
          type: 'string',
          enum: ['concise', 'detailed'],
          description: 'list：返回详略，默认 concise；要拿原文链接这类附加字段再传 detailed',
        },
      },
      required: ['action'],
    },
    annotations: {
      title: '看订阅',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: 'manage_feeds',
    summary: `管用户订阅的**源**：看内置精选目录、看已关注的源、关注一个源、取消关注。订阅里有什么更新、某一篇讲了什么去 \`check_feeds\`。

**四个动作**，\`action\` 必传，不靠参数组合隐式判断：

- **\`directory\`** = 看内置精选目录（128 个源）。不传 \`query\` 按分类分组全列，每个源给名字和一句简介，已关注的打标记；传 \`query\` 在目录里筛。用户问「有什么源可以关注」「有没有讲投资的源」走这一档。
- **\`list\`** = 看**已关注**的源：名字、站点、来源类型、拉取间隔、是否暂停、上次拉取时间、失败原因。\`origin\` 可筛 \`builtin\`（来自内置目录）或 \`custom\`（用户自己贴链接加的），不传给全部。用户问「我自己导入的源有哪些」走这里，不要去 \`check_feeds\`。
- **\`follow\`** = 关注一个源，**会真实写入数据**。\`target\` 可以是目录里的源名、站点首页链接、RSS 直链，或 \`rsshub://\` 路由，工具自己分辨。给站点链接时会走发现流程（直链 → 网页里声明的地址 → 常见路径）；**发现多个候选时会把候选列出来，要问用户选哪一个，不要自作主张**。已经关注过的会直接告诉你「已关注，叫 X」，不会重复添加。成功后返回里会说明**首次拉到的历史文章按已看处理、不算更新**——别紧接着说「订阅成功但没有更新」。
- **\`unfollow\`** = 取消关注，\`feed\` 按来源名模糊匹配，**会真实写入数据**。沿用 app 的口径：删源连带删掉它的条目，但**已经收录进主题的资料不动**。**删之前必须先跟用户确认**，得到确认再调；返回里会说删了几条条目、保留了几份已收录的资料。`,
    rules: `**报错时怎么办**

- 链接打得开但找不到订阅地址：说明这个站点没有公开 RSS，可以建议用户试 \`rsshub://\` 路由。
- 源名或目录名不命中：返回里列了相近的名字，照着问用户，不要乱选一个。

**不做**：OPML 批量导入导出、改拉取间隔、暂停某个源——这些低频操作在 app 里点一次就好。`,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['directory', 'list', 'follow', 'unfollow'],
          description: '要做哪件事，必传：看内置目录 / 看已关注 / 关注 / 取消关注',
        },
        query: {
          type: 'string',
          description: 'directory 用：在内置目录里按关键词筛；不传按分类分组全列',
        },
        origin: {
          type: 'string',
          enum: ['builtin', 'custom'],
          description: 'list 用：只看来自内置目录的源，或只看用户自己加的源；不传给全部',
        },
        target: {
          type: 'string',
          description:
            'follow 用，必传：目录里的源名、站点首页链接、RSS 直链或 rsshub:// 路由，工具自己分辨',
        },
        feed: {
          type: 'string',
          description: 'unfollow 用，必传：要取消关注的来源名，模糊匹配；不命中会返回候选',
        },
      },
      required: ['action'],
    },
    annotations: {
      title: '管理订阅源',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: 'browse_topics',
    summary: `看用户的知识库：主题、资料（原文）、页面。主题这一侧的**唯一读入口**。**\`action\` 必传，四选一**：列（\`list\`）、找（\`search\`）、读（\`read\`）、模块规范（\`module_guide\`）。

知识库里只有两种东西：**资料**（原文：网页 / EPUB / PDF / 视频等，一份只属于一个主题）和**页面**（主题 / 总结 / 概念 / 实体 / 摘录）。\`kind\` 的取值就是这六个：主题 / 原文 / 总结 / 概念 / 实体 / 摘录。

**四个 action 怎么调**

- **\`list\`** · \`kind\` 与 \`topic\` **至少传一个** = 按类型列清单。
  - \`list(kind=主题)\`：有哪些主题，按状态分组（研究中 / 待研究 / 阶段完成），每个带状态、简介、资料数、页面数、最近更新；只看某个状态加 \`status\`。
  - \`list(topic=X)\`：**X 主题里有什么**——开头是 X 自己的状态、简介、更新时间，下面按类型分组列出它的资料（每份带挂在它上面的摘录 / 概念 / 实体）和总结（每篇带引用了哪些原文）。\`topic="未归类"\` 列还没归类的资料。
  - \`list(kind=原文)\`：全库资料各在哪个主题；加 \`topic\` 只看一个主题。\`kind=总结 / 概念 / 实体 / 摘录\` 同理。
  - 每行都带 \`kind\`、标题、所在主题、更新时间；原文多带类型与短 ID。
- **\`search\`** · 必传 \`query\` = 关键词找东西，可加 \`topic\` 限主题、\`kind\` 限类型。每个命中带 \`kind\`、标题、**所在主题**、短 ID 或路径、命中次数、最多三段带上下文的片段；原文的片段带字符偏移，接着读时填进 \`offset\` 直接跳到那一段。
- **\`read\`** · 必传 \`title\` = 读一篇的内容，**原文和页面同一个入口**：先在 \`topic\` 范围内（不传就全库）按标题找，原文与各类页面一起找；只命中一个就直接读，返回里 \`kind\` 说明读到的是哪类。原文返回标题、所属主题、格式、总字数、正文片段（超长按 \`max_chars\` 截断，尾行给下一段 \`offset\`）；页面返回页头 + 正文原样，末尾附「谁引用了它」（数量与前几条）。正文里的自定义模块读出来是一行占位 \`[reading-module m1: 标题 (react, code omitted)]\`，再传 \`module: "m1"\` 读这个模块的完整源码与属性。
- **\`module_guide\`**（不用传别的）= 读自定义模块的写作规范，写新模块或改模块前先读它。`,
    rules: `**该用哪个 action**

- 用户点名了主题（「看看 X 主题」「X 是什么状态」）→ \`list(topic=X)\`，**不要 search**：search 不回答状态与归属。
- 问「有哪些主题 / 资料 / 总结」→ \`list(kind=…)\`。
- 知道名字或关键词、不知道它在哪（「这篇在什么主题里」「哪篇讲过 X」）→ \`search\`，命中行里就有所在主题，不用再进主题。
- 要看内容（「那篇讲了什么」）→ \`read\`，知道主题就带上 \`topic\`，一次到位，不用先 list 拿 ID。用户说「原文」就传 \`kind=原文\`。
- 引用关系、「围绕 X 梳理」、谁和谁相连 → \`get_relation_map\`；订阅里的更新 → \`check_feeds\`。
- **改页面之前先 \`read\` 一遍**：\`edit_page\` 的精确替换要拿原文片段。\`format: "detailed"\` 会把每段行尾的块 id \`^xxxx\` 一并返回，写带出处角标的引用段落要用它。
- 写概念页 / 实体页之前先 \`search\` + \`kind=概念\` / \`kind=实体\` 查一次重。
- 主题没有正文：\`read\` 指到主题会被拒绝，改用 \`list(topic=X)\`。状态是「转写中」的资料读不到正文，如实告诉用户稍后再试，不要编内容。

**匹配与重名**（与 get_relation_map、edit_page 同一套规则）：主题名、标题一律模糊匹配；不命中时返回里列出最接近的候选，照着问用户，不要自己挑一个接着做。只命中一个就直接用；同名但类型不同时报错列出「标题（类型）」，把 \`kind\` 传成括号里的类型再调一次；同名且同类型时逐个列出所属与关联（没有关联的列修改时间和正文第一句），每行末尾带一个路径（原文是短 ID）——让用户选，再把路径原样填回 \`title\`，**路径只用于回传，不必念给用户**。某个 action 用不上的参数传了会被忽略，返回里注明忽略了谁。

**\`search\` 的规矩**：字面子串匹配，中英文同一套，**不做语义检索**。空格分隔的多个词要**都**命中，引号括起来按整句匹配。想不到准确的词时换几个同义词多搜几次，比一次搜个大词管用。\`kind=主题\` 搜的是主题名与简介（主题没有正文）；其余搜正文。不传 \`kind\` 就全搜，按类型分组返回。默认 20 个命中，超出时尾行会说怎么缩小范围；零命中时换个说法再搜一次，别直接回「没有」。\`query\` 少于 2 个字符会被拒绝。`,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'search', 'read', 'module_guide'],
          description: '要做哪件事，必传：list 按类型列清单 / search 关键词找 / read 读一篇 / module_guide 读模块写作规范',
        },
        kind: {
          type: 'string',
          enum: ['主题', '原文', '总结', '概念', '实体', '摘录'],
          description:
            'list：列哪一类（与 topic 至少传一个）；search：只在这一类里找，不传全搜；'
            + 'read：同名时限定读哪一类（重名报错里括号中的类型原样填这里）',
        },
        topic: {
          type: 'string',
          description:
            'list：看这个主题里有什么（按主题名模糊匹配，"未归类" = 还没归类的资料），或配合 kind 只列这个主题里的某一类；'
            + 'search / read：把范围限定在这个主题里',
        },
        status: {
          type: 'string',
          enum: ['待研究', '研究中', '阶段完成'],
          description: 'list(kind=主题)：只列这一组状态的主题，可选',
        },
        query: {
          type: 'string',
          description:
            'search 用，必传：关键词，字面子串匹配。空格分隔多词表示都要命中，引号括起按整句匹配；至少 2 个字符',
        },
        title: {
          type: 'string',
          description:
            'read 用，必传：要读的那篇的标题（原文或页面，模糊匹配），也认原文短 ID 和页面路径（重名候选行末给的那个，原样填回）；'
            + '同名不同类型时配合 kind',
        },
        module: {
          type: 'string',
          description:
            'read：可选，填 "m1" 这类占位 id = 读这个模块的完整源码与属性（模块写作规范用 action=module_guide）',
        },
        offset: {
          type: 'number',
          description: 'read：字符偏移，可选，默认 0；接着读就填上一次返回的 next_offset',
        },
        max_chars: {
          type: 'number',
          description: 'read：单次返回的正文字符数上限，可选',
        },
        format: {
          type: 'string',
          enum: ['concise', 'detailed'],
          description:
            '通用：返回详略，默认 concise；detailed 会给每张页面一句摘要，读页面时还会带上段尾的块 id',
        },
      },
      required: ['action'],
    },
    annotations: {
      title: '看主题与页面',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'manage_topics',
    summary: `管**主题**这个容器：新建 / 改名 / 改状态 / 删除 / 把东西收进主题。**会真实写入用户的数据。** 页面正文的写作归 \`edit_page\`，看主题归 \`browse_topics\`。

**五个动作**，\`action\` 必传：

- **\`create\`** = 新建主题。\`name\` 和 \`intro\` 必传，\`intro\` 是一到三句简介（研究什么问题、关注什么、不关注什么），会记进 wiki 根的「主题介绍」文档，用户没说就先问或按对话拟一句给用户确认；\`status\` 可选（默认「待研究」）；可以同时传 \`items\` 一次调用把一批东西收进去，不用建完再挪。
- **\`rename\`** = 改名，传 \`topic\` + \`new_name\`。主题名就是它的身份，改名会级联改掉别的页面里指向它的链接与归属，一次提交；返回里会说改了几处。重名会被拒绝。
- **\`set_status\`** = 改状态，\`status\` 三选一：待研究 / 研究中 / 阶段完成。
- **\`delete\`** = 删主题。**先跟用户确认再调。** 沿用 app 的口径：删掉主题本身和它的主题总结，**里面的原文不删**——全部退回未归类；要把这一点告诉用户，别让他以为资料一起没了。返回里给影响面：删了几篇主题总结、几份原文回了未归类。
- **\`move\`** = 把东西放进某个主题，这是**唯一的收录入口**：订阅条目、网页链接、本机文件、已经在库的原文、主题总结，全都用它，没有别的导入工具。**原文和主题总结都只能属于一个主题**：move 是「挪」，放进新主题会自动从原主题移出；别的主题想用它，在正文里引用即可，引用不算归属。`,
    rules: `**\`move\` 细则**

- \`items\` 是一个数组，可以混着传：订阅条目短 ID（抄自 \`check_feeds\`）、链接、本机文件路径、原文短 ID、主题总结标题，工具按形状分辨。
- \`topic\` 只传**一个**目标主题名（传多个会被拒绝），或字面值「未归类」（把原文挪出主题就传它；主题总结一定属于某个主题，不能挪到未归类，不要了用 \`edit_page\` 的 \`delete\`）。**目标主题不存在时不会自动新建**：返回里会给相近的候选，先问用户；确认要新建再带 \`new_topic: true\` 和 \`intro\`（新主题的简介）重调一次。别为了省一次往返直接建，那会建出一堆近似主题。
- 逐条执行，允许部分失败、不整批回滚。返回每条一行：输入、结果、标题、短 ID、现在在哪个主题。结果有五种：已导入 / 已存在（只改了归属）/ 转写中 / 后台处理中 / 失败（附原因）。末尾给一行「这个主题现在有几份原文」。
- 链接已经导过的不会重复导，会认出旧的那份只改归属并说明。视频、播客返回「转写中」时告诉用户稍后用 \`browse_topics\` 看结果，不要原地等。
- 挪一份原文会自动带走挂在它上面的总结页 / 概念页 / 实体页 / 摘录（那些本来就挂在原文上，不动任何文件），返回里写「连同 N 张原文页面」。挪主题总结只改它的归属（从原主题换到目标主题）。
- 用户说「收进某主题」但没指明哪几篇时，先用 \`check_feeds\` 或 \`browse_topics\` 把候选列出来给用户确认，不要替他挑。
- 某一条输入认不出形状、或本机文件不存在 / 格式不支持时，那一条标失败并说明可以传什么，其余的照常执行。

**不做**：按状态列主题（\`browse_topics\` 的总览已经按状态分组了）、固定 / 取消固定主题。`,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'rename', 'set_status', 'delete', 'move'],
          description: '要做哪件事，必传：新建 / 改名 / 改状态 / 删除 / 把东西收进主题',
        },
        name: {
          type: 'string',
          description: 'create 用，必传：新主题的名字；名字里不能有文件名非法字符',
        },
        intro: {
          type: 'string',
          description:
            'create 必传；move 带 new_topic=true 新建主题时也必传：新主题的一到三句简介'
            + '（研究什么问题、关注什么、不关注什么），记进「主题介绍」文档',
        },
        topic: {
          type: 'string',
          description:
            'rename / set_status / delete / move 用：目标主题名（只给一个），模糊匹配，不命中会返回候选。'
            + 'move 时可传字面值「未归类」把原文挪出主题（主题总结不能挪到未归类）',
        },
        new_name: {
          type: 'string',
          description: 'rename 用，必传：主题的新名字；已有同名主题会被拒绝',
        },
        status: {
          type: 'string',
          enum: ['待研究', '研究中', '阶段完成'],
          description: 'create / set_status 用：主题状态，create 时不传默认「待研究」',
        },
        items: {
          type: 'array',
          items: { type: 'string' },
          description:
            'create / move 用：要收进主题的东西，可混传订阅条目短 ID、链接、本机文件路径、'
            + '原文短 ID、主题总结标题',
        },
        new_topic: {
          type: 'boolean',
          description:
            'move 用：目标主题不存在时是否新建，默认 false。只有在跟用户确认过之后才传 true，同时要传 intro',
        },
      },
      required: ['action'],
    },
    annotations: {
      title: '管理主题',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: 'edit_page',
    summary: `写页面的正文与页头：新建 / 精确替换 / 追加 / 整页重写 / 改页头 / 删除 / 改一个模块。**会真实写入用户的数据**，每次调用都会落盘并提交。主题这个容器归 \`manage_topics\`，读页面归 \`browse_topics\`。

能写五种页面：**主题总结**（挂在某个主题下）、**总结页**（一份原文一张）、**概念页** / **实体页**（挂在一份或多份原文上），以及**速递**（订阅的每日信息速递，只能整篇 \`create\`）。**摘录页只读**——它是阅读器生成的，每段带块 id 和位置角标，改坏了跨页引用就断；用户要改摘录，如实拒绝并解释。**主题文件没有正文**，主题的状态和改名走 \`manage_topics\`。

**七个动作**，\`action\` 必传：

- **\`edit\`** = 精确替换，**默认就用它**：传 \`page\`、\`old_text\`（要被换掉的原文片段，必须在这一页里唯一命中）、\`new_text\`。改一句只花一句的 token，改错也只错一处。
- **\`create\`** = 建页：\`kind\` 选 主题总结 / 总结页 / 概念页 / 实体页 / 速递，\`body\` 是正文。主题总结再传 \`topic\` + \`title\`；总结页传 \`book\`（标题自动用原文的标题）；概念页 / 实体页传 \`title\` + \`books\`（可以挂多份原文）；速递传 \`body\`（不含一级标题与页头）+ 可选 \`date\`（YYYY-MM-DD，默认今天），素材与写作规则从 \`check_feeds(action=digest_material)\` 拿。
- **\`append\`** = 在页尾追加一段 \`body\`。
- **\`replace\`** = 整页重写正文。**只在「这页的内容被新素材整体推翻」时用**；不许拿它顺手重排、重写没有变化的段落，那会在 app 里制造满屏无意义的审查批注。调用之前先告诉用户这会整页覆盖。
- **\`set_meta\`** = 只改页头不碰正文：关系数组、挂哪几份原文（\`books\`）、主题总结归属哪个主题（\`topic\`）。**主题总结只能属于一个主题**：\`topic\` 或 \`relations.parent\` 只给一个主题名，给多个或清空都会被拒绝。
- **\`delete\`** = 删掉这一张页。**先跟用户确认再调。** 只删这一张、不级联，别的页里指向它的链接会变悬空，返回里会列出受影响的页面。
- **\`edit_module\`** = 只改一个自定义模块：传 \`page\`、\`module\`（占位里的 id，如 \`m1\`），以及要改的 \`code\` / \`module_format\` / \`title\` / \`layout\` / \`width\`；页面其余部分不动，用户改过的文字与状态默认保留（\`reset_texts\` / \`reset_state\` 清空）。`,
    rules: `**硬规矩**（违反会被拒绝写盘，返回里说清下一步）

- **改之前先用 \`browse_topics(action="read_page", page=…)\` 读一遍**：\`edit\` 要原文片段，凭印象写 \`old_text\` 必然不命中。未命中或命中多次时返回会给命中次数，读完全文再试。
- **页头不许手写**：\`body\` 里出现 \`---\` 页头直接拒绝。状态、归属、关联资料、关系一律走参数，由本地序列化。
- **段尾的块 id \`^xxxx\` 原样保留**：跨页引用和出处角标全靠它。\`edit\` 只替换文字部分，工具会校验替换前后的块 id 集合，少了就拒绝并指出少了哪一个。
- \`[[标题]]\` 链接必须指向已经存在的页，否则拒绝并给最接近的候选；页面标题全库唯一。
- **模块占位行原样保留**：读出来的 \`[reading-module m1: …]\` 一行代表一个自定义模块，改别的文字时把它原样留着（\`old_text\` / \`new_text\` 里可以带它），模块就一个字节不变；**删掉占位行 = 删掉该模块**，只用 \`edit\` 删。\`replace\` 丢了占位会被拒绝；\`append\` / \`create\` 里不能写占位。
- **写新模块或改模块前先 \`browse_topics(action="module_guide")\` 读规范**；读已有模块的代码用 \`browse_topics(action="read_page", page, module="m1")\`；只改一个模块用 \`edit_module\`。新模块写成完整的 \`reading-module\` 代码块；写入前会自动编译检查，不过会带行列拒绝。
- 总结页 / 概念页已经存在时 \`create\` 会被拒绝：改用 \`edit\` 或 \`append\` 补充；要给这张概念页多挂一份原文用 \`set_meta\`。不做隐式合并。速递同理：用户在 app 里改过那一天的速递，\`create\` 会被拒绝，这时不要再写，如实告诉用户他已经改过了（没改过的同一天再 \`create\` 会整篇覆盖）；速递只能整篇 \`create\`，不能 edit / append / replace / set_meta / delete。

**重名怎么办**（与 browse_topics、get_relation_map 同一套规则）：只命中一个就直接用；同名但类型不同时会报错列出「标题（类型）」，把 \`kind\` 传成括号里的类型再调一次；同名且同类型时会逐个列出所属与关联的页面（没有关联的列修改时间和正文第一句），每行末尾带一个路径（原文是短 ID）——让用户按所属和关联选，再把选中项的路径原样填回，**路径只用于回传，不必念给用户**。\`page\`、\`topic\`、\`relations\` 里的页面名都认页面路径；\`kind\` 在 \`create\` 以外的动作里就是这个类型限定。

**写之前**：写概念页 / 实体页前先用 \`browse_topics(action="search", query, kind=概念/实体)\` 查重。一篇原文只提炼一个核心问题；总结页写一次即定稿；用户撤销过的改写不要原样再写一遍。

**返回**里有页面标题、kind、本地生成的完整页头、是否已提交，以及 \`warnings\`（不阻断）：正文提到了已有的概念页却没加 \`[[ ]]\`、总结页没链到任何概念 / 实体页、新建的概念页有近似标题。照着 \`warnings\` 补一次 \`edit\` 就好。

**页面就是 markdown**：标题、列表、待办、代码块、引用、分割线、表格、图片、公式块（\`$$\`）、页面链接 \`[[标题]]\`、带出处角标的引用段落（\`[[页面#^块id]]\`）直接写 markdown 语法即可，不用找专门的动作。**标题由页面名决定**：正文不要写一级标题 \`# \`，从二级标题 \`##\` 开始；开头写了会被自动去掉（与页面名相同时）或降成二级标题，返回的 note 里会说明。`,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'edit', 'append', 'replace', 'set_meta', 'delete', 'edit_module'],
          description:
            '要做哪件事，必传：建页 / 精确替换（默认选择）/ 追加 / 整页重写 / 改页头 / 删页 / 改一个模块',
        },
        page: {
          type: 'string',
          description:
            'edit / append / replace / set_meta / delete / edit_module 用，必传：页面标题，模糊匹配，不命中会返回候选；'
            + '也认页面路径（重名候选行末给的那个，原样填回）',
        },
        kind: {
          type: 'string',
          enum: ['主题总结', '总结页', '概念页', '实体页', '速递'],
          description:
            'create 用，必传：要建哪一种页；速递只能 create。摘录页只读，不能建也不能改。'
            + '其他动作里可选：同名页面里只认这一类（重名报错里括号中的类型原样填这里）',
        },
        title: {
          type: 'string',
          description: 'create 主题总结 / 概念页 / 实体页时必传：页面标题，全库唯一；总结页不用传，自动用原文标题。edit_module 时是模块的新标题',
        },
        topic: {
          type: 'string',
          description: 'create 主题总结时必传，set_meta 改主题总结归属时可传：一个主题名（主题总结只属于一个主题），模糊匹配',
        },
        book: {
          type: 'string',
          description: 'create 总结页时必传：这张总结页挂在哪份原文上，按标题模糊匹配或传短 ID',
        },
        date: {
          type: 'string',
          description: 'create 速递时可选：速递日期 YYYY-MM-DD，默认本机今天',
        },
        books: {
          type: 'array',
          items: { type: 'string' },
          description:
            'create 概念页 / 实体页时必传，set_meta 时用来改挂载：这张页挂在哪几份原文上',
        },
        body: {
          type: 'string',
          description:
            'create / append / replace 用，必传：markdown 正文；'
            + '里面不许写 --- 页头，段尾的块 id ^xxxx 要原样保留；标题由页面名决定，正文不要写一级标题，从二级标题开始',
        },
        old_text: {
          type: 'string',
          description: 'edit 用，必传：要被替换掉的原文片段，必须在这一页里唯一命中',
        },
        new_text: {
          type: 'string',
          description: 'edit 用，必传：替换成的新文本；原片段里的块 id ^xxxx 要一并带过来',
        },
        module: {
          type: 'string',
          description: 'edit_module 用，必传：要改的模块，填占位里的 id（如 m1）',
        },
        code: {
          type: 'string',
          description: 'edit_module 用，可选：模块的新源码（当前格式的，react 是 JSX/TSX，html 是 HTML），整段替换',
        },
        module_format: {
          type: 'string',
          enum: ['react', 'html'],
          description: 'edit_module 用，可选：改模块格式',
        },
        layout: {
          type: 'string',
          enum: ['block', 'left', 'right'],
          description: 'edit_module 用，可选：独占一行 / 靠左 / 靠右（文字环绕）',
        },
        width: {
          type: 'number',
          description: 'edit_module 用，可选：宽度百分比，25–100',
        },
        reset_state: {
          type: 'boolean',
          description: 'edit_module 用，可选，默认 false：清空模块保存的交互状态',
        },
        reset_texts: {
          type: 'boolean',
          description: 'edit_module 用，可选，默认 false：清空用户在页面上改过的文字',
        },
        relations: {
          type: 'object',
          description:
            'set_meta 用：页头的关系数组，传了哪一组就整组替换、没传的不动。值都是页面标题，重名时填候选给的路径',
          properties: {
            parent: { type: 'array', items: { type: 'string' }, description: '上级页面；主题总结的 parent 就是它属于的主题，只能给一个' },
            children: { type: 'array', items: { type: 'string' }, description: '下级页面' },
            related: { type: 'array', items: { type: 'string' }, description: '相关页面' },
            depends_on: { type: 'array', items: { type: 'string' }, description: '依赖的页面' },
            conflicts_with: { type: 'array', items: { type: 'string' }, description: '与之冲突的页面' },
          },
        },
      },
      required: ['action'],
    },
    annotations: {
      title: '改页面',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'get_relation_map',
    summary: `看用户知识库里的**关系网**：整库概览，或者以某一页 / 某份资料为中心取 N 跳邻域。只看不改——**改关系去 \`edit_page\` 的 \`set_meta\`**。

节点是页面和原文；边有七种：父子、相关、依赖、冲突、正文里的 \`[[链接]]\`、页面挂在原文上、主题收录资料。边的方向：父子从父指向子；页面挂原文从页面（总结页 / 概念 / 实体 / 摘录）指向原文；主题收录资料从主题指向原文；正文链接从引用方指向被引用方。

**\`action\` 必传，两选一**

- **\`overview\`**（\`topic\` 可选）= 概览：节点数按类型分、边数按种类分、**枢纽前十**（边最多的节点）、**冲突边清单**。不返回全量边表。加 \`topic\` 可以把范围限到一个主题（该主题的原文、挂在这些原文上的页面、该主题的主题总结，以及它们之间的边）。用户问「我的知识库大概是什么结构」「有没有互相冲突的说法」都走这一档。
- **\`neighborhood\`** · 必传 \`center\` = 邻域子图：\`center\` 是页面标题、资料标题、页面路径或资料短 ID（\`b_xxxxxx\`，browse_topics 给的那个），模糊匹配，不命中会给候选；可加 \`kind\` 限定类型。\`hops\` 默认 1、**最多 2**——一跳是直接相关，两跳是相关的相关，再往外在小库里就等于整库、在大库里会撑爆上下文；传超过 2 会被拒绝。返回节点列表（带类型和短 ID）与按种类分组的边，每条边用一句人话写出来。

某个 action 用不上的参数传了会被忽略，返回里注明忽略了哪些。`,
    rules: `用户说「围绕 X 梳理一下相关内容」就是 \`action=neighborhood\` + \`center=X\` + \`hops=2\`，**拿到子图之后由你自己整理成文，工具不做归纳**。

**重名怎么办**（与 browse_topics、edit_page 同一套规则）：只命中一个就直接用；同名但类型不同时会报错列出「标题（类型）」，把 \`kind\` 传成括号里的类型再调一次；同名且同类型时会逐个列出所属与关联的页面（没有关联的列修改时间和正文第一句），每行末尾带一个路径（原文是短 ID）——让用户按所属和关联选，再把选中项的路径原样填回，**路径只用于回传，不必念给用户**。

邻域超过 50 个节点时只返回边最多的 50 个，尾行会说还有多少、怎么缩小范围。

**这件工具要 Reading app 在运行**：页面之间的关系存在 wiki 文件里，app 关着读不到，会如实回一句让用户打开 app，别改用别的工具凑一张关系图。`,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['overview', 'neighborhood'],
          description: '要做哪件事，必传：整库概览 / 以某一项为中心的邻域子图',
        },
        center: {
          type: 'string',
          description:
            'neighborhood 用，必传：以谁为中心，页面标题、资料标题、页面路径或资料短 ID，模糊匹配；不命中会返回候选。'
            + '重名候选行末给的路径 / 短 ID 原样填回这里',
        },
        kind: {
          type: 'string',
          enum: ['主题', '原文', '总结页', '概念', '实体', '摘录', '主题总结'],
          description: 'neighborhood：限定 center 是哪一类，可选；同名不同类型时把重名报错里括号中的类型原样填这里',
        },
        hops: {
          type: 'number',
          description: 'neighborhood：取几跳邻域，默认 1，最多 2；超过 2 会被拒绝',
        },
        topic: {
          type: 'string',
          description: 'overview / neighborhood：把范围限定在这个主题里，可选',
        },
        format: {
          type: 'string',
          enum: ['concise', 'detailed'],
          description: '通用：返回详略，默认 concise',
        },
      },
      required: ['action'],
    },
    annotations: {
      title: '看关系地图',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'get_app_context',
    summary: `返回用户此刻在 app 里看着什么：在哪个页面（\`view\`）、哪个主题（\`topic\`）、哪篇原文（\`book\`，带短 ID）、哪一页（\`page\`，带类型和路径）、哪条订阅（\`feed_item\`，带短 ID）、选中了什么文字（\`selection\`，最多 2000 字）、开着哪些标签（\`open_tabs\`）、界面语言（\`ui_language\`）、采集时间（\`captured_at\`）。**没有参数**，也没有 action，直接调。

拿不准的字段会省略，不会乱填。返回里的短 ID、路径可以原样填回 browse_topics（\`read_book\` / \`read_page\`）或 check_feeds（\`read\`）去读全文。app 没开时只回 \`app_running: false\`、采集时间和一句提示。`,
    rules: `**什么时候调**：用户说「这个」「当前」「这篇」「这里」「我选的」「我正在看的」这类指代、又没说清是哪一篇时，**先调它，再决定去读哪里**——不要猜，不要拿最近读过的一篇凑数。拿到 \`book\` / \`page\` / \`feed_item\` 再用 browse_topics / check_feeds 读正文；有 \`selection\` 就以选中的文字为准。

**不要每轮都调**：只在指代不清时调一次；同一段对话里用户没说换了地方，就沿用上次的结果。

**app 没开**（\`app_running: false\`）：没有现场可看，直接问用户指的是哪一篇 / 哪个主题，不要自己去搜一篇顶上。

**提一句时间**：用户可能在手机或网页上和你聊，app 里的现场可能是几小时前留下的。用了它的结果，回答里带一句「按 app 里当前打开的 X」；\`captured_at\` 离现在很久时也点明，让用户有机会纠正。`,
    inputSchema: {
      type: 'object',
      properties: {},
    },
    annotations: {
      title: '看 app 现场',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

/**
 * 英文版工具清单（界面语言为英文时发给模型）：与 TOOLS 同样七件、同名、同 inputSchema 结构
 * （type / required / enum 值 / 默认值完全一致），只有 summary / rules 与 annotations.title 是英文。
 *
 * 枚举值、参数名、工具名和中文数据值（主题状态、「未归类」「未分类」、「主题介绍」、kind 的取值等）
 * 原样保留，并配一句英文解释提醒照原值传——写成英文会被当成不命中或静默落到默认值。
 * **改说明必须中英两版同步改**，tests/mcpToolDefs.test.ts 守住两版结构一致。
 */
export const TOOLS_EN: McpToolDef[] = [
  {
    name: 'check_feeds',
    summary: `Look at the **content** of the user's subscriptions: which categories and feeds have unseen items, what a category / feed / time range has published, the full text of a single item, and the material for writing the Briefing. **\`action\` is required — one of four**; nothing is inferred from combinations of parameters.

**When to use**

1. When the user asks "anything new?", "what's new today?", "what has feed X posted lately?", "what's in the AI category?".
2. When summarizing articles from the subscriptions — list them first, then read each one in full, and answer only after reading; never guess the content from a one-line summary.
3. When writing today's Briefing — get the material with \`digest_material\`, write it, then save it with \`edit_page\` (\`action=create\`, \`kind="速递"\`).
4. All querying and reading of subscriptions happens in this one tool. **For Sources already saved in the library, use browse_topics**; for following / unfollowing feeds and the built-in directory, use manage_feeds.

A "category" is a folder the user puts feeds into (shown as Folders in the app, e.g. "Tech", "Investing"); it is not the same thing as a research Topic. Feeds without a group belong to \`"未分类"\` (Uncategorized — a literal value, pass it exactly as written).

**The four actions**

- **\`overview\`** (no other parameters) = update overview: feeds listed by category (in the user's order, with "未分类" (Uncategorized) last); for each feed, how many items are unseen, how many arrived today, and why fetching failed if it did; at the end, the total number of feeds, total unseen, and how fresh the data is. Management details such as site, fetch interval or paused state are not here — use manage_feeds.
- **\`list\`** · pass at least one of \`category\` / \`feed\` / \`period\` / \`query\` / \`status\` (they combine) = item list: newest first by publish time; each item has its short ID, title, feed, category, publish time, a one-line summary and status (saved items show their Topic name); detailed mode adds the original link. 30 items by default; when there are more, the last line says how many more and how to narrow down.
- **\`read\`** · \`item\` required = read this item: title, feed, publish time, link, full text. The full text in the library is preferred; if there is none the app fetches it once on the spot; if that fails you get the summary with a note. Long text is cut at \`max_chars\` and the last line gives the next \`offset\` — pass it back unchanged as \`offset\` to keep reading. By default reading marks the item as seen; pass \`mark_seen: false\` to read without changing its status.
- **\`digest_material\`** (\`date\` optional, default today) = material for the Briefing: the arrival-time window this Briefing covers, every item in the window grouped by category (short ID, title, feed, publish time, an excerpt of up to 1500 characters each), the full text of the user's "主题介绍" (Topic intros) document, the previous Briefing's summary and the first sentence of each of its sections (don't say the same thing two days in a row), whether today's Briefing already exists / has been edited by the user, and the writing rules \`rules\`. **This mode does not change the status of any item.** At most 80 items; beyond that the latest by arrival time are kept, with a note.

Parameters an action doesn't use are ignored, and the result notes which ones.`,
    rules: `**Defaults**

- When the user asks "anything new?", that means **unseen** — don't add a time window on your own; pass \`period=today\` only when the user says "today".
- \`status\` defaults to \`unseen\`; if you pass \`period\` without \`status\` it widens to \`all\` automatically — looking back by time should include items already read.
- **Listing does not change status; only reading the full text marks an item as seen**, the same rule as the blue unseen dots in the app. So don't read dozens of items one by one just to "see what's there". When looking closely at an item while writing the Briefing, pass \`mark_seen: false\`.
- While the app is running, \`overview\` / \`list\` / \`digest_material\` first fetch feeds that are due (10-second limit) before returning; if the app is not open the library is read directly, and the result notes that the data is as of the last fetch.

**When there is an error**

- \`category\` / \`feed\` doesn't match: the result lists similar names — **ask the user which one they mean; don't pick one yourself and carry on**.
- \`item\` doesn't exist: the item may have been archived; list again with \`status=all\`.
- \`period\` has the wrong format: the result lists the accepted forms; fix it accordingly.

**Next step**: to save some items into a Topic, keep the item short IDs from \`list\` and hand them to the \`move\` action of \`manage_topics\` — no need to read them again.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['overview', 'list', 'read', 'digest_material'],
          description: 'What to do, required: update overview / item list / read one item / material for the Briefing',
        },
        category: {
          type: 'string',
          description: 'list: only feeds in this category, fuzzy-matched by category name; for feeds without a group pass the literal "未分类" (Uncategorized). Returns candidates when nothing matches',
        },
        feed: {
          type: 'string',
          description: 'list: only this feed, fuzzy-matched by feed name; returns the closest candidates when nothing matches',
        },
        period: {
          type: 'string',
          description:
            'list: time window, by **publish time** in calendar days of the local time zone. '
            + 'Accepts presets like today / yesterday / week / 7d, or a YYYY-MM-DD..YYYY-MM-DD range',
        },
        status: {
          type: 'string',
          enum: ['unseen', 'seen', 'saved', 'all'],
          description:
            'list: filter by item status, default unseen; all includes archived items. '
            + 'If period is passed without this parameter, all is used automatically',
        },
        query: {
          type: 'string',
          description: 'list: keywords, searched in titles and summaries; don\'t pull back hundreds of items to filter yourself',
        },
        item: {
          type: 'string',
          description: 'For read, required: item short ID, copied exactly from the list / digest_material results; reads the full text of that item',
        },
        mark_seen: {
          type: 'boolean',
          description: 'read: whether reading marks the item as seen, default true; pass false when looking closely at an item while writing the Briefing, so the user\'s status is left alone',
        },
        offset: {
          type: 'number',
          description: 'read: character offset, optional, default 0; to keep reading pass the next_offset from the previous result',
        },
        max_chars: {
          type: 'number',
          description: 'read: maximum number of text characters returned per call, optional',
        },
        date: {
          type: 'string',
          description: 'digest_material: Briefing date YYYY-MM-DD, optional, default is today on this machine',
        },
        format: {
          type: 'string',
          enum: ['concise', 'detailed'],
          description: 'list: level of detail, default concise; pass detailed for extra fields such as the original link',
        },
      },
      required: ['action'],
    },
    annotations: {
      title: 'Check feeds',
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  {
    name: 'manage_feeds',
    summary: `Manage the **feeds** the user subscribes to: browse the built-in curated directory, see followed feeds, follow a feed, unfollow. For what's new in the subscriptions or what an item says, use \`check_feeds\`.

**Four actions**; \`action\` is required — nothing is inferred from combinations of parameters:

- **\`directory\`** = browse the built-in curated directory (128 feeds). Without \`query\`, the whole directory grouped by category, each feed with its name and a one-line blurb, followed feeds marked; with \`query\`, filter the directory. Use this when the user asks "what feeds can I follow?" or "is there a feed about investing?".
- **\`list\`** = see the feeds already **followed**: name, site, feed type, fetch interval, paused or not, last fetch time, failure reason. \`origin\` filters to \`builtin\` (from the built-in directory) or \`custom\` (added by the user from a link); omit it for all. Use this when the user asks "which feeds did I add myself?" — not \`check_feeds\`.
- **\`follow\`** = follow a feed; **this really writes data**. \`target\` may be a feed name from the directory, a site's homepage link, a direct RSS link, or an \`rsshub://\` route — the tool works out which. A site link goes through discovery (direct link → address declared in the page → common paths); **when several candidates are found they are listed — ask the user which one; don't decide on your own**. If the feed is already followed you are told "already followed, named X" and nothing is added twice. On success the result explains that **historical articles from the first fetch are treated as seen and don't count as updates** — so don't follow up with "subscribed, but there are no updates".
- **\`unfollow\`** = unfollow; \`feed\` is fuzzy-matched by feed name; **this really writes data**. Same rule as in the app: deleting a feed also deletes its items, but **material already saved into Topics is kept**. **You must confirm with the user before deleting**, and call only after they confirm; the result says how many items were deleted and how many saved Sources were kept.`,
    rules: `**When there is an error**

- The link opens but no feed address is found: the site has no public RSS; you can suggest the user try an \`rsshub://\` route.
- A feed or directory name doesn't match: the result lists similar names — ask the user; don't pick one at random.

**Not supported**: OPML import/export, changing the fetch interval, pausing a feed — these rare operations take one click in the app.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['directory', 'list', 'follow', 'unfollow'],
          description: 'What to do, required: browse directory / list followed / follow / unfollow',
        },
        query: {
          type: 'string',
          description: 'For directory: filter the built-in directory by keyword; omit to list everything grouped by category',
        },
        origin: {
          type: 'string',
          enum: ['builtin', 'custom'],
          description: 'For list: only feeds from the built-in directory, or only feeds the user added; omit for all',
        },
        target: {
          type: 'string',
          description:
            'For follow, required: a feed name from the directory, a site homepage link, a direct RSS link or an rsshub:// route; the tool works out which',
        },
        feed: {
          type: 'string',
          description: 'For unfollow, required: the name of the feed to unfollow, fuzzy-matched; returns candidates when nothing matches',
        },
      },
      required: ['action'],
    },
    annotations: {
      title: 'Manage feeds',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: 'browse_topics',
    summary: `Browse the user's Wiki: Topics, Sources (original materials) and pages. The **only read entry point** on the Topic side. **\`action\` is required — one of four**: list (\`list\`), find (\`search\`), read (\`read\`), module guide (\`module_guide\`).

The Wiki holds two kinds of things: **Sources** (originals: web pages / EPUB / PDF / video etc.; each belongs to exactly one Topic) and **pages** (Topic / summary / concept / entity / excerpts). \`kind\` takes exactly these six **fixed Chinese values**: \`"主题"\` (Topic) / \`"原文"\` (Source) / \`"总结"\` (summary) / \`"概念"\` (concept) / \`"实体"\` (entity) / \`"摘录"\` (excerpts). Statuses are also fixed Chinese values: \`"待研究"\` (To research) / \`"研究中"\` (In progress) / \`"阶段完成"\` (Done for now). Pass them exactly as written; results may show the English names, and the English names are also accepted.

**The four actions**

- **\`list\`** · **at least one of \`kind\` / \`topic\`** = list things by kind.
  - \`list(kind="主题")\`: which Topics exist, grouped by status (In progress / To research / Done for now), each with status, intro, number of Sources and pages, last update; add \`status\` to see one status only.
  - \`list(topic=X)\`: **what is inside Topic X** — it starts with X's own status, intro and last update, then lists its contents grouped by kind: Sources (each with the excerpts / concepts / entities attached to it) and summaries (each with the Sources it cites). \`topic: "未归类"\` (Unsorted — a literal value) lists Sources not yet in any Topic.
  - \`list(kind="原文")\`: every Source in the library and which Topic it is in; add \`topic\` for one Topic only. \`kind="总结" / "概念" / "实体" / "摘录"\` work the same way.
  - Every row has \`kind\`, title, Topic, last update; Sources also show their type and short ID.
- **\`search\`** · \`query\` required = find things by keyword, optionally with \`topic\` to limit to a Topic and \`kind\` to limit by kind. Each hit has \`kind\`, title, **its Topic**, short ID or path, number of matches and up to three snippets with context; snippets from Sources carry a character offset — when reading on, put it into \`offset\` to jump straight to that passage.
- **\`read\`** · \`title\` required = read one thing, **Sources and pages through the same entry**: it looks up the title within \`topic\` (the whole library when omitted), Sources and all page kinds together; a single match is read directly, and \`kind\` in the result says what it was. A Source returns title, Topic, format, total characters and a text segment (long text is cut at \`max_chars\`; the last line gives the next \`offset\`). A page returns frontmatter + body as-is, followed by "who references it" (count and the first few). Custom modules in the body come back as a one-line placeholder \`[reading-module m1: title (react, code omitted)]\`; pass \`module: "m1"\` to get that module's full source and attributes.
- **\`module_guide\`** (nothing else needed) = the custom-module writing guide — read it before writing or changing a module.`,
    rules: `**Which action to use**

- The user named a Topic ("show me Topic X", "what status is X") → \`list(topic=X)\`, **not search**: search does not answer status or membership.
- "Which Topics / Sources / summaries are there" → \`list(kind=…)\`.
- You know a name or keyword but not where it is ("which Topic is this article in", "which page mentions X") → \`search\`; the hit already shows its Topic, no need to open the Topic afterwards.
- You want the content ("what does that one say") → \`read\`, with \`topic\` when you know it — one call, no need to list first to get an ID. If the user says "the original", pass \`kind="原文"\`.
- References, "map out everything around X", what connects to what → \`get_relation_map\`; subscription updates → \`check_feeds\`.
- **\`read\` a page before changing it**: exact replacement in \`edit_page\` needs a snippet of the original text. \`format: "detailed"\` also returns the block id \`^xxxx\` at the end of each paragraph, needed for quote paragraphs with source citations.
- Before writing a concept / entity page, check for duplicates with \`search\` + \`kind="概念"\` / \`kind="实体"\`.
- Topics have no body: \`read\` pointing at a Topic is rejected — use \`list(topic=X)\`. A Source that is still being transcribed has no readable text yet; tell the user plainly to try again later — don't make up content.

**Matching and duplicate names** (same rules as get_relation_map and edit_page): Topic names and titles are fuzzy-matched; when nothing matches the result lists the closest candidates — ask the user, don't pick one yourself and carry on. If only one thing matches, use it; if the same name exists with different kinds, the error lists "title (kind)" — call again with \`kind\` set to the kind in parentheses; if the same name exists with the same kind, each one is listed with what it belongs to and is related to (unrelated ones show their modified time and first sentence), and each line ends with a path (a short ID for Sources) — let the user choose, then pass the path back unchanged in \`title\`; **the path is only for passing back, no need to read it out to the user**. Parameters an action doesn't use are ignored, and the result notes which ones.

**\`search\` rules**: literal substring matching, the same for Chinese and English, **no semantic search**. Several space-separated words must **all** match; wrap a phrase in quotes to match it as a whole. If you can't think of the exact word, try a few synonyms in separate searches — that works better than one broad word. \`kind="主题"\` searches Topic names and intros (Topics have no body); the others search body text. Omit \`kind\` to search everything, grouped by kind. 20 hits by default; when there are more, the last line says how to narrow down. On zero hits, rephrase and search again before answering "nothing". A \`query\` shorter than 2 characters is rejected.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'search', 'read', 'module_guide'],
          description: 'What to do, required: list = list by kind / search = find by keyword / read = read one thing / module_guide = read the module writing guide',
        },
        kind: {
          type: 'string',
          enum: ['主题', '原文', '总结', '概念', '实体', '摘录'],
          description:
            'Pass the Chinese value exactly: "主题" (Topic) / "原文" (Source) / "总结" (summary) / "概念" (concept) / "实体" (entity) / "摘录" (excerpts). '
            + 'list: which kind to list (at least one of kind / topic); search: limit to this kind, omit to search everything; '
            + 'read: among things with the same name, only this kind (copy the kind in parentheses from the duplicate-name error)',
        },
        topic: {
          type: 'string',
          description:
            'list: what is inside this Topic (fuzzy-matched by Topic name; the literal value "未归类" = Sources not yet in any Topic), or with kind, only that kind inside this Topic; '
            + 'search / read: limit the scope to this Topic',
        },
        status: {
          type: 'string',
          enum: ['待研究', '研究中', '阶段完成'],
          description: 'list(kind="主题"): only Topics in this status, optional. Pass the Chinese value exactly: "待研究" (To research) / "研究中" (In progress) / "阶段完成" (Done for now)',
        },
        query: {
          type: 'string',
          description:
            'For search, required: keywords, literal substring match. Space-separated words must all match; wrap in quotes to match a whole phrase; at least 2 characters',
        },
        title: {
          type: 'string',
          description:
            'For read, required: the title of the thing to read (a Source or a page, fuzzy-matched); also accepts a Source short ID or a page path (the one at the end of a duplicate-name candidate line, passed back unchanged); '
            + 'combine with kind when the same name exists with different kinds',
        },
        module: {
          type: 'string',
          description:
            'read, optional: a placeholder id like "m1" = read that module\'s full source and attributes (for the module writing guide use action=module_guide)',
        },
        offset: {
          type: 'number',
          description: 'read: character offset, optional, default 0; to keep reading pass the next_offset from the previous result',
        },
        max_chars: {
          type: 'number',
          description: 'read: maximum number of text characters returned per call, optional',
        },
        format: {
          type: 'string',
          enum: ['concise', 'detailed'],
          description:
            'Any action: level of detail, default concise; detailed gives a one-line summary for each page, and when reading a page also includes the block ids at paragraph ends',
        },
      },
      required: ['action'],
    },
    annotations: {
      title: 'Browse topics',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'manage_topics',
    summary: `Manage the **Topic** container: create / rename / change status / delete / put things into a Topic. **This really writes the user's data.** Writing page bodies belongs to \`edit_page\`; viewing Topics belongs to \`browse_topics\`.

**Topic statuses are fixed Chinese values**: pass them exactly as written, never translated — \`"待研究"\` (To research), \`"研究中"\` (In progress), \`"阶段完成"\` (Done for now).

**Five actions**; \`action\` is required:

- **\`create\`** = create a Topic. \`name\` and \`intro\` are required; \`intro\` is a one-to-three-sentence description (what question it studies, what it focuses on, what it leaves out) and is recorded in the "主题介绍" (Topic intros) document at the wiki root — if the user didn't give one, ask first or draft a sentence from the conversation for the user to confirm; \`status\` is optional (default "待研究"); you can also pass \`items\` to put a batch of things in with the same call instead of moving them after creating.
- **\`rename\`** = rename; pass \`topic\` + \`new_name\`. A Topic's name is its identity: renaming also updates links and memberships pointing to it in other pages, in one commit; the result says how many places changed. A duplicate name is rejected.
- **\`set_status\`** = change status; \`status\` is one of: "待研究" / "研究中" / "阶段完成".
- **\`delete\`** = delete a Topic. **Confirm with the user before calling.** Same rule as in the app: the Topic itself and its Topic summaries are deleted, **the Sources in it are not** — they all go back to Unsorted; tell the user this so they don't think the material is gone too. The result reports the impact: how many Topic summaries were deleted and how many Sources went back to Unsorted.
- **\`move\`** = put things into a Topic. This is the **only way to save anything**: subscription items, web links, local files, Sources already in the library, Topic summaries — all go through it; there is no other import tool. **A Source and a Topic summary can each belong to only one Topic**: move really moves — putting it into a new Topic takes it out of the old one automatically; if another Topic wants to use it, cite it in the body — citing doesn't count as belonging.`,
    rules: `**\`move\` details**

- \`items\` is an array and may mix: subscription item short IDs (copied from \`check_feeds\`), links, local file paths, Source short IDs, Topic summary titles; the tool tells them apart by their shape.
- \`topic\` takes **one** target Topic name only (several are rejected), or the literal value \`"未归类"\` (Unsorted — pass it exactly as written to take Sources out of their Topic; a Topic summary always belongs to some Topic and can't be moved to Unsorted — if it's no longer wanted, use \`delete\` in \`edit_page\`). **A target Topic that doesn't exist is not created automatically**: the result gives similar candidates — ask the user first; once they confirm they want a new one, call again with \`new_topic: true\` and \`intro\` (the new Topic's description). Don't create it directly to save a round trip — that produces piles of near-duplicate Topics.
- Items are processed one by one; partial failure is allowed and nothing is rolled back. The result has one line per item: input, outcome, title, short ID, which Topic it is in now. There are five outcomes: imported / already existed (only its Topic changed) / transcribing / processing in the background / failed (with the reason). The last line gives how many Sources this Topic now has.
- A link that was imported before is not imported again: the existing copy is recognized, only its Topic changes, and the result says so. When a video or podcast comes back as transcribing, tell the user to check the result later with \`browse_topics\`; don't wait in place.
- Moving a Source automatically takes along the summary page / concept pages / entity pages / excerpts attached to it (they were already attached to the Source; no files are touched), and the result says "along with N Source pages". Moving a Topic summary only changes which Topic it belongs to (from the old Topic to the target).
- When the user says "save into some Topic" without saying which items, first list candidates with \`check_feeds\` or \`browse_topics\` for the user to confirm; don't choose for them.
- If an input's shape isn't recognized, or a local file doesn't exist / has an unsupported format, that item is marked failed with an explanation of what can be passed; the rest go ahead as normal.

**Not supported**: listing Topics by status (the \`browse_topics\` overview is already grouped by status), pinning / unpinning Topics.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'rename', 'set_status', 'delete', 'move'],
          description: 'What to do, required: create / rename / change status / delete / put things into a Topic',
        },
        name: {
          type: 'string',
          description: 'For create, required: the new Topic\'s name; it must not contain characters that are illegal in file names',
        },
        intro: {
          type: 'string',
          description:
            'Required for create; also required for move with new_topic=true: a one-to-three-sentence description of the new Topic '
            + '(what question it studies, what it focuses on, what it leaves out), recorded in the "主题介绍" (Topic intros) document',
        },
        topic: {
          type: 'string',
          description:
            'For rename / set_status / delete / move: the target Topic name (only one), fuzzy-matched; returns candidates when nothing matches. '
            + 'For move, the literal value "未归类" (Unsorted) takes Sources out of their Topic (Topic summaries can\'t be moved to Unsorted)',
        },
        new_name: {
          type: 'string',
          description: 'For rename, required: the Topic\'s new name; rejected if a Topic with that name already exists',
        },
        status: {
          type: 'string',
          enum: ['待研究', '研究中', '阶段完成'],
          description: 'For create / set_status: Topic status, pass the Chinese value exactly: "待研究" (To research) / "研究中" (In progress) / "阶段完成" (Done for now); create defaults to "待研究"',
        },
        items: {
          type: 'array',
          items: { type: 'string' },
          description:
            'For create / move: the things to put into the Topic; may mix subscription item short IDs, links, local file paths, '
            + 'Source short IDs and Topic summary titles',
        },
        new_topic: {
          type: 'boolean',
          description:
            'For move: whether to create the target Topic if it doesn\'t exist, default false. Pass true only after confirming with the user, and pass intro as well',
        },
      },
      required: ['action'],
    },
    annotations: {
      title: 'Manage topics',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  {
    name: 'edit_page',
    summary: `Write page bodies and frontmatter: create / exact replace / append / rewrite the whole page / change frontmatter / delete / change one module. **This really writes the user's data**; every call is saved to disk and committed. The Topic container belongs to \`manage_topics\`; reading pages belongs to \`browse_topics\`.

**Page kinds are fixed Chinese values**: pass \`kind\` exactly as written, never translated — \`"主题总结"\` (Topic summary), \`"总结页"\` (source summary page), \`"概念页"\` (concept page), \`"实体页"\` (entity page), \`"速递"\` (Briefing).

Five kinds of page can be written: **Topic summaries** (under a Topic), **source summary pages** (one per Source), **concept pages** / **entity pages** (attached to one or more Sources), and the **Briefing** (the daily briefing of the subscriptions; only created as a whole with \`create\`). **Excerpt pages are read-only** — they are generated by the reader, every paragraph has a block id and a position citation, and breaking them breaks cross-page quotes; if the user wants to change excerpts, decline plainly and explain why. **Topic files have no body**; a Topic's status and renaming go through \`manage_topics\`.

**Seven actions**; \`action\` is required:

- **\`edit\`** = exact replacement, **use this by default**: pass \`page\`, \`old_text\` (the snippet of original text to replace; it must match exactly once in this page) and \`new_text\`. Changing a sentence costs only a sentence of tokens, and a mistake breaks only one spot.
- **\`create\`** = create a page: \`kind\` is "主题总结" / "总结页" / "概念页" / "实体页" / "速递", \`body\` is the body. A Topic summary also takes \`topic\` + \`title\`; a source summary page takes \`book\` (the title is the Source's title automatically); concept / entity pages take \`title\` + \`books\` (can be attached to several Sources); a Briefing takes \`body\` (without a level-1 heading or frontmatter) + optional \`date\` (YYYY-MM-DD, default today) — get the material and writing rules from \`check_feeds(action=digest_material)\`.
- **\`append\`** = append a \`body\` paragraph at the end of the page.
- **\`replace\`** = rewrite the whole body. **Only when the page's content has been overturned as a whole by new material**; never use it to reorder or rewrite unchanged paragraphs in passing — that floods the app with meaningless review annotations. Before calling, tell the user this will overwrite the whole page.
- **\`set_meta\`** = change only the frontmatter, not the body: relation arrays, which Sources it is attached to (\`books\`), which Topic a Topic summary belongs to (\`topic\`). **A Topic summary can belong to only one Topic**: \`topic\` or \`relations.parent\` takes exactly one Topic name; several or none are rejected.
- **\`delete\`** = delete this page. **Confirm with the user before calling.** Only this page is deleted, nothing cascades; links to it from other pages become dangling, and the result lists the affected pages.
- **\`edit_module\`** = change one custom module only: pass \`page\`, \`module\` (the placeholder id, e.g. \`m1\`) and whichever of \`code\` / \`module_format\` / \`title\` / \`layout\` / \`width\` changes; the rest of the page is untouched, and the user's edited text and state are kept by default (\`reset_texts\` / \`reset_state\` clear them).`,
    rules: `**Hard rules** (breaking them means nothing is written; the result says what to do next)

- **Read the page with \`browse_topics(action="read_page", page=…)\` before changing it**: \`edit\` needs a snippet of the original text, and an \`old_text\` written from memory will never match. When it doesn't match or matches several times, the result gives the match count — read the full text and try again.
- **Never write frontmatter by hand**: a \`---\` frontmatter block in \`body\` is rejected outright. Status, membership, attached Sources and relations all go through parameters and are serialized locally.
- **Keep the block ids \`^xxxx\` at paragraph ends exactly as they are**: cross-page quotes and source citations depend on them. \`edit\` replaces only the text part; the tool checks that the set of block ids is the same before and after, and rejects the change naming any missing one.
- A \`[[title]]\` link must point to a page that already exists, otherwise it is rejected with the closest candidates; page titles are unique across the whole library.
- **Keep module placeholder lines exactly as they are**: each \`[reading-module m1: …]\` line you read stands for one custom module; leave it unchanged when editing other text (it may appear in \`old_text\` / \`new_text\`) and the module stays byte-for-byte intact. **Deleting a placeholder line deletes that module** — do that only with \`edit\`. A \`replace\` that drops a placeholder is rejected; \`append\` / \`create\` cannot contain placeholders.
- **Before writing or changing a module, read the guide with \`browse_topics(action="module_guide")\`**; read an existing module's code with \`browse_topics(action="read_page", page, module="m1")\`; to change only one module use \`edit_module\`. Write a new module as a complete \`reading-module\` code block; every write is compile-checked first and rejected with line and column if it fails.
- When a source summary page / concept page already exists, \`create\` is rejected: use \`edit\` or \`append\` to add to it; to attach another Source to a concept page use \`set_meta\`. Nothing is merged implicitly. The same goes for a Briefing: if the user has edited that day's Briefing in the app, \`create\` is rejected — then don't write again; tell the user plainly they have already edited it (an unedited Briefing for the same day is overwritten as a whole by another \`create\`); a Briefing can only be created as a whole — no edit / append / replace / set_meta / delete.

**Duplicate names** (same rules as browse_topics and get_relation_map): if only one thing matches, use it; if the same name exists with different kinds, the error lists "title (kind)" — call again with \`kind\` set to the kind in parentheses; if the same name exists with the same kind, each one is listed with the pages it belongs to and is related to (unrelated ones show their modified time and first sentence), and each line ends with a path (a short ID for Sources) — let the user choose by what it belongs to and is related to, then pass the chosen path back unchanged; **the path is only for passing back, no need to read it out to the user**. Page names in \`page\`, \`topic\` and \`relations\` all accept page paths; in actions other than \`create\`, \`kind\` is this kind filter.

**Before writing**: before writing a concept / entity page, check for duplicates with \`browse_topics(action="search", query, kind="概念"/"实体")\`. Distill only one core question per Source; a source summary page is written once and then final; don't rewrite verbatim a change the user has undone.

**Returns**: the page title, kind, the full frontmatter generated locally, whether it was committed, and \`warnings\` (non-blocking): the body mentions an existing concept page without \`[[ ]]\`, a source summary page links to no concept / entity page, a new concept page has a similar title to an existing one. Follow the \`warnings\` with one more \`edit\`.

**A page is just markdown**: headings, lists, to-dos, code blocks, quotes, dividers, tables, images, math blocks (\`$$\`), page links \`[[title]]\`, and quote paragraphs with source citations (\`[[page#^blockid]]\`) are written directly in markdown syntax — there are no special actions for them. **The title comes from the page name**: don't write a level-1 heading \`# \` in the body; start from level-2 \`##\`; a leading one is removed automatically (when it matches the page name) or demoted to level 2, and the returned note says so.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['create', 'edit', 'append', 'replace', 'set_meta', 'delete', 'edit_module'],
          description:
            'What to do, required: create page / exact replace (the default choice) / append / rewrite whole page / change frontmatter / delete page / change one module',
        },
        page: {
          type: 'string',
          description:
            'For edit / append / replace / set_meta / delete / edit_module, required: page title, fuzzy-matched; returns candidates when nothing matches; '
            + 'also accepts a page path (the one at the end of a duplicate-name candidate line, passed back unchanged)',
        },
        kind: {
          type: 'string',
          enum: ['主题总结', '总结页', '概念页', '实体页', '速递'],
          description:
            'For create, required: which kind of page to create; pass the Chinese value exactly: "主题总结" (Topic summary) / "总结页" (source summary page) / "概念页" (concept page) / "实体页" (entity page) / "速递" (Briefing, create only). Excerpt pages are read-only and can\'t be created or changed. '
            + 'Optional in other actions: among pages with the same name, only this kind (copy the kind in parentheses from the duplicate-name error)',
        },
        title: {
          type: 'string',
          description: 'Required when creating a Topic summary / concept page / entity page: page title, unique across the library; not needed for a source summary page, which uses the Source\'s title. For edit_module: the module\'s new title',
        },
        topic: {
          type: 'string',
          description: 'Required when creating a Topic summary; optional for set_meta to change which Topic a Topic summary belongs to: one Topic name (a Topic summary belongs to only one Topic), fuzzy-matched',
        },
        book: {
          type: 'string',
          description: 'Required when creating a source summary page: which Source it is attached to, fuzzy-matched by title or by short ID',
        },
        date: {
          type: 'string',
          description: 'Optional when creating a Briefing: the Briefing date YYYY-MM-DD, default is today on this machine',
        },
        books: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Required when creating a concept / entity page; for set_meta, changes the attachments: which Sources this page is attached to',
        },
        body: {
          type: 'string',
          description:
            'For create / append / replace, required: markdown body; '
            + 'no --- frontmatter inside, keep the block ids ^xxxx at paragraph ends unchanged; the title comes from the page name, so don\'t write a level-1 heading — start from level 2',
        },
        old_text: {
          type: 'string',
          description: 'For edit, required: the snippet of original text to replace; it must match exactly once in this page',
        },
        new_text: {
          type: 'string',
          description: 'For edit, required: the new text to replace it with; carry over any block ids ^xxxx from the original snippet',
        },
        module: {
          type: 'string',
          description: 'For edit_module, required: the module to change, the id from its placeholder (e.g. m1)',
        },
        code: {
          type: 'string',
          description: 'For edit_module, optional: the module\'s new source in its current format (JSX/TSX for react, HTML for html), replacing it whole',
        },
        module_format: {
          type: 'string',
          enum: ['react', 'html'],
          description: 'For edit_module, optional: change the module format',
        },
        layout: {
          type: 'string',
          enum: ['block', 'left', 'right'],
          description: 'For edit_module, optional: own line / float left / float right (text wraps around)',
        },
        width: {
          type: 'number',
          description: 'For edit_module, optional: width percentage, 25–100',
        },
        reset_state: {
          type: 'boolean',
          description: 'For edit_module, optional, default false: clear the module\'s saved interaction state',
        },
        reset_texts: {
          type: 'boolean',
          description: 'For edit_module, optional, default false: clear the text the user edited on the page',
        },
        relations: {
          type: 'object',
          description:
            'For set_meta: the frontmatter relation arrays; each group you pass replaces that whole group, groups you omit are left alone. Values are page titles; for duplicate names use the path from the candidates',
          properties: {
            parent: { type: 'array', items: { type: 'string' }, description: 'Parent pages; a Topic summary\'s parent is the Topic it belongs to, and only one is allowed' },
            children: { type: 'array', items: { type: 'string' }, description: 'Child pages' },
            related: { type: 'array', items: { type: 'string' }, description: 'Related pages' },
            depends_on: { type: 'array', items: { type: 'string' }, description: 'Pages this one depends on' },
            conflicts_with: { type: 'array', items: { type: 'string' }, description: 'Pages this one conflicts with' },
          },
        },
      },
      required: ['action'],
    },
    annotations: {
      title: 'Edit pages',
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'get_relation_map',
    summary: `Look at the **web of relations** in the user's Wiki: an overview of the whole library, or the N-hop neighborhood around one page / Source. Read-only — **to change relations, use \`set_meta\` in \`edit_page\`**.

Nodes are pages and Sources; there are seven kinds of edge: parent-child, related, depends on, conflicts with, \`[[links]]\` in body text, page attached to a Source, and Topic contains Source. Edge directions: parent-child points from parent to child; page-attached-to-Source points from the page (source summary / concept / entity / excerpts) to the Source; Topic-contains-Source points from the Topic to the Source; body links point from the citing page to the cited one.

**Kinds are fixed Chinese values**: pass \`kind\` exactly as written — \`"主题"\` (Topic), \`"原文"\` (Source), \`"总结页"\` (source summary page), \`"概念"\` (concept), \`"实体"\` (entity), \`"摘录"\` (excerpts), \`"主题总结"\` (Topic summary).

**\`action\` is required — one of two**

- **\`overview\`** (\`topic\` optional) = overview: node counts by kind, edge counts by type, the **top ten hubs** (nodes with the most edges), and the **list of conflict edges**. The full edge table is not returned. Add \`topic\` to limit the scope to one Topic (that Topic's Sources, the pages attached to them, that Topic's Topic summaries, and the edges among them). Use this when the user asks "what does my Wiki look like overall?" or "are there conflicting claims?".
- **\`neighborhood\`** · \`center\` required = neighborhood subgraph: \`center\` is a page title, Source title, page path or Source short ID (\`b_xxxxxx\`, the one browse_topics gives), fuzzy-matched; candidates are returned when nothing matches; \`kind\` may limit the kind. \`hops\` defaults to 1, **at most 2** — one hop is directly related, two hops is related-to-related; further out it equals the whole library in a small one and floods the context in a large one; more than 2 is rejected. Returns the node list (with kind and short ID) and the edges grouped by type, each edge written as a plain sentence.

Parameters an action doesn't use are ignored, and the result notes which ones.`,
    rules: `When the user says "pull together everything related to X", that means \`action=neighborhood\` + \`center=X\` + \`hops=2\`; **once you have the subgraph, organize it into prose yourself — the tool does not summarize**.

**Duplicate names** (same rules as browse_topics and edit_page): if only one thing matches, use it; if the same name exists with different kinds, the error lists "title (kind)" — call again with \`kind\` set to the kind in parentheses; if the same name exists with the same kind, each one is listed with the pages it belongs to and is related to (unrelated ones show their modified time and first sentence), and each line ends with a path (a short ID for Sources) — let the user choose by what it belongs to and is related to, then pass the chosen path back unchanged; **the path is only for passing back, no need to read it out to the user**.

When the neighborhood has more than 50 nodes, only the 50 with the most edges are returned; the last line says how many more and how to narrow down.

**This tool needs the Reading app running**: relations between pages are stored in the wiki files and can't be read while the app is closed; you'll get a sentence asking the user to open the app — don't piece together a relation map with other tools.`,
    inputSchema: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['overview', 'neighborhood'],
          description: 'What to do, required: whole-wiki overview / neighborhood subgraph around one item',
        },
        center: {
          type: 'string',
          description:
            'For neighborhood, required: what to center on — a page title, Source title, page path or Source short ID, fuzzy-matched; returns candidates when nothing matches. '
            + 'Pass back here, unchanged, the path / short ID at the end of a duplicate-name candidate line',
        },
        kind: {
          type: 'string',
          enum: ['主题', '原文', '总结页', '概念', '实体', '摘录', '主题总结'],
          description: 'neighborhood: which kind center is, optional; pass the Chinese value exactly: "主题" (Topic) / "原文" (Source) / "总结页" (source summary page) / "概念" (concept) / "实体" (entity) / "摘录" (excerpts) / "主题总结" (Topic summary). When the same name exists with different kinds, copy the kind in parentheses from the duplicate-name error',
        },
        hops: {
          type: 'number',
          description: 'neighborhood: how many hops of neighborhood, default 1, at most 2; more than 2 is rejected',
        },
        topic: {
          type: 'string',
          description: 'overview / neighborhood: limit the scope to this Topic, optional',
        },
        format: {
          type: 'string',
          enum: ['concise', 'detailed'],
          description: 'Any action: level of detail, default concise',
        },
      },
      required: ['action'],
    },
    annotations: {
      title: 'Relation map',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'get_app_context',
    summary: `Returns what the user is looking at in the app right now: which screen (\`view\`), which Topic (\`topic\`), which Source (\`book\`, with its short ID), which page (\`page\`, with kind and path), which feed item (\`feed_item\`, with its short ID), what text is selected (\`selection\`, up to 2000 characters), which tabs are open (\`open_tabs\`), the interface language (\`ui_language\`) and when this was captured (\`captured_at\`). **No parameters** and no action — just call it.

Fields the app can't be sure about are left out rather than guessed. Short IDs and paths in the result can be passed back unchanged to browse_topics (\`read_book\` / \`read_page\`) or check_feeds (\`read\`) to read the full text. When the app is not open you only get \`app_running: false\`, the capture time and a one-line note.`,
    rules: `**When to call it**: when the user says "this", "the current one", "this article", "here", "what I selected" or "what I'm reading" without saying which one, **call this first, then decide what to read** — don't guess, and don't fill in with whatever you read last. Once you have \`book\` / \`page\` / \`feed_item\`, read the text with browse_topics / check_feeds; if there is a \`selection\`, go by the selected text.

**Don't call it every turn**: call it once when the reference is unclear; within the same conversation, reuse the last result unless the user says they've moved on.

**App not open** (\`app_running: false\`): there is no current context — ask the user which Source / Topic they mean; don't search for one yourself to fill the gap.

**Mention the time**: the user may be chatting from a phone or the web, and the app's state may be hours old. When you use the result, say something like "going by X, which is open in the app"; if \`captured_at\` is long ago, point that out too so the user can correct you.`,
    inputSchema: {
      type: 'object',
      properties: {},
    },
    annotations: {
      title: 'App context',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

/** 按界面语言取源定义（两层形态）：英文给 TOOLS_EN，其余一律中文版 TOOLS */
export function toolDefSources(lang: McpUiLanguage): McpToolDef[] {
  return lang === 'en' ? TOOLS_EN : TOOLS;
}

const builtDefs = new Map<string, McpToolDefOut[]>();

/**
 * 按界面语言取发给宿主的工具清单。layout 默认 'mcp'：description = summary + 空行 + rules；
 * 'split'：description = summary（rules 用 toolRulesPrompt 放进系统提示词）。
 * 同一语言同一拼法每次返回同一个数组。
 */
export function toolDefs(lang: McpUiLanguage, opts: { layout?: ToolDefLayout } = {}): McpToolDefOut[] {
  const layout = opts.layout ?? 'mcp';
  const key = `${lang === 'en' ? 'en' : 'zh'}:${layout}`;
  let defs = builtDefs.get(key);
  if (!defs) {
    defs = toolDefSources(lang).map(({ name, summary, rules, inputSchema, annotations }) => ({
      name,
      description: layout === 'mcp' ? `${summary}\n\n${rules}` : summary,
      inputSchema,
      ...(annotations ? { annotations } : {}),
    }));
    builtDefs.set(key, defs);
  }
  return defs;
}

/** 七件的规则层按工具顺序拼成一段，每件前面一行「## 工具名」，给 split 拼法的系统提示词用 */
export function toolRulesPrompt(lang: McpUiLanguage): string {
  return toolDefSources(lang).map(tool => `## ${tool.name}\n\n${tool.rules}`).join('\n\n');
}

/** 工具名清单（分发时的白名单与错误文案用） */
export const MCP_TOOLS = TOOLS.map(tool => tool.name) as readonly string[];

/**
 * 可本地执行的工具：分发时**先探 app**，开着就转发过去，没开才在无头侧本地执行。
 * 读三件之外，edit_page 的速递 create（kind=速递）也走这条路，但它不在这张表里——edit_page 其余动作
 * 一律转发 app，按入参选路在 packages/mcp 的 dispatch 里判。速递只写 wiki 根下不进索引的 digests/，
 * 无头侧直接写文件就够（开发方案 §2.4）。
 * check_feeds 在 app 关着时退化为只读库、不拉新（返回里注明「数据截至上次拉取」）；
 * get_relation_map 在本地那一档没有降级版，直接让用户去开 app（见 packages/mcp 的 runLocally）；
 * get_app_context 在本地那一档回「app 没开、没有现场」（headlessAppContext）。
 */
export const LOCAL_MCP_TOOLS = [
  'check_feeds',
  'browse_topics',
  'get_relation_map',
  'get_app_context',
] as const;
