/**
 * tools/defs.ts — 工具清单的唯一来源（name / description / inputSchema）。
 *
 * 这份定义**框架无关**：MCP server（packages/mcp）、.mcpb 薄桥、将来的 DSH 插件各自用几行
 * 胶水把它导出成自家的工具清单，谁都不该另写一份。
 *
 * **描述即文档**：三件主力工具的 description 不写在这里，写在 `docs/*.md`——那是发给模型的
 * 提示词（什么时候用、参数怎么传、返回长什么样、和别的工具怎么衔接），当提示词写才写得开。
 * md 由 `pnpm gen:mcp-defs` 派生成 docs/generated.ts（见该脚本头注：md 没法被 Vite / node /
 * vitest 三处同时可靠地 import），本文件只按工具名取用。改描述改 md，不要改 generated.ts。
 *
 * 原址是 mcpb-bridge/bridge.js 的 TOOLS；薄桥是独立打包的纯 JS 包（批 6 随 .mcpb 改造一并
 * 删除），它的副本同样由 `pnpm gen:mcp-defs` 生成，由 tests/mcpToolDefs.test.ts 钉死两边一致。
 */

import { TOOL_DOCS } from './docs/generated.js';

/** 按工具名取 md 描述；漏生成就当场炸，不让一件没有描述的工具上线 */
function doc(name: string): string {
  const text = TOOL_DOCS[name];
  if (!text) throw new Error(`工具「${name}」缺描述文档（packages/core/src/tools/docs/${name}.md），请跑 pnpm gen:mcp-defs`);
  return text;
}

/** JSON Schema 的极简子集：工具入参只用得上对象 + 字符串/数字/布尔/字符串数组。 */
export interface McpToolSchema {
  type: 'object';
  properties: Record<
    string,
    {
      type: 'string' | 'number' | 'boolean' | 'array';
      description: string;
      items?: { type: 'string' };
    }
  >;
  required?: string[];
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: McpToolSchema;
}

/**
 * 对外五件工具：前四件只读（无头侧本地执行），最后一件**会真实写入用户的数据**
 * （无头侧转发给在跑的 app，见 packages/mcp）。
 *
 * 顺序即用法顺序：browse_library 找到书 / 主题 → search_library 在正文里检索 →
 * read_source_context 读命中处的上下文 → read_excerpts 读用户自己写的卡片。
 */
export const TOOLS: McpToolDef[] = [
  {
    name: 'browse_library',
    description: doc('browse_library'),
    inputSchema: {
      type: 'object',
      properties: {
        topic_id: { type: 'string', description: '只列这个主题下的书，可选；原样抄自本工具的主题总览' },
        query: { type: 'string', description: '书名 / 作者关键词，可选；只过滤书目，不搜正文' },
        limit: { type: 'number', description: '返回条数，默认 20，最多 50' },
      },
    },
  },
  {
    name: 'search_library',
    description: doc('search_library'),
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索问题或关键词，用完整的一句话效果最好' },
        topic_id: {
          type: 'string',
          description: '把范围限定在这个主题下的所有书，可选；原样抄自 browse_library',
        },
        book_ids: {
          type: 'array',
          description: '限定检索范围的书 id，可选；原样抄自 browse_library，与 topic_id 同传时取并集',
          items: { type: 'string' },
        },
        limit: { type: 'number', description: '返回段落数，默认 10，最多 20' },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_source_context',
    description: doc('read_source_context'),
    inputSchema: {
      type: 'object',
      properties: {
        chunk_id: { type: 'string', description: '命中段落的 id，原样抄自 search_library 的 chunk_id' },
        before: { type: 'number', description: '向前多取几块，默认 2，最多 20' },
        after: { type: 'number', description: '向后多取几块，默认 2，最多 20' },
        whole_chapter: { type: 'boolean', description: '取整章，可选；整章过长会截断' },
      },
      required: ['chunk_id'],
    },
  },
  {
    name: 'read_excerpts',
    description:
      '读某一本书的写作卡片：用户在这本书的画布上写下的卡片（标题 + 正文）。'
      + '这是「用户自己怎么读这本书」的记录，与 search_library 的全文检索不同——'
      + '想知道用户从这本书里写下了什么时用它。book_id 原样抄自 browse_library。',
    inputSchema: {
      type: 'object',
      properties: {
        book_id: { type: 'string', description: '书的 id，原样抄自 browse_library' },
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
