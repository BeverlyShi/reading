/**
 * tools/defs.ts — 工具清单的唯一来源（name / description / inputSchema）。
 *
 * 这份定义**框架无关**：MCP server（packages/mcp）、.mcpb 薄桥、将来的 DSH 插件各自用几行
 * 胶水把它导出成自家的工具清单，谁都不该另写一份。
 *
 * **一件工具的三样东西都在这里**：name / description / inputSchema 写在同一处，不再从别处
 * 取字符串拼装。description 是发给模型的提示词（什么时候用、参数怎么传、返回长什么样、和别的
 * 工具怎么衔接），主力工具的那几篇长，用模板字符串整段写在 description 字段上。
 *
 * 原址是 mcpb-bridge/bridge.js 的 TOOLS；薄桥是独立打包的纯 JS 包（批 6 随 .mcpb 改造一并
 * 删除），它的副本由 `pnpm gen:mcp-defs` 从本文件派生，由 tests/mcpToolDefs.test.ts 钉死两边一致。
 */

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
 * 对外五件工具：四件只读（无头侧本地执行），import_article **会真实写入用户的数据**
 * （无头侧转发给在跑的 app，见 packages/mcp）。
 *
 * 顺序即用法顺序：browse_library 找到书 / 主题 → search_library 在正文里检索 →
 * read_source_context 读命中处的上下文 → read_excerpts 读用户自己写的卡片；
 * 库里没有的内容用 import_article 导进来。
 */
export const TOOLS: McpToolDef[] = [
  {
    name: 'browse_library',
    description: `检索目前内容库里面有哪些主题，以及主题下面有哪些书籍。

**什么时候用**

1. 用户询问「有哪些书」「有哪些主题」这种问题时，使用该工具。
2. 需要先确定 book_id 或者 topic_id 当别的工具参数时，先从这里拿 id。
3. 想知道对应书籍的索引状态时。

**什么时候不要用**：这件工具按书名 / 作者找**书**，不搜书的内容。想在正文里找答案、找某个说法出自哪儿，用 search_library。search_library 的命中里已经带书名和 book_id，不需要再用本工具复核是哪本书。用户问某本书的**内容**时，也不要把本工具和 search_library 并行各调一次「顺便确认书在不在」——直接 search，书不存在时命中自然为空。

参数都可选、可组合；一个参数都不传 = 主题总览：每个主题的 id、名称、摘要、这个主题下有几本书、主题是 AI 自动聚出来的（\`source: ai\`）还是用户自己建的（\`source: user\`），外加最近导入的几本书。第一次问「库里有什么」就这么调。

知道主题名想拿 topic_id 或列该主题的书时，直接传 query（如 query: "压力管理与神经健康"），不必先拉主题总览。

**返回**

主题总览：\`topics\`（每项含 \`topic_id\` / \`name\` / \`summary\` / \`books\` / \`source\`）、\`uncategorized_books\`（还没归类的书数）、\`recent_books\`（最近导入的几本）、\`total_books\`。

列书：\`books\`，每本含 \`book_id\`、\`title\`、\`author\`、\`type\`、\`topic\`（主题名，未归类为 null）、\`imported_at\`、\`index_status\`。

\`index_status\` 只有三种取值，照字面意思理解，别自己发挥：

- \`可搜\` —— 索引已建好，search_library 能检索到这本书的内容。
- \`索引构建中\` —— 还在建（刚导入的书要等一会儿）。这本书现在搜不到内容，不代表书里没有。
- \`索引失败\` —— 建索引出错了，这本书暂时搜不到；如实告诉用户，让他在 app 里重建索引。

**和别的工具怎么衔接**

browse_library 拿到 \`topic_id\` / \`book_id\` → search_library 在这个范围里检索正文 → 拿命中的 \`chunk_id\` 去 read_source_context 读上下文。想看用户自己在某本书上写的卡片，用 read_excerpts。`,
    inputSchema: {
      type: 'object',
      properties: {
        topic_id: { type: 'string', description: '只列这个主题下的书，可选；id 原样抄自本工具的主题总览' },
        query: {
          type: 'string',
          description:
            '按主题名 / 书名 / 作者过滤，如「压力管理」「余华」「活着」，可选；'
            + '命中主题时返回 matched_topics（含 topic_id），只命中唯一主题时直接返回该主题下的书单；'
            + '只过滤书目与主题，不搜正文',
        },
        limit: { type: 'number', description: '返回条数上限，默认 20，最多 50' },
      },
    },
  },
  {
    name: 'search_library',
    description: `在用户书库的**正文**里做语义检索，返回最相关的原文段落（含书名、章节、能不能当出处引用）。

**什么时候用**

- 回答「书里怎么说的」「这个观点出自哪儿」这类问题的主力工具：**先检索拿到原文再回答，不要凭印象转述**。用户点名某本书问内容时也直接用本工具，**不要同时并行调用 browse_library 去找那本书**——命中自带 \`book_id\` / \`book_title\`，一次检索就够。
- 用户问某个主题下的书都怎么讲某件事时，传 \`topic_id\` 一次搜完整个主题，不用逐本搜。

**什么时候不要用**：想确认是哪本书、哪个主题，或者想知道库里有什么，用 browse_library——那件工具按书名 / 作者找书，这件工具只管正文内容。

两个范围参数（\`topic_id\` / \`book_ids\`）都不传 = 全库检索。

**返回**

\`passages\` 数组，每条含：

- \`rank\` —— 相关性名次。
- \`chunk_id\` —— 这段原文在库里的 id。**要读这段的上下文就把它原样交给 read_source_context**，别自己拼、别猜。
- \`book_id\` / \`book_title\` / \`chapter\` —— 这段出自哪本书的哪一章。
- \`text\` —— 段落原文（过长会截断）。引用时照抄原文，不要改写成自己的话再说成是书里写的。
- \`quotable\` —— 为 false 时这段定位不到原文位置，可以用来判断，但不要当作出处引用给用户。

范围里有书的索引还没建好时，返回结果**开头**会有一段 \`warning\`，列出是哪几本书、什么状态。看到它就要照实转告用户「这几本这次没搜」，不要把结果当成全库的结论。范围内所有书都没就绪时，本次不会执行检索，工具直接报出这段警告——那不是「书里没有」。

**和别的工具怎么衔接**

browse_library 确认主题 / 书 → search_library 检索正文 → 命中不够完整、需要前因后果时，拿 \`chunk_id\` 调 read_source_context 往前后读。命中结果已含 \`book_id\` / \`book_title\` / \`chapter\`，**确认是哪本书不需要再调 browse_library**——不要为了核对书目而回头调用它。`,
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description:
            '检索问题或关键词，必填；用完整的一句话效果最好，'
            + '比如「作者怎么解释苦难与活着的关系」，比只给「苦难」准得多',
        },
        topic_id: {
          type: 'string',
          description: '把检索范围限定在这个主题下的所有书，可选；id 原样抄自 browse_library',
        },
        book_ids: {
          type: 'array',
          description:
            '把检索范围限定在这几本书，可选；id 原样抄自 browse_library，'
            + '与 topic_id 同时传时取并集（主题下的书 + 额外点名的书）',
          items: { type: 'string' },
        },
        limit: { type: 'number', description: '返回段落数，可选；默认 10，最多 20' },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_source_context',
    description: `读某段命中原文的来龙去脉：把 search_library 命中的那一段，连同它在同一章里前后相邻的段落一起按原文顺序取回来。纯查表，不做检索。

**什么时候用**

- 检索命中的段落只说了半句、代词没有主语、结论没有前提——需要上下文才能准确回答时。
- 用户追问「上下文是什么」「作者在这之前说了什么」「这一章还讲了什么」时。
- 要长篇引用之前：先把上下文读全，避免断章取义。

**什么时候不要用**：还没检索、手里没有 \`chunk_id\` 时。这件工具不做检索，先用 search_library 拿到命中段落。

**返回**

- \`book_title\` / \`chapter\` —— 这段出自哪本书的哪一章。
- \`position\` —— 一句中文定位说明：本章共几块、本次返回的是第几到第几块、命中块是第几块。据此判断还能往哪个方向读。
- \`text\` —— 按原文顺序拼好的正文。命中的那一块用 \`>>>\` 与 \`<<<\` 单独标出，那是 search_library 命中的位置，其余是上下文。
- 正文过长会截断，此时带 \`truncated: true\` 和说明。要接着读就调整 \`before\` / \`after\` 再调一次。

命中块正好在章首或章尾时，那个方向自然少取几块，不是错误，也不必重试。\`chunk_id\` 在库里查不到时会明确报错——那多半是 id 抄错或过期了，回到 search_library 重新检索一次拿新的 id。

**和别的工具怎么衔接**

browse_library 确认书 / 主题 → search_library 检索拿到 \`chunk_id\` → read_source_context 读上下文。上下文读全之后再回答用户，引用照抄原文。`,
    inputSchema: {
      type: 'object',
      properties: {
        chunk_id: {
          type: 'string',
          description:
            '命中段落的 id，必填；原样抄自 search_library 返回的某条命中的 chunk_id，'
            + '不要用 book_id、不要自己编',
        },
        before: { type: 'number', description: '向前多取几块，可选；默认 2，最多 20' },
        after: { type: 'number', description: '向后多取几块，可选；默认 2，最多 20' },
        whole_chapter: {
          type: 'boolean',
          description:
            '取整章，可选；整章很长时会截断，用户明确要整章、或前后几块仍看不清脉络时才传',
        },
      },
      required: ['chunk_id'],
    },
  },
  {
    name: 'read_excerpts',
    description:
      '读某一本书的写作卡片：用户在这本书的画布上写下的卡片（标题 + 正文）。'
      + '这是「用户自己怎么读这本书」的记录，与 search_library 的全文检索不同——'
      + '想知道用户从这本书里写下了什么时用它。',
    inputSchema: {
      type: 'object',
      properties: {
        book_id: { type: 'string', description: '书的 id，必填；原样抄自 browse_library' },
      },
      required: ['book_id'],
    },
  },
  {
    name: 'import_article',
    description:
      '把一个网页链接导入用户的书库，**会真实写入数据**：app 抓取正文入库，再由 app 内的 AI 按正文'
      + '判定主题归类，索引在后台建立（刚导入的书要过一会儿才检索得到）。'
      + '同一个 URL 已经在书库里时返回已有的那本书（status 为 exists），不会重复导入。'
      + '刚导入的书要等索引建好才检索得到，用 browse_library 看它的 index_status。'
      + '导入哪一条链接要先跟用户确认，不要把对话里顺带提到的链接都导进去。整个过程可能要几分钟。',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '完整网页地址，必须以 http:// 或 https:// 开头' },
        topic_hint: {
          type: 'string',
          description: '可选，且当前不生效：主题归类固定由 app 内的 AI 按正文判定，传了只会在结果里被告知未生效',
        },
      },
      required: ['url'],
    },
  },
];

/** 工具名清单（分发时的白名单与错误文案用） */
export const MCP_TOOLS = TOOLS.map(tool => tool.name) as readonly string[];

/** 四件只读工具：无头侧（app 关着）也能本地执行的那几件 */
export const READONLY_MCP_TOOLS = [
  'browse_library',
  'search_library',
  'read_source_context',
  'read_excerpts',
] as const;
