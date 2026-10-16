/**
 * tools/defs.ts — 工具清单的唯一来源（name / description / inputSchema）。
 *
 * 这份定义**框架无关**：MCP server（packages/mcp）、.mcpb 薄桥、将来的 DSH 插件各自用几行
 * 胶水把它导出成自家的工具清单，谁都不该另写一份。
 *
 * **一件工具的三样东西都在这里**：name / description / inputSchema 写在同一处，不再从别处
 * 取字符串拼装。description 是发给模型的提示词（什么时候用、参数怎么传、返回长什么样、和别的
 * 工具怎么衔接），六件的那几篇都长，用模板字符串整段写在 description 字段上。
 *
 * 原址是 mcpb-bridge/bridge.js 的 TOOLS；薄桥是独立打包的纯 JS 包（批 6 随 .mcpb 改造一并
 * 删除），它的副本由 `pnpm gen:mcp-defs` 从本文件派生，由 tests/mcpToolDefs.test.ts 钉死两边一致。
 *
 * 工具说明有中英两版（TOOLS / TOOLS_EN），宿主列工具时按界面语言用 `toolDefs(lang)` 取一版；
 * 两版只差 description 文字，改说明必须两版同步改。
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

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: McpToolSchema;
}

/**
 * 对外七件工具（工具面 V2，2026-09-21 封版六件；2026-10-10 信息速递加第 7 件 write_feed_digest），
 * **按 app 的 tab 切，不按数据表切**：
 *
 * - 订阅 tab：check_feeds 管内容（按分类的更新、读单篇、速递素材），manage_feeds 管源（目录 / 已关注 /
 *   关注 / 取关），write_feed_digest 写当天的信息速递
 * - 主题 tab：browse_topics 是唯一读入口（四档），manage_topics 管主题这个容器（含唯一的收录入口 move），
 *   edit_page 写页面正文
 * - 地图：get_relation_map 看关系（只看不改）
 *
 * 读三件（check_feeds / browse_topics / get_relation_map）不写数据：前两件在无头侧本地查库，
 * app 关着也能用；get_relation_map 只在 app 侧跑（页面之间的关系存在 wiki 文件里，无头侧读不到）。
 * 写三件（manage_feeds / manage_topics / edit_page）**会真实写入用户的数据**，一律转发给在跑的 app。
 * write_feed_digest 也写数据，但只写 wiki 根下不进索引的 digests/：app 开着转发给 app，没开在无头侧
 * 直接写文件（定时任务跑的时候 app 大概率没开），见 LOCAL_MCP_TOOLS。
 *
 * browse_library 与 import_article 已下架：前者由 browse_topics 取代，后者并入 manage_topics(move)；
 * 两份实现仍留在代码里供后面批次复用。search_library / read_source_context 同样只下架不删
 * （RAG 写侧已断，索引产物对新书是空的），等 RAG 恢复后重新上架。
 */
export const TOOLS: McpToolDef[] = [
  {
    name: 'check_feeds',
    description: `看用户订阅里的**内容**：哪些分类、哪些源有未看，某个分类 / 源 / 某段时间更新了什么，读某一篇的全文，以及写信息速递要用的素材。**一件工具四档**，靠传哪个参数区分。

**什么时候用**

1. 用户问「有什么更新」「今天有什么新东西」「某某源最近发了什么」「AI 那个分类有什么」时。
2. 要总结订阅里的文章时——先列清单，再逐条读全文，读完再答，不要凭一行摘要臆测内容。
3. 写当天的信息速递时——先用第 4 档拿素材，写好交给 \`write_feed_digest\`。
4. 订阅相关的查和读全在这一件里。**资料库里已收录的原文用 browse_topics**；源本身的关注 / 取消关注 / 内置目录用 manage_feeds。

「分类」是用户给订阅源分的组（如「AI科技」「投资」），和研究主题不是一回事；没分组的源算「未分类」。

**四档怎么调**

- **第 1 档 · 不传参** = 更新概览：按分类列源（分类按用户排的顺序，末尾「未分类」），每个源给未看几条、今天新增几条、拉取失败的原因；末尾给源总数、未看总数、数据截至时间。站点、拉取间隔、是否暂停这些管理信息不在这里，去 manage_feeds。
- **第 2 档 · 传 \`category\` / \`feed\` / \`period\` / \`query\` 任一**（可叠加）= 条目清单：按发布时间倒序，每条给条目短 ID、标题、来源、分类、发布时间、一行摘要、状态（已收录的带主题名）；详细模式再加原文链接。默认 30 条，超出时尾行会说还有多少条、怎么缩小范围。
- **第 3 档 · 传 \`item\`** = 读这一篇：标题、来源、发布时间、链接、正文。正文优先用库里的全文，没有就让 app 现抓一次；抓不到会给摘要并注明。正文超长按 \`max_chars\` 截断，尾行给下一段 \`offset\`，把它原样填回 \`offset\` 接着读。默认读完标已看；传 \`mark_seen: false\` 只读不改状态。
- **第 4 档 · 传 \`digest: true\`** = 信息速递的素材（与其它参数互斥，传了会注明忽略）：这次速递覆盖的到达时间窗口、窗口内全部条目按分类分组（每条短 ID、标题、来源、发布时间、≤1500 字摘录）、用户的「主题介绍」全文、上一份速递的今日总结与各节第一句（别连着两天说同一件事）、今天的速递是否已存在 / 是否被用户编辑过、写作规则 \`rules\`。**这一档不改任何条目的状态。** 最多 80 条，超出按到达时间取最新的并注明。

**默认行为**

- 用户问「有什么更新」默认就是**未看**，不要自作主张加时间窗；用户问「今天」才传 \`period=today\`。
- \`status\` 默认 \`unseen\`；传了 \`period\` 没传 \`status\` 时会自动放宽成 \`all\`——按时间回看本来就该看到已读的。
- **列清单不改状态，读全文才标已看**，与 app 里的未看蓝点是同一个口径。所以别为了「看看有什么」把几十条挨个读一遍。写速递时细看某一篇要传 \`mark_seen: false\`。
- app 在运行时第 1、2、4 档会先拉一遍到期的源（限时 10 秒）再返回；app 没开就直接读库，返回里会注明「数据截至上次拉取」。

**报错时怎么办**

- \`category\` / \`feed\` 不命中：返回里列了相近的名字，**照着问用户是哪一个，不要自己挑一个接着做**。
- \`item\` 不存在：条目可能已归档，用 \`status=all\` 重新列一次。
- \`period\` 格式不对：返回里列了接受的写法，照着改。

**接下来**：要把某几条收进主题，记下第 2 档给的条目短 ID，交给 \`manage_topics\` 的 \`move\` 动作，不用重新读一遍。`,
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description: '第 2 档：只看这个分类下的源，按分类名模糊匹配；没分组的源传「未分类」。不命中会返回候选',
        },
        feed: {
          type: 'string',
          description: '第 2 档：只看这个来源，按来源名模糊匹配；不命中会返回最接近的候选',
        },
        period: {
          type: 'string',
          description:
            '第 2 档：时间窗，按**发布时间**与本机时区的自然日算。'
            + '可传 today / yesterday / week / 7d 这类预设，或 YYYY-MM-DD..YYYY-MM-DD 区间',
        },
        status: {
          type: 'string',
          enum: ['unseen', 'seen', 'saved', 'all'],
          description:
            '条目状态筛选，默认 unseen（未看）；all 含已归档。'
            + '传了 period 而没传本参数时自动按 all 处理',
        },
        query: {
          type: 'string',
          description: '第 2 档：关键词，搜标题与摘要；别把几百条拉回来自己筛',
        },
        item: {
          type: 'string',
          description: '第 3 档：条目短 ID，原样抄自第 2 / 4 档的清单；传了它就是读这一篇的全文',
        },
        mark_seen: {
          type: 'boolean',
          description: '第 3 档：读完是否标已看，默认 true；写速递时细看某一篇传 false，不替用户改状态',
        },
        offset: {
          type: 'number',
          description: '第 3 档的字符偏移，可选，默认 0；接着读就填上一次返回的 next_offset',
        },
        max_chars: {
          type: 'number',
          description: '第 3 档单次返回的正文字符数上限，可选',
        },
        digest: {
          type: 'boolean',
          description: '第 4 档：传 true 拿今天信息速递的素材（窗口内条目按分类分组 + 主题介绍 + 上一份提要 + 写作规则），不改任何条目状态',
        },
        format: {
          type: 'string',
          enum: ['concise', 'detailed'],
          description: '返回详略，默认 concise；要拿原文链接这类附加字段再传 detailed',
        },
      },
    },
  },
  {
    name: 'manage_feeds',
    description: `管用户订阅的**源**：看内置精选目录、看已关注的源、关注一个源、取消关注。订阅里有什么更新、某一篇讲了什么去 \`check_feeds\`。

**四个动作**，\`action\` 必传，不靠参数组合隐式判断：

- **\`directory\`** = 看内置精选目录（128 个源）。不传 \`query\` 按分类分组全列，每个源给名字和一句简介，已关注的打标记；传 \`query\` 在目录里筛。用户问「有什么源可以关注」「有没有讲投资的源」走这一档。
- **\`list\`** = 看**已关注**的源：名字、站点、来源类型、拉取间隔、是否暂停、上次拉取时间、失败原因。\`origin\` 可筛 \`builtin\`（来自内置目录）或 \`custom\`（用户自己贴链接加的），不传给全部。用户问「我自己导入的源有哪些」走这里，不要去 \`check_feeds\`。
- **\`follow\`** = 关注一个源，**会真实写入数据**。\`target\` 可以是目录里的源名、站点首页链接、RSS 直链，或 \`rsshub://\` 路由，工具自己分辨。给站点链接时会走发现流程（直链 → 网页里声明的地址 → 常见路径）；**发现多个候选时会把候选列出来，要问用户选哪一个，不要自作主张**。已经关注过的会直接告诉你「已关注，叫 X」，不会重复添加。成功后返回里会说明**首次拉到的历史文章按已看处理、不算更新**——别紧接着说「订阅成功但没有更新」。
- **\`unfollow\`** = 取消关注，\`feed\` 按来源名模糊匹配，**会真实写入数据**。沿用 app 的口径：删源连带删掉它的条目，但**已经收录进主题的资料不动**。**删之前必须先跟用户确认**，得到确认再调；返回里会说删了几条条目、保留了几份已收录的资料。

**报错时怎么办**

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
  },
  {
    name: 'write_feed_digest',
    description: `把今天的**信息速递**写进用户的 Reading（wiki 根下 \`digests/YYYY-MM-DD.md\`），**会真实写入数据**。用户在 app 的「订阅 › 动态」里看。

**什么时候用**：每天的定时任务里，先调 \`check_feeds\`（\`digest: true\`）拿素材、照它给的 \`rules\` 写好，再调这一件写入。不是速递就别用它——写主题页用 \`edit_page\`。

**入参**

- \`markdown\`（必传）：速递正文，**不含一级标题、不含页头**（标题与页头由 app 和工具生成）。
- \`date\`（可选）：YYYY-MM-DD，默认本机今天。同一天再写一次会覆盖没被用户改过的旧稿。

**正文怎么写**（不符合会被拒绝、一个字都不写，报错会逐条指出第几行、哪一段、哪个角标、候选是什么，照着改完整篇再传）

1. 开头一段**今日总结**，然后按分类分节：二级标题只能是**分类名原文**（素材里 groups 的 category），外加两个固定节「值得留意」「其余」；不用三级标题，同一个分类只写一节。
2. 今日总结、分类节、值得留意的**每一段 / 每一条列表项都至少带一个出处角标** \`[[feed:短ID]]\`，短 ID 照抄素材里的 item（8 位），只能引用这次素材列出的条目；工具会把它补成完整 id。
3. 「其余」节只写一段话、不用列表，把没展开的条目一句带过，角标可有可无。
4. 「值得留意」最多 3 条，每条在句末用全角括号写**且只写一个**理由：\`（多个源都在说）\`、\`（与 [[研究主题]] 相邻）\`、\`（知识库里还没有）\`。
5. 提到用户的研究主题写成 \`[[主题名]]\`，主题名照素材里的 topic_intro 写；**别的双方括号链接一律不要**。
6. 和用户某篇主题总结说法相反时写「与《总结名》说法不同」，总结名要真有其篇（拿不准先用 browse_topics 查），工具会把它补成链接；不确定就别写。
7. 全文可见字数不超过 500（角标与 Markdown 记号不算）。
8. 素材显示窗口里没有条目时，正文只写一句「今天没有新的动态」。

**用户编辑过就停**：用户在 app 里改过这一天的速递，工具会拒绝覆盖——这时不要再写，如实告诉用户今天的速递他已经改过了。

**返回**：写入的日期、这份速递覆盖的到达时间窗口、是否覆盖了同一天的旧稿；告诉用户「打开 Reading 的 订阅 › 动态 就能看到」。

**Reading app 没开也能写**：会直接写进本地的 wiki 目录，下次打开 app 就显示。用户从没在 Reading 里选过 wiki 目录时会报错，照报错让用户先去选。`,
    inputSchema: {
      type: 'object',
      properties: {
        markdown: {
          type: 'string',
          description: '速递正文：不含一级标题与页头；每段带 [[feed:短ID]] 角标，写法见工具说明',
        },
        date: {
          type: 'string',
          description: '速递日期 YYYY-MM-DD，可选，默认本机今天',
        },
      },
      required: ['markdown'],
    },
  },
  {
    name: 'browse_topics',
    description: `逛用户的知识库：主题、主题里的资料与页面、关键词搜索、读正文。这是主题这一侧的**唯一读入口**，**一件工具四档**，靠传哪个参数区分，参数之间不重叠。

**四档怎么调**

- **第 1 档 · 不传参** = 主题总览：主题按状态分组（研究中 / 待研究 / 阶段完成），每个主题带资料数、页面数、最近更新时间；另给未归类几份、全库资料总数。**只想看某个状态的主题传 \`status\`**（待研究 / 研究中 / 阶段完成），不传就按状态分组全给。
- **第 2 档 · 传 \`topic\`** = 主题详情，输出分**两层**：「以主题为中心」列属于这个主题的主题总结 / 概念页 / 实体页（主题本身是个容器，**没有正文**）；「以原文为中心」逐份列资料，每份下面挂它的总结页 / 摘录，以及正文引用了它的概念页 / 实体页，没有就写「尚无页面」。传 \`topic: "未归类"\` 列还没归类的资料。**原文、主题总结、概念、实体都只属于一个主题**；概念 / 实体和原文之间只有引用；别的主题正文里引用到它不算归属，不会在那个主题下列出。
- **第 3 档 · 传 \`query\`** = 关键词搜索，可加 \`topic\` 限主题、\`kind\` 限类型。每个命中给标题、所在位置、短 ID、命中次数和最多三段带上下文的片段；**原文的片段带字符偏移**，接着读正文时把它填进 \`offset\` 直接跳到那一段，不用从头读。
- **第 4 档 · 传 \`book\` 或 \`page\`** = 读正文。\`book\` 读一份资料（标题、所属主题、格式、总字数、正文片段；超长按 \`max_chars\` 截断，尾行给下一段 \`offset\`）；\`page\` 读一张页面（页头 + 正文原样）。正文里的自定义模块（交互组件，源码很长）读出来是一行占位 \`[reading-module m1: 标题 (react, code omitted)]\`，代码不给；搜索也不搜模块源码。**模块另有两种读法**：\`page\` + \`module: "m1"\` 读这个模块的标题、格式、排版、宽度、完整源码（超长同样按 \`offset\` 分页）、state 与 texts；\`module: "guide"\`（不用传别的）读模块写作规范，写新模块或改模块前先读它。

主题名、页面标题、资料标题一律**模糊匹配**；不命中时返回里会列出最接近的候选，照着问用户，不要自己挑一个接着做。**重名怎么办**（与 get_relation_map、edit_page 同一套规则）：只命中一个就直接用；同名但类型不同时会报错列出「标题（类型）」，把 \`kind\` 传成括号里的类型再调一次；同名且同类型时会逐个列出所属与关联的页面（没有关联的列修改时间和正文第一句），每行末尾带一个路径（原文是短 ID）——让用户按所属和关联选，再把选中项的路径原样填回，**路径只用于回传，不必念给用户**。\`page\` 也直接认页面路径。同时传了互斥参数（比如 \`topic\` 和 \`book\`）时按更具体的那一档执行，返回里会注明忽略了谁。

**搜索档的规矩**：字面子串匹配，中英文同一套，**不做语义检索**。空格分隔的多个词要**都**命中，引号括起来按整句匹配。想不到准确的词时换几个同义词多搜几次，比一次搜个大词管用。\`kind\` 可选 主题 / 原文 / 总结页 / 概念 / 实体 / 摘录 / 主题总结：\`主题\` 搜的是主题名与摘要（主题没有正文），回答「有没有讲投资的主题」这类问题；其余搜正文。不传 \`kind\` 就全搜，按类型分组返回。默认 20 个命中，超出时尾行会说怎么缩小范围；零命中时换个说法再搜一次，别直接回「没有」。\`query\` 少于 2 个字符会被拒绝。

**该走哪一档**

- 用户已经指定了主题 → 传 \`topic\` 看详情，不要去搜。
- 不知道东西在哪 → 传 \`query\` 搜。
- 订阅里的更新不在这里，去 \`check_feeds\`。
- **改页面之前先用 \`page\` 读一遍**：\`edit_page\` 的精确替换要拿原文片段。\`format: "detailed"\` 会把每段行尾的块 id \`^xxxx\` 一并返回，写带出处角标的引用段落要用它。
- 写概念页 / 实体页之前先用 \`query\` + \`kind=概念\` / \`kind=实体\` 查一次重。
- \`page\` 指到主题文件会被拒绝：主题没有正文，改用 \`topic\` 看详情。
- 状态是「转写中」的资料读不到正文，如实告诉用户稍后再试，不要编内容。`,
    inputSchema: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description:
            '第 2 档：看这个主题的详情，按主题名模糊匹配，特殊值 "未归类" 列还没归类的资料；'
            + '与 query 同传时用来把搜索限定在这个主题里',
        },
        status: {
          type: 'string',
          enum: ['待研究', '研究中', '阶段完成'],
          description: '第 1 档：只回这一组状态的主题，可选；不传按状态分组返回全部',
        },
        query: {
          type: 'string',
          description:
            '第 3 档：关键词，字面子串匹配。空格分隔多词表示都要命中，引号括起按整句匹配；至少 2 个字符',
        },
        kind: {
          type: 'string',
          enum: ['主题', '原文', '总结页', '概念', '实体', '摘录', '主题总结'],
          description:
            '类型限定，可选。第 3 档：把搜索限定在这一类东西上，不传就全搜并按类型分组返回；'
            + '第 4 档读 page 时：同名页面里只认这一类（重名报错里括号中的类型原样填这里）',
        },
        book: {
          type: 'string',
          description: '第 4 档：读这份资料的正文，按标题模糊匹配或传短 ID',
        },
        page: {
          type: 'string',
          description:
            '第 4 档：读这张页面的页头与正文，按标题模糊匹配，也认页面路径（重名候选行末给的那个，原样填回）；'
            + '同名不同类型时配合 kind 限定。改页面前先用它读一遍。指到主题文件会被拒绝',
        },
        module: {
          type: 'string',
          description:
            '可选。"guide" = 读自定义模块写作规范（不用传别的参数）；"m1" 这类占位 id 配合 page = 读这个模块的完整源码与属性',
        },
        offset: {
          type: 'number',
          description: '第 4 档的字符偏移，可选，默认 0；接着读就填上一次返回的 next_offset',
        },
        max_chars: {
          type: 'number',
          description: '第 4 档单次返回的正文字符数上限，可选',
        },
        format: {
          type: 'string',
          enum: ['concise', 'detailed'],
          description:
            '返回详略，默认 concise；detailed 会给每张页面一句摘要，读页面时还会带上段尾的块 id',
        },
      },
    },
  },
  {
    name: 'manage_topics',
    description: `管**主题**这个容器：新建 / 改名 / 改状态 / 删除 / 把东西收进主题。**会真实写入用户的数据。** 页面正文的写作归 \`edit_page\`，看主题归 \`browse_topics\`。

**五个动作**，\`action\` 必传：

- **\`create\`** = 新建主题。\`name\` 和 \`intro\` 必传，\`intro\` 是一到三句简介（研究什么问题、关注什么、不关注什么），会记进 wiki 根的「主题介绍」文档，用户没说就先问或按对话拟一句给用户确认；\`status\` 可选（默认「待研究」）；可以同时传 \`items\` 一次调用把一批东西收进去，不用建完再挪。
- **\`rename\`** = 改名，传 \`topic\` + \`new_name\`。主题名就是它的身份，改名会级联改掉别的页面里指向它的链接与归属，一次提交；返回里会说改了几处。重名会被拒绝。
- **\`set_status\`** = 改状态，\`status\` 三选一：待研究 / 研究中 / 阶段完成。
- **\`delete\`** = 删主题。**先跟用户确认再调。** 沿用 app 的口径：删掉主题本身和属于它的主题总结 / 概念页 / 实体页，**里面的原文不删**——全部退回未归类；要把这一点告诉用户，别让他以为资料一起没了。返回里给影响面：删了几篇页面、几份原文回了未归类。
- **\`move\`** = 把东西放进某个主题，这是**唯一的收录入口**：订阅条目、网页链接、本机文件、已经在库的原文、主题总结 / 概念页 / 实体页，全都用它，没有别的导入工具。**原文、主题总结、概念、实体都只能属于一个主题**：move 是「挪」，放进新主题会自动从原主题移出；别的主题想用它，在正文里引用即可，引用不算归属。

**\`move\` 细则**

- \`items\` 是一个数组，可以混着传：订阅条目短 ID（抄自 \`check_feeds\`）、链接、本机文件路径、原文短 ID、主题总结 / 概念页 / 实体页标题，工具按形状分辨。
- \`topic\` 只传**一个**目标主题名（传多个会被拒绝），或字面值「未归类」（把原文挪出主题就传它；主题总结 / 概念 / 实体一定属于某个主题，不能挪到未归类，不要了用 \`edit_page\` 的 \`delete\`）。**目标主题不存在时不会自动新建**：返回里会给相近的候选，先问用户；确认要新建再带 \`new_topic: true\` 和 \`intro\`（新主题的简介）重调一次。别为了省一次往返直接建，那会建出一堆近似主题。
- 逐条执行，允许部分失败、不整批回滚。返回每条一行：输入、结果、标题、短 ID、现在在哪个主题。结果有五种：已导入 / 已存在（只改了归属）/ 转写中 / 后台处理中 / 失败（附原因）。末尾给一行「这个主题现在有几份原文」。
- 链接已经导过的不会重复导，会认出旧的那份只改归属并说明。视频、播客返回「转写中」时告诉用户稍后用 \`browse_topics\` 看结果，不要原地等。
- 挪一份原文会自动带走挂在它上面的总结页 / 摘录（不动任何文件），返回里写「连同 N 张原文页面」；引用它的概念页 / 实体页不跟着走。挪主题总结 / 概念页 / 实体页只改它的归属（从原主题换到目标主题）。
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
  },
  {
    name: 'edit_page',
    description: `写页面的正文与页头：新建 / 精确替换 / 追加 / 整页重写 / 改页头 / 删除 / 改一个模块。**会真实写入用户的数据**，每次调用都会落盘并提交。主题这个容器归 \`manage_topics\`，读页面归 \`browse_topics\`。

能写四种页面：**主题总结** / **概念页** / **实体页**（都只属于一个主题，和原文之间只有正文引用）、**总结页**（一份原文一张）。**摘录页只读**——它是阅读器生成的，每段带块 id 和位置角标，改坏了跨页引用就断；用户要改摘录，如实拒绝并解释。**主题文件没有正文**，主题的状态和改名走 \`manage_topics\`。

**七个动作**，\`action\` 必传：

- **\`edit\`** = 精确替换，**默认就用它**：传 \`page\`、\`old_text\`（要被换掉的原文片段，必须在这一页里唯一命中）、\`new_text\`。改一句只花一句的 token，改错也只错一处。
- **\`create\`** = 建页：\`kind\` 选 主题总结 / 总结页 / 概念页 / 实体页，\`body\` 是正文。主题总结 / 概念页 / 实体页再传 \`topic\`（一个主题）+ \`title\`；概念页 / 实体页可选传 \`books\`，会在正文开头写一行对这些原文的引用；总结页传 \`book\`（标题自动用原文的标题）。
- **\`append\`** = 在页尾追加一段 \`body\`。
- **\`replace\`** = 整页重写正文。**只在「这页的内容被新素材整体推翻」时用**；不许拿它顺手重排、重写没有变化的段落，那会在 app 里制造满屏无意义的审查批注。调用之前先告诉用户这会整页覆盖。
- **\`set_meta\`** = 只改页头不碰正文：关系数组、主题总结 / 概念页 / 实体页属于哪个主题（\`topic\`）。**这三类都只能属于一个主题**：\`topic\` 或 \`relations.parent\` 只给一个主题名，给多个或清空都会被拒绝。概念页 / 实体页不挂原文，要关联原文就在正文里引用。
- **\`delete\`** = 删掉这一张页。**先跟用户确认再调。** 只删这一张、不级联，别的页里指向它的链接会变悬空，返回里会列出受影响的页面。
- **\`edit_module\`** = 只改一个自定义模块：传 \`page\`、\`module\`（占位里的 id，如 \`m1\`），以及要改的 \`code\` / \`module_format\` / \`title\` / \`layout\` / \`width\`；页面其余部分不动，用户改过的文字与状态默认保留（\`reset_texts\` / \`reset_state\` 清空）。

**硬规矩**（违反会被拒绝写盘，返回里说清下一步）

- **改之前先用 \`browse_topics(page=…)\` 读一遍**：\`edit\` 要原文片段，凭印象写 \`old_text\` 必然不命中。未命中或命中多次时返回会给命中次数，读完全文再试。
- **页头不许手写**：\`body\` 里出现 \`---\` 页头直接拒绝。状态、归属、关联资料、关系一律走参数，由本地序列化。
- **段尾的块 id \`^xxxx\` 原样保留**：跨页引用和出处角标全靠它。\`edit\` 只替换文字部分，工具会校验替换前后的块 id 集合，少了就拒绝并指出少了哪一个。
- \`[[标题]]\` 链接必须指向已经存在的页，否则拒绝并给最接近的候选；页面标题全库唯一。
- 引用原文写 \`[[book:b_xxxxxx]]\`，ID 照抄 browse_topics 给的原文短 ID，写盘前工具会换成完整 ID；短 ID 对不上任何原文就拒绝。
- **模块占位行原样保留**：读出来的 \`[reading-module m1: …]\` 一行代表一个自定义模块，改别的文字时把它原样留着（\`old_text\` / \`new_text\` 里可以带它），模块就一个字节不变；**删掉占位行 = 删掉该模块**，只用 \`edit\` 删。\`replace\` 丢了占位会被拒绝；\`append\` / \`create\` 里不能写占位。
- **写新模块或改模块前先 \`browse_topics(module="guide")\` 读规范**；读已有模块的代码用 \`browse_topics(page, module="m1")\`；只改一个模块用 \`edit_module\`。新模块写成完整的 \`reading-module\` 代码块；写入前会自动编译检查，不过会带行列拒绝。
- 总结页 / 概念页已经存在时 \`create\` 会被拒绝：改用 \`edit\` 或 \`append\` 补充。不做隐式合并。

**重名怎么办**（与 browse_topics、get_relation_map 同一套规则）：只命中一个就直接用；同名但类型不同时会报错列出「标题（类型）」，把 \`kind\` 传成括号里的类型再调一次；同名且同类型时会逐个列出所属与关联的页面（没有关联的列修改时间和正文第一句），每行末尾带一个路径（原文是短 ID）——让用户按所属和关联选，再把选中项的路径原样填回，**路径只用于回传，不必念给用户**。\`page\`、\`topic\`、\`relations\` 里的页面名都认页面路径；\`kind\` 在 \`create\` 以外的动作里就是这个类型限定。

**写之前**：写概念页 / 实体页前先用 \`browse_topics(query, kind=概念/实体)\` 查重。一篇原文只提炼一个核心问题；总结页写一次即定稿；用户撤销过的改写不要原样再写一遍。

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
          enum: ['主题总结', '总结页', '概念页', '实体页'],
          description:
            'create 用，必传：要建哪一种页。摘录页只读，不能建也不能改。'
            + '其他动作里可选：同名页面里只认这一类（重名报错里括号中的类型原样填这里）',
        },
        title: {
          type: 'string',
          description: 'create 主题总结 / 概念页 / 实体页时必传：页面标题，全库唯一；总结页不用传，自动用原文标题。edit_module 时是模块的新标题',
        },
        topic: {
          type: 'string',
          description: 'create 主题总结 / 概念页 / 实体页时必传，set_meta 改它们的归属时可传：一个主题名（这三类都只属于一个主题），模糊匹配',
        },
        book: {
          type: 'string',
          description: 'create 总结页时必传：这张总结页挂在哪份原文上，按标题模糊匹配或传短 ID',
        },
        books: {
          type: 'array',
          items: { type: 'string' },
          description:
            'create 概念页 / 实体页时可选：要引用的原文，写成正文开头的一行引用（不算归属）',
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
            parent: { type: 'array', items: { type: 'string' }, description: '上级页面；主题总结 / 概念页 / 实体页的 parent 就是它属于的主题，只能给一个' },
            children: { type: 'array', items: { type: 'string' }, description: '下级页面' },
            related: { type: 'array', items: { type: 'string' }, description: '相关页面' },
            depends_on: { type: 'array', items: { type: 'string' }, description: '依赖的页面' },
            conflicts_with: { type: 'array', items: { type: 'string' }, description: '与之冲突的页面' },
          },
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'get_relation_map',
    description: `看用户知识库里的**关系网**：整库概览，或者以某一页 / 某份资料为中心取 N 跳邻域。只看不改——**改关系去 \`edit_page\` 的 \`set_meta\`**。

节点是页面和原文；边有七种：父子、相关、依赖、冲突、正文里的 \`[[链接]]\`、页面挂在原文上、主题收录资料。边的方向：父子从父指向子；页面挂原文从摘录指向原文；主题收录资料从主题指向原文；正文链接从引用方指向被引用方。

**两档怎么调**

- **第 1 档 · 不传 \`center\`** = 概览：节点数按类型分、边数按种类分、**枢纽前十**（边最多的节点）、**冲突边清单**。不返回全量边表。加 \`topic\` 可以把范围限到一个主题（该主题的原文、挂在这些原文上的总结页 / 摘录、属于该主题的主题总结 / 概念 / 实体，以及它们之间的边）。用户问「我的知识库大概是什么结构」「有没有互相冲突的说法」都走这一档。
- **第 2 档 · 传 \`center\`** = 邻域子图：\`center\` 是页面标题、资料标题、页面路径或资料短 ID（\`b_xxxxxx\`，browse_topics 给的那个），模糊匹配，不命中会给候选；可加 \`kind\` 限定类型。\`hops\` 默认 1、**最多 2**——一跳是直接相关，两跳是相关的相关，再往外在小库里就等于整库、在大库里会撑爆上下文；传超过 2 会被拒绝。返回节点列表（带类型和短 ID）与按种类分组的边，每条边用一句人话写出来。

用户说「围绕 X 梳理一下相关内容」就是 \`center=X\` + \`hops=2\`，**拿到子图之后由你自己整理成文，工具不做归纳**。

**重名怎么办**（与 browse_topics、edit_page 同一套规则）：只命中一个就直接用；同名但类型不同时会报错列出「标题（类型）」，把 \`kind\` 传成括号里的类型再调一次；同名且同类型时会逐个列出所属与关联的页面（没有关联的列修改时间和正文第一句），每行末尾带一个路径（原文是短 ID）——让用户按所属和关联选，再把选中项的路径原样填回，**路径只用于回传，不必念给用户**。

邻域超过 50 个节点时只返回边最多的 50 个，尾行会说还有多少、怎么缩小范围。

**这件工具要 Reading app 在运行**：页面之间的关系存在 wiki 文件里，app 关着读不到，会如实回一句让用户打开 app，别改用别的工具凑一张关系图。`,
    inputSchema: {
      type: 'object',
      properties: {
        center: {
          type: 'string',
          description:
            '第 2 档：以谁为中心，页面标题、资料标题、页面路径或资料短 ID，模糊匹配；不命中会返回候选。'
            + '重名候选行末给的路径 / 短 ID 原样填回这里',
        },
        kind: {
          type: 'string',
          enum: ['主题', '原文', '总结页', '概念', '实体', '摘录', '主题总结'],
          description: '第 2 档：限定 center 是哪一类，可选；同名不同类型时把重名报错里括号中的类型原样填这里',
        },
        hops: {
          type: 'number',
          description: '第 2 档：取几跳邻域，默认 1，最多 2；超过 2 会被拒绝',
        },
        topic: {
          type: 'string',
          description: '把范围限定在这个主题里，可选；两档都能用',
        },
        format: {
          type: 'string',
          enum: ['concise', 'detailed'],
          description: '返回详略，默认 concise',
        },
      },
    },
  },
];

/**
 * 英文版工具清单（界面语言为英文时发给模型）：与 TOOLS 同样七件、同名、同 inputSchema 结构
 * （type / required / enum 值 / 默认值完全一致），只有 description 是英文。
 *
 * 枚举值、参数名、工具名和中文数据值（主题状态、「未归类」「未分类」、「主题介绍」、kind 的取值等）
 * 原样保留，并配一句英文解释提醒照原值传——写成英文会被当成不命中或静默落到默认值。
 * **改说明必须中英两版同步改**，tests/mcpToolDefs.test.ts 守住两版结构一致。
 */
export const TOOLS_EN: McpToolDef[] = [
  {
    name: 'check_feeds',
    description: `Look at the **content** of the user's subscriptions: which categories and feeds have unseen items, what a category / feed / time range has published, the full text of a single item, and the material for writing the Briefing. **One tool, four modes**, selected by which parameter you pass.

**When to use**

1. When the user asks "anything new?", "what's new today?", "what has feed X posted lately?", "what's in the AI category?".
2. When summarizing articles from the subscriptions — list them first, then read each one in full, and answer only after reading; never guess the content from a one-line summary.
3. When writing today's Briefing — get the material with mode 4, write it, then hand it to \`write_feed_digest\`.
4. All querying and reading of subscriptions happens in this one tool. **For Sources already saved in the library, use browse_topics**; for following / unfollowing feeds and the built-in directory, use manage_feeds.

A "category" is a folder the user puts feeds into (shown as Folders in the app, e.g. "Tech", "Investing"); it is not the same thing as a research Topic. Feeds without a group belong to \`"未分类"\` (Uncategorized — a literal value, pass it exactly as written).

**The four modes**

- **Mode 1 · no parameters** = update overview: feeds listed by category (in the user's order, with "未分类" (Uncategorized) last); for each feed, how many items are unseen, how many arrived today, and why fetching failed if it did; at the end, the total number of feeds, total unseen, and how fresh the data is. Management details such as site, fetch interval or paused state are not here — use manage_feeds.
- **Mode 2 · pass any of \`category\` / \`feed\` / \`period\` / \`query\`** (they combine) = item list: newest first by publish time; each item has its short ID, title, feed, category, publish time, a one-line summary and status (saved items show their Topic name); detailed mode adds the original link. 30 items by default; when there are more, the last line says how many more and how to narrow down.
- **Mode 3 · pass \`item\`** = read this item: title, feed, publish time, link, full text. The full text in the library is preferred; if there is none the app fetches it once on the spot; if that fails you get the summary with a note. Long text is cut at \`max_chars\` and the last line gives the next \`offset\` — pass it back unchanged as \`offset\` to keep reading. By default reading marks the item as seen; pass \`mark_seen: false\` to read without changing its status.
- **Mode 4 · pass \`digest: true\`** = material for the Briefing (exclusive with all other parameters; any you pass are noted as ignored): the arrival-time window this Briefing covers, every item in the window grouped by category (short ID, title, feed, publish time, an excerpt of up to 1500 characters each), the full text of the user's "主题介绍" (Topic intros) document, the previous Briefing's summary and the first sentence of each of its sections (don't say the same thing two days in a row), whether today's Briefing already exists / has been edited by the user, and the writing rules \`rules\`. **This mode does not change the status of any item.** At most 80 items; beyond that the latest by arrival time are kept, with a note.

**Defaults**

- When the user asks "anything new?", that means **unseen** — don't add a time window on your own; pass \`period=today\` only when the user says "today".
- \`status\` defaults to \`unseen\`; if you pass \`period\` without \`status\` it widens to \`all\` automatically — looking back by time should include items already read.
- **Listing does not change status; only reading the full text marks an item as seen**, the same rule as the blue unseen dots in the app. So don't read dozens of items one by one just to "see what's there". When looking closely at an item while writing the Briefing, pass \`mark_seen: false\`.
- While the app is running, modes 1, 2 and 4 first fetch feeds that are due (10-second limit) before returning; if the app is not open the library is read directly, and the result notes that the data is as of the last fetch.

**When there is an error**

- \`category\` / \`feed\` doesn't match: the result lists similar names — **ask the user which one they mean; don't pick one yourself and carry on**.
- \`item\` doesn't exist: the item may have been archived; list again with \`status=all\`.
- \`period\` has the wrong format: the result lists the accepted forms; fix it accordingly.

**Next step**: to save some items into a Topic, keep the item short IDs from mode 2 and hand them to the \`move\` action of \`manage_topics\` — no need to read them again.`,
    inputSchema: {
      type: 'object',
      properties: {
        category: {
          type: 'string',
          description: 'Mode 2: only feeds in this category, fuzzy-matched by category name; for feeds without a group pass the literal "未分类" (Uncategorized). Returns candidates when nothing matches',
        },
        feed: {
          type: 'string',
          description: 'Mode 2: only this feed, fuzzy-matched by feed name; returns the closest candidates when nothing matches',
        },
        period: {
          type: 'string',
          description:
            'Mode 2: time window, by **publish time** in calendar days of the local time zone. '
            + 'Accepts presets like today / yesterday / week / 7d, or a YYYY-MM-DD..YYYY-MM-DD range',
        },
        status: {
          type: 'string',
          enum: ['unseen', 'seen', 'saved', 'all'],
          description:
            'Filter by item status, default unseen; all includes archived items. '
            + 'If period is passed without this parameter, all is used automatically',
        },
        query: {
          type: 'string',
          description: 'Mode 2: keywords, searched in titles and summaries; don\'t pull back hundreds of items to filter yourself',
        },
        item: {
          type: 'string',
          description: 'Mode 3: item short ID, copied exactly from the list in mode 2 / 4; passing it reads the full text of that item',
        },
        mark_seen: {
          type: 'boolean',
          description: 'Mode 3: whether reading marks the item as seen, default true; pass false when looking closely at an item while writing the Briefing, so the user\'s status is left alone',
        },
        offset: {
          type: 'number',
          description: 'Mode 3 character offset, optional, default 0; to keep reading pass the next_offset from the previous result',
        },
        max_chars: {
          type: 'number',
          description: 'Mode 3: maximum number of text characters returned per call, optional',
        },
        digest: {
          type: 'boolean',
          description: 'Mode 4: pass true to get the material for today\'s Briefing (items in the window grouped by category + Topic intros + previous outline + writing rules); changes no item status',
        },
        format: {
          type: 'string',
          enum: ['concise', 'detailed'],
          description: 'Level of detail, default concise; pass detailed for extra fields such as the original link',
        },
      },
    },
  },
  {
    name: 'manage_feeds',
    description: `Manage the **feeds** the user subscribes to: browse the built-in curated directory, see followed feeds, follow a feed, unfollow. For what's new in the subscriptions or what an item says, use \`check_feeds\`.

**Four actions**; \`action\` is required — nothing is inferred from combinations of parameters:

- **\`directory\`** = browse the built-in curated directory (128 feeds). Without \`query\`, the whole directory grouped by category, each feed with its name and a one-line blurb, followed feeds marked; with \`query\`, filter the directory. Use this when the user asks "what feeds can I follow?" or "is there a feed about investing?".
- **\`list\`** = see the feeds already **followed**: name, site, feed type, fetch interval, paused or not, last fetch time, failure reason. \`origin\` filters to \`builtin\` (from the built-in directory) or \`custom\` (added by the user from a link); omit it for all. Use this when the user asks "which feeds did I add myself?" — not \`check_feeds\`.
- **\`follow\`** = follow a feed; **this really writes data**. \`target\` may be a feed name from the directory, a site's homepage link, a direct RSS link, or an \`rsshub://\` route — the tool works out which. A site link goes through discovery (direct link → address declared in the page → common paths); **when several candidates are found they are listed — ask the user which one; don't decide on your own**. If the feed is already followed you are told "already followed, named X" and nothing is added twice. On success the result explains that **historical articles from the first fetch are treated as seen and don't count as updates** — so don't follow up with "subscribed, but there are no updates".
- **\`unfollow\`** = unfollow; \`feed\` is fuzzy-matched by feed name; **this really writes data**. Same rule as in the app: deleting a feed also deletes its items, but **material already saved into Topics is kept**. **You must confirm with the user before deleting**, and call only after they confirm; the result says how many items were deleted and how many saved Sources were kept.

**When there is an error**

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
  },
  {
    name: 'write_feed_digest',
    description: `Write today's **Briefing** into the user's Reading (\`digests/YYYY-MM-DD.md\` under the wiki root); **this really writes data**. The user reads it in the app under "Feeds › Updates".

**When to use**: in the daily scheduled task — first call \`check_feeds\` (\`digest: true\`) for the material, write it following the \`rules\` it gives, then call this tool to save it. Don't use it for anything that isn't a Briefing — Topic pages are written with \`edit_page\`.

**Parameters**

- \`markdown\` (required): the Briefing body, **without a level-1 heading and without frontmatter** (the title and frontmatter are generated by the app and the tool).
- \`date\` (optional): YYYY-MM-DD, default is today on this machine. Writing the same day again overwrites the previous draft if the user hasn't edited it.

**How to write the body** (anything that breaks these rules is rejected and nothing at all is written; the error points out the line, section, citation and candidates for each problem — fix them and send the whole Briefing again)

1. Open with a paragraph **summarizing the day**, then one section per category: level-2 headings may only be the **exact category names** (category in the material's groups), plus two fixed sections, "Worth a look" and "Everything else"; no level-3 headings, and only one section per category.
2. **Every paragraph / every list item** in the summary, the category sections and "Worth a look" must carry at least one source citation \`[[feed:shortID]]\`; copy the short ID from item in the material (8 characters), and cite only items listed in this material; the tool expands it to the full id.
3. "Everything else" is a single paragraph with no list that mentions the remaining items in passing; citations are optional.
4. "Worth a look" has at most 3 items; end each with **exactly one** reason in parentheses: \`(covered by several feeds)\`, \`(related to [[research topic]])\`, \`(not in your wiki yet)\`.
5. Write the user's research Topics as \`[[topic name]]\`, spelled exactly as in the material's topic_intro; **no other double-bracket links at all**.
6. When something contradicts one of the user's Topic summaries, write \`differs from "Summary title"\`; the summary must actually exist (check with browse_topics if unsure) and the tool turns it into a link; if you're not sure, leave it out.
7. At most 300 visible words in total (citations and Markdown markup don't count).
8. If the material shows no items in the window, the body is just the one sentence "No new updates today".

**Stop if the user has edited it**: if the user has changed this day's Briefing in the app, the tool refuses to overwrite it — then don't write again; tell the user plainly that they have already edited today's Briefing.

**Returns**: the date written, the arrival-time window this Briefing covers, and whether an earlier draft for the same day was overwritten; tell the user "open Feeds › Updates in Reading to see it".

**Works even when the Reading app is closed**: it is written straight into the local wiki folder and shows up the next time the app opens. If the user has never chosen a wiki folder in Reading, an error is returned — follow it and ask the user to choose one first.`,
    inputSchema: {
      type: 'object',
      properties: {
        markdown: {
          type: 'string',
          description: 'Briefing body: no level-1 heading or frontmatter; every paragraph carries a [[feed:shortID]] citation; see the tool description for the rules',
        },
        date: {
          type: 'string',
          description: 'Briefing date YYYY-MM-DD, optional, default is today on this machine',
        },
      },
      required: ['markdown'],
    },
  },
  {
    name: 'browse_topics',
    description: `Browse the user's Wiki: Topics, the Sources and pages inside them, keyword search, and reading text. This is the **only read entry point** on the Topic side. **One tool, four modes**, selected by which parameter you pass; the parameters don't overlap.

**Topic statuses and kinds are fixed Chinese values**: when passing them as parameters, use the Chinese value exactly as written (results may show the English names; the English names are also accepted). Statuses: \`"待研究"\` (To research), \`"研究中"\` (In progress), \`"阶段完成"\` (Done for now). Kinds: \`"主题"\` (Topic), \`"原文"\` (Source), \`"总结页"\` (source summary page), \`"概念"\` (concept), \`"实体"\` (entity), \`"摘录"\` (excerpts), \`"主题总结"\` (Topic summary).

**The four modes**

- **Mode 1 · no parameters** = Topic overview: Topics grouped by status (results show the English names In progress / To research / Done for now), each with its number of Sources and pages and last update time; plus how many items are unsorted and the total number of Sources in the library. **To see only Topics in one status, pass \`status\`** ("待研究" / "研究中" / "阶段完成"); omit it to get all, grouped by status.
- **Mode 2 · pass \`topic\`** = Topic details, in **two layers**: the "Topic-centered" layer lists the Topic summaries, concept pages and entity pages that belong to this Topic (a Topic itself is a container and **has no body**); the "Source-centered" layer lists each Source with its summary page / excerpts hanging under it plus the concept / entity pages whose body cites it, or "no pages yet". Pass \`topic: "未归类"\` (Unsorted — a literal value) to list Sources not yet in any Topic. **Sources, Topic summaries, concepts and entities each belong to exactly one Topic**; concepts / entities are connected to Sources only by citations; being cited in another Topic's body does not count as belonging and won't be listed under that Topic.
- **Mode 3 · pass \`query\`** = keyword search, optionally with \`topic\` to limit to a Topic and \`kind\` to limit by kind. Each hit has its title, location, short ID, number of matches and up to three snippets with context; **snippets from Sources carry a character offset** — when reading on, put it into \`offset\` to jump straight to that passage instead of reading from the start.
- **Mode 4 · pass \`book\` or \`page\`** = read text. \`book\` reads a Source (title, Topic, format, total characters, a text segment; long text is cut at \`max_chars\` and the last line gives the next \`offset\`); \`page\` reads a page (frontmatter + body as-is). Custom modules in the body (interactive components with long source code) come back as a one-line placeholder \`[reading-module m1: title (react, code omitted)]\` without their code; search does not look inside module code either. **Two more ways to read modules**: \`page\` + \`module: "m1"\` returns that module's title, format, layout, width, full source (paged by \`offset\` when long), state and texts; \`module: "guide"\` (nothing else needed) returns the module writing guide — read it before writing or changing a module.

Topic names, page titles and Source titles are all **fuzzy-matched**; when nothing matches the result lists the closest candidates — ask the user; don't pick one yourself and carry on. **Duplicate names** (same rules as get_relation_map and edit_page): if only one thing matches, use it; if the same name exists with different kinds, the error lists "title (kind)" — call again with \`kind\` set to the kind in parentheses; if the same name exists with the same kind, each one is listed with the pages it belongs to and is related to (unrelated ones show their modified time and first sentence), and each line ends with a path (a short ID for Sources) — let the user choose by what it belongs to and is related to, then pass the chosen path back unchanged; **the path is only for passing back, no need to read it out to the user**. \`page\` also accepts a page path directly. If you pass mutually exclusive parameters (e.g. \`topic\` and \`book\`), the more specific mode runs and the result notes which parameter was ignored.

**Search rules**: literal substring matching, the same for Chinese and English, **no semantic search**. Several space-separated words must **all** match; wrap a phrase in quotes to match it as a whole. If you can't think of the exact word, try a few synonyms in separate searches — that works better than one broad word. \`kind\` may be "主题" / "原文" / "总结页" / "概念" / "实体" / "摘录" / "主题总结": \`"主题"\` searches Topic names and summaries (Topics have no body), for questions like "is there a Topic about investing?"; the others search body text. Omit \`kind\` to search everything, grouped by kind. 20 hits by default; when there are more, the last line says how to narrow down. On zero hits, rephrase and search again before answering "nothing". A \`query\` shorter than 2 characters is rejected.

**Which mode to use**

- The user already named a Topic → pass \`topic\` for details; don't search.
- You don't know where something is → pass \`query\`.
- Subscription updates are not here — use \`check_feeds\`.
- **Read a page with \`page\` before changing it**: exact replacement in \`edit_page\` needs a snippet of the original text. \`format: "detailed"\` also returns the block id \`^xxxx\` at the end of each paragraph, needed for quote paragraphs with source citations.
- Before writing a concept / entity page, check for duplicates with \`query\` + \`kind="概念"\` / \`kind="实体"\`.
- \`page\` pointing at a Topic file is rejected: Topics have no body — use \`topic\` for details instead.
- A Source that is still being transcribed has no readable text yet; tell the user plainly to try again later — don't make up content.`,
    inputSchema: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description:
            'Mode 2: details of this Topic, fuzzy-matched by Topic name; the special literal value "未归类" (Unsorted) lists Sources not yet in any Topic; '
            + 'passed together with query, it limits the search to this Topic',
        },
        status: {
          type: 'string',
          enum: ['待研究', '研究中', '阶段完成'],
          description: 'Mode 1: only Topics in this status, optional; omit to get all grouped by status. Pass the Chinese value exactly: "待研究" (To research) / "研究中" (In progress) / "阶段完成" (Done for now)',
        },
        query: {
          type: 'string',
          description:
            'Mode 3: keywords, literal substring match. Space-separated words must all match; wrap in quotes to match a whole phrase; at least 2 characters',
        },
        kind: {
          type: 'string',
          enum: ['主题', '原文', '总结页', '概念', '实体', '摘录', '主题总结'],
          description:
            'Kind filter, optional; pass the Chinese value exactly: "主题" (Topic) / "原文" (Source) / "总结页" (source summary page) / "概念" (concept) / "实体" (entity) / "摘录" (excerpts) / "主题总结" (Topic summary). '
            + 'Mode 3: limit the search to this kind; omit to search everything, grouped by kind. '
            + 'Mode 4 reading a page: among pages with the same name, only this kind (copy the kind in parentheses from the duplicate-name error)',
        },
        book: {
          type: 'string',
          description: 'Mode 4: read the text of this Source, fuzzy-matched by title or by short ID',
        },
        page: {
          type: 'string',
          description:
            'Mode 4: read this page\'s frontmatter and body, fuzzy-matched by title; also accepts a page path (the one at the end of a duplicate-name candidate line, passed back unchanged); '
            + 'combine with kind when the same name exists with different kinds. Read a page with this before changing it. Pointing at a Topic file is rejected',
        },
        module: {
          type: 'string',
          description:
            'Optional. "guide" = read the custom module writing guide (no other parameters needed); a placeholder id like "m1" together with page = read that module\'s full source and attributes',
        },
        offset: {
          type: 'number',
          description: 'Mode 4 character offset, optional, default 0; to keep reading pass the next_offset from the previous result',
        },
        max_chars: {
          type: 'number',
          description: 'Mode 4: maximum number of text characters returned per call, optional',
        },
        format: {
          type: 'string',
          enum: ['concise', 'detailed'],
          description:
            'Level of detail, default concise; detailed gives a one-line summary for each page, and when reading a page also includes the block ids at paragraph ends',
        },
      },
    },
  },
  {
    name: 'manage_topics',
    description: `Manage the **Topic** container: create / rename / change status / delete / put things into a Topic. **This really writes the user's data.** Writing page bodies belongs to \`edit_page\`; viewing Topics belongs to \`browse_topics\`.

**Topic statuses are fixed Chinese values**: pass them exactly as written, never translated — \`"待研究"\` (To research), \`"研究中"\` (In progress), \`"阶段完成"\` (Done for now).

**Five actions**; \`action\` is required:

- **\`create\`** = create a Topic. \`name\` and \`intro\` are required; \`intro\` is a one-to-three-sentence description (what question it studies, what it focuses on, what it leaves out) and is recorded in the "主题介绍" (Topic intros) document at the wiki root — if the user didn't give one, ask first or draft a sentence from the conversation for the user to confirm; \`status\` is optional (default "待研究"); you can also pass \`items\` to put a batch of things in with the same call instead of moving them after creating.
- **\`rename\`** = rename; pass \`topic\` + \`new_name\`. A Topic's name is its identity: renaming also updates links and memberships pointing to it in other pages, in one commit; the result says how many places changed. A duplicate name is rejected.
- **\`set_status\`** = change status; \`status\` is one of: "待研究" / "研究中" / "阶段完成".
- **\`delete\`** = delete a Topic. **Confirm with the user before calling.** Same rule as in the app: the Topic itself and the Topic summaries, concept and entity pages belonging to it are deleted, **the Sources in it are not** — they all go back to Unsorted; tell the user this so they don't think the material is gone too. The result reports the impact: how many pages were deleted and how many Sources went back to Unsorted.
- **\`move\`** = put things into a Topic. This is the **only way to save anything**: subscription items, web links, local files, Sources already in the library, Topic summaries / concept pages / entity pages — all go through it; there is no other import tool. **Sources, Topic summaries, concepts and entities can each belong to only one Topic**: move really moves — putting it into a new Topic takes it out of the old one automatically; if another Topic wants to use it, cite it in the body — citing doesn't count as belonging.

**\`move\` details**

- \`items\` is an array and may mix: subscription item short IDs (copied from \`check_feeds\`), links, local file paths, Source short IDs, Topic summary / concept / entity page titles; the tool tells them apart by their shape.
- \`topic\` takes **one** target Topic name only (several are rejected), or the literal value \`"未归类"\` (Unsorted — pass it exactly as written to take Sources out of their Topic; a Topic summary / concept / entity always belongs to some Topic and can't be moved to Unsorted — if it's no longer wanted, use \`delete\` in \`edit_page\`). **A target Topic that doesn't exist is not created automatically**: the result gives similar candidates — ask the user first; once they confirm they want a new one, call again with \`new_topic: true\` and \`intro\` (the new Topic's description). Don't create it directly to save a round trip — that produces piles of near-duplicate Topics.
- Items are processed one by one; partial failure is allowed and nothing is rolled back. The result has one line per item: input, outcome, title, short ID, which Topic it is in now. There are five outcomes: imported / already existed (only its Topic changed) / transcribing / processing in the background / failed (with the reason). The last line gives how many Sources this Topic now has.
- A link that was imported before is not imported again: the existing copy is recognized, only its Topic changes, and the result says so. When a video or podcast comes back as transcribing, tell the user to check the result later with \`browse_topics\`; don't wait in place.
- Moving a Source automatically takes along the summary page / excerpts attached to it (no files are touched), and the result says "along with N Source pages"; concept / entity pages citing it stay where they are. Moving a Topic summary / concept page / entity page only changes which Topic it belongs to (from the old Topic to the target).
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
  },
  {
    name: 'edit_page',
    description: `Write page bodies and frontmatter: create / exact replace / append / rewrite the whole page / change frontmatter / delete / change one module. **This really writes the user's data**; every call is saved to disk and committed. The Topic container belongs to \`manage_topics\`; reading pages belongs to \`browse_topics\`.

**Page kinds are fixed Chinese values**: pass \`kind\` exactly as written, never translated — \`"主题总结"\` (Topic summary), \`"总结页"\` (source summary page), \`"概念页"\` (concept page), \`"实体页"\` (entity page).

Four kinds of page can be written: **Topic summaries** / **concept pages** / **entity pages** (each belongs to exactly one Topic and is connected to Sources only by citations in its body), **source summary pages** (one per Source). **Excerpt pages are read-only** — they are generated by the reader, every paragraph has a block id and a position citation, and breaking them breaks cross-page quotes; if the user wants to change excerpts, decline plainly and explain why. **Topic files have no body**; a Topic's status and renaming go through \`manage_topics\`.

**Seven actions**; \`action\` is required:

- **\`edit\`** = exact replacement, **use this by default**: pass \`page\`, \`old_text\` (the snippet of original text to replace; it must match exactly once in this page) and \`new_text\`. Changing a sentence costs only a sentence of tokens, and a mistake breaks only one spot.
- **\`create\`** = create a page: \`kind\` is "主题总结" / "总结页" / "概念页" / "实体页", \`body\` is the body. A Topic summary / concept page / entity page also takes \`topic\` (one Topic) + \`title\`; concept / entity pages may also take \`books\`, written as a line citing those Sources at the top of the body; a source summary page takes \`book\` (the title is the Source's title automatically).
- **\`append\`** = append a \`body\` paragraph at the end of the page.
- **\`replace\`** = rewrite the whole body. **Only when the page's content has been overturned as a whole by new material**; never use it to reorder or rewrite unchanged paragraphs in passing — that floods the app with meaningless review annotations. Before calling, tell the user this will overwrite the whole page.
- **\`set_meta\`** = change only the frontmatter, not the body: relation arrays, which Topic a Topic summary / concept page / entity page belongs to (\`topic\`). **Each of these belongs to only one Topic**: \`topic\` or \`relations.parent\` takes exactly one Topic name; several or none are rejected. Concept / entity pages are not attached to Sources — to connect one to a Source, cite it in the body.
- **\`delete\`** = delete this page. **Confirm with the user before calling.** Only this page is deleted, nothing cascades; links to it from other pages become dangling, and the result lists the affected pages.
- **\`edit_module\`** = change one custom module only: pass \`page\`, \`module\` (the placeholder id, e.g. \`m1\`) and whichever of \`code\` / \`module_format\` / \`title\` / \`layout\` / \`width\` changes; the rest of the page is untouched, and the user's edited text and state are kept by default (\`reset_texts\` / \`reset_state\` clear them).

**Hard rules** (breaking them means nothing is written; the result says what to do next)

- **Read the page with \`browse_topics(page=…)\` before changing it**: \`edit\` needs a snippet of the original text, and an \`old_text\` written from memory will never match. When it doesn't match or matches several times, the result gives the match count — read the full text and try again.
- **Never write frontmatter by hand**: a \`---\` frontmatter block in \`body\` is rejected outright. Status, membership, attached Sources and relations all go through parameters and are serialized locally.
- **Keep the block ids \`^xxxx\` at paragraph ends exactly as they are**: cross-page quotes and source citations depend on them. \`edit\` replaces only the text part; the tool checks that the set of block ids is the same before and after, and rejects the change naming any missing one.
- A \`[[title]]\` link must point to a page that already exists, otherwise it is rejected with the closest candidates; page titles are unique across the whole library.
- Cite a Source as \`[[book:b_xxxxxx]]\`, copying the Source short ID browse_topics gives; the tool expands it to the full ID before writing, and rejects a short ID that matches no Source.
- **Keep module placeholder lines exactly as they are**: each \`[reading-module m1: …]\` line you read stands for one custom module; leave it unchanged when editing other text (it may appear in \`old_text\` / \`new_text\`) and the module stays byte-for-byte intact. **Deleting a placeholder line deletes that module** — do that only with \`edit\`. A \`replace\` that drops a placeholder is rejected; \`append\` / \`create\` cannot contain placeholders.
- **Before writing or changing a module, read the guide with \`browse_topics(module="guide")\`**; read an existing module's code with \`browse_topics(page, module="m1")\`; to change only one module use \`edit_module\`. Write a new module as a complete \`reading-module\` code block; every write is compile-checked first and rejected with line and column if it fails.
- When a source summary page / concept page already exists, \`create\` is rejected: use \`edit\` or \`append\` to add to it. Nothing is merged implicitly.

**Duplicate names** (same rules as browse_topics and get_relation_map): if only one thing matches, use it; if the same name exists with different kinds, the error lists "title (kind)" — call again with \`kind\` set to the kind in parentheses; if the same name exists with the same kind, each one is listed with the pages it belongs to and is related to (unrelated ones show their modified time and first sentence), and each line ends with a path (a short ID for Sources) — let the user choose by what it belongs to and is related to, then pass the chosen path back unchanged; **the path is only for passing back, no need to read it out to the user**. Page names in \`page\`, \`topic\` and \`relations\` all accept page paths; in actions other than \`create\`, \`kind\` is this kind filter.

**Before writing**: before writing a concept / entity page, check for duplicates with \`browse_topics(query, kind="概念"/"实体")\`. Distill only one core question per Source; a source summary page is written once and then final; don't rewrite verbatim a change the user has undone.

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
          enum: ['主题总结', '总结页', '概念页', '实体页'],
          description:
            'For create, required: which kind of page to create; pass the Chinese value exactly: "主题总结" (Topic summary) / "总结页" (source summary page) / "概念页" (concept page) / "实体页" (entity page). Excerpt pages are read-only and can\'t be created or changed. '
            + 'Optional in other actions: among pages with the same name, only this kind (copy the kind in parentheses from the duplicate-name error)',
        },
        title: {
          type: 'string',
          description: 'Required when creating a Topic summary / concept page / entity page: page title, unique across the library; not needed for a source summary page, which uses the Source\'s title. For edit_module: the module\'s new title',
        },
        topic: {
          type: 'string',
          description: 'Required when creating a Topic summary / concept page / entity page; optional for set_meta to change which Topic one of them belongs to: one Topic name (each belongs to only one Topic), fuzzy-matched',
        },
        book: {
          type: 'string',
          description: 'Required when creating a source summary page: which Source it is attached to, fuzzy-matched by title or by short ID',
        },
        books: {
          type: 'array',
          items: { type: 'string' },
          description:
            'Optional when creating a concept / entity page: Sources to cite, written as one citation line at the top of the body (citing is not belonging)',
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
            parent: { type: 'array', items: { type: 'string' }, description: 'Parent pages; for a Topic summary / concept page / entity page the parent is the Topic it belongs to, and only one is allowed' },
            children: { type: 'array', items: { type: 'string' }, description: 'Child pages' },
            related: { type: 'array', items: { type: 'string' }, description: 'Related pages' },
            depends_on: { type: 'array', items: { type: 'string' }, description: 'Pages this one depends on' },
            conflicts_with: { type: 'array', items: { type: 'string' }, description: 'Pages this one conflicts with' },
          },
        },
      },
      required: ['action'],
    },
  },
  {
    name: 'get_relation_map',
    description: `Look at the **web of relations** in the user's Wiki: an overview of the whole library, or the N-hop neighborhood around one page / Source. Read-only — **to change relations, use \`set_meta\` in \`edit_page\`**.

Nodes are pages and Sources; there are seven kinds of edge: parent-child, related, depends on, conflicts with, \`[[links]]\` in body text, page attached to a Source, and Topic contains Source. Edge directions: parent-child points from parent to child; page-attached-to-Source points from the excerpts page to the Source; Topic-contains-Source points from the Topic to the Source; body links point from the citing page to the cited one.

**Kinds are fixed Chinese values**: pass \`kind\` exactly as written — \`"主题"\` (Topic), \`"原文"\` (Source), \`"总结页"\` (source summary page), \`"概念"\` (concept), \`"实体"\` (entity), \`"摘录"\` (excerpts), \`"主题总结"\` (Topic summary).

**The two modes**

- **Mode 1 · no \`center\`** = overview: node counts by kind, edge counts by type, the **top ten hubs** (nodes with the most edges), and the **list of conflict edges**. The full edge table is not returned. Add \`topic\` to limit the scope to one Topic (that Topic's Sources, the summary pages / excerpts attached to them, the Topic summaries / concepts / entities belonging to that Topic, and the edges among them). Use this when the user asks "what does my Wiki look like overall?" or "are there conflicting claims?".
- **Mode 2 · pass \`center\`** = neighborhood subgraph: \`center\` is a page title, Source title, page path or Source short ID (\`b_xxxxxx\`, the one browse_topics gives), fuzzy-matched; candidates are returned when nothing matches; \`kind\` may limit the kind. \`hops\` defaults to 1, **at most 2** — one hop is directly related, two hops is related-to-related; further out it equals the whole library in a small one and floods the context in a large one; more than 2 is rejected. Returns the node list (with kind and short ID) and the edges grouped by type, each edge written as a plain sentence.

When the user says "pull together everything related to X", that means \`center=X\` + \`hops=2\`; **once you have the subgraph, organize it into prose yourself — the tool does not summarize**.

**Duplicate names** (same rules as browse_topics and edit_page): if only one thing matches, use it; if the same name exists with different kinds, the error lists "title (kind)" — call again with \`kind\` set to the kind in parentheses; if the same name exists with the same kind, each one is listed with the pages it belongs to and is related to (unrelated ones show their modified time and first sentence), and each line ends with a path (a short ID for Sources) — let the user choose by what it belongs to and is related to, then pass the chosen path back unchanged; **the path is only for passing back, no need to read it out to the user**.

When the neighborhood has more than 50 nodes, only the 50 with the most edges are returned; the last line says how many more and how to narrow down.

**This tool needs the Reading app running**: relations between pages are stored in the wiki files and can't be read while the app is closed; you'll get a sentence asking the user to open the app — don't piece together a relation map with other tools.`,
    inputSchema: {
      type: 'object',
      properties: {
        center: {
          type: 'string',
          description:
            'Mode 2: what to center on — a page title, Source title, page path or Source short ID, fuzzy-matched; returns candidates when nothing matches. '
            + 'Pass back here, unchanged, the path / short ID at the end of a duplicate-name candidate line',
        },
        kind: {
          type: 'string',
          enum: ['主题', '原文', '总结页', '概念', '实体', '摘录', '主题总结'],
          description: 'Mode 2: which kind center is, optional; pass the Chinese value exactly: "主题" (Topic) / "原文" (Source) / "总结页" (source summary page) / "概念" (concept) / "实体" (entity) / "摘录" (excerpts) / "主题总结" (Topic summary). When the same name exists with different kinds, copy the kind in parentheses from the duplicate-name error',
        },
        hops: {
          type: 'number',
          description: 'Mode 2: how many hops of neighborhood, default 1, at most 2; more than 2 is rejected',
        },
        topic: {
          type: 'string',
          description: 'Limit the scope to this Topic, optional; works in both modes',
        },
        format: {
          type: 'string',
          enum: ['concise', 'detailed'],
          description: 'Level of detail, default concise',
        },
      },
    },
  },
];

/** 按界面语言取工具清单：英文给 TOOLS_EN，其余一律中文版 TOOLS */
export function toolDefs(lang: McpUiLanguage): McpToolDef[] {
  return lang === 'en' ? TOOLS_EN : TOOLS;
}

/** 工具名清单（分发时的白名单与错误文案用） */
export const MCP_TOOLS = TOOLS.map(tool => tool.name) as readonly string[];

/**
 * 可本地执行的工具：分发时**先探 app**，开着就转发过去，没开才在无头侧本地执行。
 * 读三件之外还有 write_feed_digest——它会写数据（不是只读），但只写 wiki 根下不进索引的 digests/，
 * 无头侧直接写文件就够（开发方案 §2.4）。
 * check_feeds 在 app 关着时退化为只读库、不拉新（返回里注明「数据截至上次拉取」）；
 * get_relation_map 在本地那一档没有降级版，直接让用户去开 app（见 packages/mcp 的 runLocally）。
 */
export const LOCAL_MCP_TOOLS = [
  'check_feeds',
  'browse_topics',
  'get_relation_map',
  'write_feed_digest',
] as const;
