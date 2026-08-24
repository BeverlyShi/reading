/**
 * tools/defs.ts — 工具清单的唯一来源（name / description / inputSchema）。
 *
 * 这份定义**框架无关**：MCP server（packages/mcp）、.mcpb 薄桥、将来的 DSH 插件各自用几行
 * 胶水把它导出成自家的工具清单，谁都不该另写一份。描述文案是按「给模型看」打磨过的资产
 * （什么时候该调、id 从哪来、哪件会真实写数据），改动等同于改产品行为，不是措辞润色。
 *
 * 原址是 mcpb-bridge/bridge.js 的 TOOLS；薄桥是独立打包的纯 JS 包（批 6 随 .mcpb 改造一并
 * 删除），暂时保留它自己的副本，由 tests/mcpToolDefs.test.ts 钉死两边逐字一致。
 */

/** JSON Schema 的极简子集：工具入参只用得上对象 + 字符串/数字/字符串数组。 */
export interface McpToolSchema {
  type: 'object';
  properties: Record<
    string,
    { type: 'string' | 'number' | 'array'; description: string; items?: { type: 'string' } }
  >;
  required?: string[];
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: McpToolSchema;
}

/**
 * 对外四件工具：前三件只读（无头侧本地执行），最后一件**会真实写入用户的数据**
 * （无头侧转发给在跑的 app，见 packages/mcp）。
 */
export const TOOLS: McpToolDef[] = [
  {
    name: 'list_books',
    description:
      '列出用户书库里的书（书、PDF、导入的网页文章都在里面）。不传 query 时按导入时间倒序列最近的几本；'
      + '传 query 就按标题 / 作者过滤。返回的 id 是后续 read_excerpts / search_library 的入参。'
      + '用户提到「我书架上的」「我读过的那本」时先用这件工具确认书和 id，不要凭书名猜。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '书名 / 作者关键词，可选；不传即列最近导入的书' },
        limit: { type: 'number', description: '返回条数，默认 20，最多 50' },
      },
    },
  },
  {
    name: 'search_library',
    description:
      '在用户书库里做跨书语义检索，返回最相关的原文段落（含书名、章节、可否作为出处引用）。'
      + '这是回答「书里怎么说的」类问题的主力工具：先检索拿到原文，再基于原文回答，不要凭印象转述。'
      + '默认全库检索；只想搜某几本时传 book_ids（id 来自 list_books）。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索问题或关键词，用完整的一句话效果最好' },
        book_ids: {
          type: 'array',
          description: '限定检索范围的书 id，可选；原样抄自 list_books，不传即全库检索',
          items: { type: 'string' },
        },
        limit: { type: 'number', description: '返回段落数，默认 10，最多 20' },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_excerpts',
    description:
      '读某一本书的写作卡片：用户在这本书的画布上写下的卡片（标题 + 正文）。'
      + '这是「用户自己怎么读这本书」的记录，与 search_library 的全文检索不同——'
      + '想知道用户从这本书里写下了什么时用它。book_id 原样抄自 list_books。',
    inputSchema: {
      type: 'object',
      properties: {
        book_id: { type: 'string', description: '书的 id，原样抄自 list_books' },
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

/** 三件只读工具：无头侧（app 关着）也能本地执行的那几件 */
export const READONLY_MCP_TOOLS = ['list_books', 'search_library', 'read_excerpts'] as const;
