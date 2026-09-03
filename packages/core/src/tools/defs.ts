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
 * 对外两件工具：browse_library 是唯一读入口（无头侧本地执行），import_article 是唯一写入口，
 * **会真实写入用户的数据**（无头侧转发给在跑的 app，见 packages/mcp）。
 *
 * 顺序即用法顺序：browse_library 从主题钻到书、再钻到原文；库里没有的内容用 import_article
 * 导进来，导完仍旧回 browse_library 读。
 *
 * search_library / read_source_context 已从清单下架（RAG 写侧已断，索引产物对新书是空的），
 * 实现文件仍在 core 里留着，等 RAG 恢复后重新上架。
 */
export const TOOLS: McpToolDef[] = [
  {
    name: 'browse_library',
    description: `逛用户的内容库：从主题钻到书，再钻到书的原文。**一件工具三档**，靠传哪个参数区分。

**什么时候用**

1. 用户问「库里有哪些主题 / 有哪些书」时。
2. 要回答某本书里写了什么时——本工具直接给原文，读完再答，不要凭印象转述。
3. 需要拿 \`topic_id\` / \`book_id\` 当参数时，先从这里取 id，别自己编。

**三档怎么调**

- **第 1 档 · 不传参** = 主题总览。返回 \`topics\`（每项 \`topic_id\` / \`name\` / \`books\` 书数）、\`uncategorized\`（未归类的书数，它的 \`topic_id\` 就是字面值 \`uncategorized\`）、\`total_books\`（全库书数）。第一次问「库里有什么」就这么调。
- **第 2 档 · 只传 \`topic_id\`** = 列这个主题下的书。每本含 \`book_id\`、\`title\`、\`author\`、\`type\`、\`source_url\`、\`imported_at\`、\`status\`。传 \`topic_id: "uncategorized"\` 列还没归类的书。
- **第 3 档 · 传 \`book_id\`** = 读这本书的原文。返回 \`text\`（正文片段）、\`total_chars\`（全文字符数）、\`offset\`（本次片段的起点）、\`returned_chars\`、\`has_more\`。\`has_more\` 为 true 说明还没读完，把返回里的 \`next_offset\` 原样填进 \`offset\` 再调一次接着读；为 false 就是读完了，别再翻。

\`book_id\` 与 \`topic_id\` 同时传时**以 \`book_id\` 为准**（直接读原文），不要指望它们组合出别的语义。

**返回里的 \`status\`**

- \`正常\` —— 内容已就绪，可以读。
- \`转写中\` —— 视频 / 播客还在转写，现在读不到正文。如实告诉用户「还在转写，等一会儿再查」，不要编内容。
- 第 3 档遇到没有纯文本正文的书（多为 EPUB 这类要在 app 内阅读的格式）会返回 \`status: "无可读原文"\` 并说明，照实转告即可。

\`book_id\` 在库里查不到时会报错——那多半是 id 抄错了，回到第 1 / 2 档重新取一次 id。

**什么时候不要用**：库里没有的内容不要在这里找，先跟用户确认再用 import_article 导进来。`,
    inputSchema: {
      type: 'object',
      properties: {
        topic_id: {
          type: 'string',
          description:
            '第 2 档：列这个主题下的书，可选；id 原样抄自第 1 档的主题总览，'
            + '特殊值 "uncategorized" 列还没归类的书',
        },
        book_id: {
          type: 'string',
          description:
            '第 3 档：读这本书的原文，可选；id 原样抄自第 2 档的书单。'
            + '与 topic_id 同时传时以本参数为准',
        },
        offset: {
          type: 'number',
          description: '第 3 档的字符偏移，可选，默认 0；接着读就填上一次返回的 next_offset',
        },
        max_chars: {
          type: 'number',
          description: '第 3 档单次返回的字符数上限，可选；默认 20000，最多 50000',
        },
      },
    },
  },
  {
    name: 'import_article',
    description:
      '把一个链接交给本地的 Reading app 抓取、解析并存进用户书库，**会真实写入数据**。'
      + '定位很窄：**你自己 fetch 不到的链接**（反爬、要登录态的站点）'
      + '和**需要转写的视频 / 播客**，交给 app 去导。'
      + '你能直接 fetch 到的网页不需要调它——直接读就好，除非用户明确说要收藏进书库。'
      + '导入哪一条链接要先跟用户确认，不要把对话里顺带提到的链接都导进去。整个过程可能要几分钟。'
      + '返回的 status：imported = 导入完成（用 browse_library 传 book_id 读原文）；'
      + 'transcribing / background = 还在转写或后台导入，先记下 book_id，过一会儿再用 browse_library 查；'
      + 'exists = 这个链接已经在书库里了，返回的就是已有那本的 book_id，没有重复导入；'
      + 'failed = 没导成，看 reason 里写的下一步动作，不要拿同一个地址反复重试。'
      + '本工具要求 Reading app 正在运行；app 没开时会明确告诉你，让用户打开 app 再重试。',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '完整网页地址，必须以 http:// 或 https:// 开头' },
      },
      required: ['url'],
    },
  },
];

/** 工具名清单（分发时的白名单与错误文案用） */
export const MCP_TOOLS = TOOLS.map(tool => tool.name) as readonly string[];

/** 只读工具：无头侧（app 关着）也能本地执行的那件 */
export const READONLY_MCP_TOOLS = [
  'browse_library',
] as const;
