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

/**
 * JSON Schema 的极简子集：工具入参绝大多数只用得上对象 + 字符串/数字/布尔/字符串数组。
 * 例外只有大纲原语（revise_outline 的 ops）——那是「对象数组 + 八选一」，items 里直接挂
 * 原始 JSON Schema，不为一处特例把整个子集类型化。
 */
export interface McpToolProperty {
  /** 省略 = 不限类型（可为 null 的字段这么写，比 type: ['string','null'] 兼容性好） */
  type?: 'string' | 'number' | 'boolean' | 'array' | 'object';
  description: string;
  items?: Record<string, unknown>;
}

export interface McpToolSchema {
  type: 'object';
  properties: Record<string, McpToolProperty>;
  required?: string[];
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema: McpToolSchema;
}

/**
 * 一条大纲原语的 schema。**够用即可**：这里只挡形状，真正的规则（层级由父推出、出处锚不可
 * 改、merge/split 只在议题/观点之间、temp_id 引用……）由 outline/ops.ts 校验，报错是中文的，
 * 模型据此改正重发。规则写两份必然漂移，所以这里不抄。
 *
 * 可为 null 的字段（parent_id / after_id / new_parent_id）刻意不写 type——写死 string 会让
 * 「挂到根下 = parent_id: null」这种合法写法在严格的客户端那侧被拦掉。
 */
function outlineOp(
  op: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[],
): Record<string, unknown> {
  return {
    type: 'object',
    title: op,
    description,
    properties: { op: { const: op }, ...properties },
    required: ['op', ...required],
  };
}

const NODE_REF = { description: '节点 id（抄自 read_outline），或同批 add 起的 temp_id' };

const OUTLINE_OP_SCHEMA: Record<string, unknown> = {
  type: 'object',
  description: '一条大纲原语，八选一；各字段语义见工具描述',
  oneOf: [
    outlineOp(
      'add',
      '加节点：parent_id 为 null 加议题，挂议题下即观点，挂观点下即材料（层级由父推出，不传 kind）',
      {
        parent_id: { description: '父节点 id；null = 加一级议题' },
        after_id: { description: '插在同层这个节点后面；缺省即排末尾' },
        text: { type: 'string', description: '议题短语 / 观点陈述句 / 材料引文' },
        body: { type: 'string', description: '内容体正文，仅观点可带' },
        attrs: { type: 'object', description: '投影属性（议题的 template 在这里）' },
        source: {
          type: 'object',
          description: '材料的出处，必填且二选一：{chunk_id} 库内锚 / {label} 自由出处',
          properties: {
            chunk_id: { type: 'string', description: '原样抄自 search_library 的命中' },
            label: { type: 'string', description: '自由文本出处，如「2026-08-24 与 AI 讨论中的整理」' },
          },
        },
        temp_id: { type: 'string', description: '给这个新节点起的临时名字，同批后续 op 可引用它' },
      },
      ['parent_id', 'text'],
    ),
    outlineOp('remove', '删节点：连同整棵子树与它身上的链接一起删', { node_id: NODE_REF }, ['node_id']),
    outlineOp(
      'update',
      '改内容不动位置；材料的出处锚不可改（传 source 会报错）',
      {
        node_id: NODE_REF,
        text: { type: 'string', description: '改写后的文本' },
        body: { description: '内容体正文，仅观点；传 null 清空' },
        confidence: { type: 'string', enum: ['confirmed', 'doubtful', 'pending'], description: '确信度，仅观点' },
        attrs: { type: 'object', description: '投影属性，与原有的浅合并' },
      },
      ['node_id'],
    ),
    outlineOp(
      'move',
      '同层调顺序或同层换父（观点换议题、材料换观点）；不能跨层变身',
      { node_id: NODE_REF, new_parent_id: { description: '新父节点；缺省 = 不换父' }, after_id: { description: '排在同层这个节点后面' } },
      ['node_id'],
    ),
    outlineOp(
      'merge',
      '把 from 并进 into（子节点与链接归拢去重）；仅议题 / 观点，材料不能合并',
      { into_node_id: NODE_REF, from_node_id: NODE_REF, new_text: { type: 'string', description: '合并后的新文本，可选' } },
      ['into_node_id', 'from_node_id'],
    ),
    outlineOp(
      'split',
      '拆成恰好两份，原有子节点由发起方分配（不重不漏）；仅议题 / 观点',
      {
        node_id: NODE_REF,
        into: {
          type: 'array',
          description: '恰好两项',
          items: {
            type: 'object',
            properties: {
              text: { type: 'string', description: '拆出来这一份的文本' },
              child_ids: { type: 'array', items: { type: 'string' }, description: '分到这一份的子节点 id' },
            },
            required: ['text', 'child_ids'],
          },
        },
      },
      ['node_id', 'into'],
    ),
    outlineOp(
      'link',
      '给两个观点拉一条链接（只在观点↔观点之间）',
      {
        a: NODE_REF,
        b: NODE_REF,
        kind: { type: 'string', enum: ['conflict', 'contrast'], description: 'conflict 冲突 / contrast 对比' },
        note: { type: 'string', description: '一句说明，画布上即连线标注' },
      },
      ['a', 'b', 'kind'],
    ),
    outlineOp(
      'unlink',
      '断掉一条链接',
      { a: NODE_REF, b: NODE_REF, kind: { type: 'string', enum: ['conflict', 'contrast'], description: '要断的那种链接' } },
      ['a', 'b', 'kind'],
    ),
  ],
};

/**
 * 对外七件工具：五件只读（无头侧本地执行），import_article 与 revise_outline
 * **会真实写入用户的数据**（无头侧转发给在跑的 app，见 packages/mcp）。
 *
 * 顺序即用法顺序：browse_library 找到书 / 主题 → search_library 在正文里检索 →
 * read_source_context 读命中处的上下文 → read_excerpts 读用户自己写的卡片；
 * 找到料之后 read_outline 看这个主题整理到哪儿了 → revise_outline 把这一轮想清楚的东西砌进去。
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
  {
    name: 'read_outline',
    description: doc('read_outline'),
    inputSchema: {
      type: 'object',
      properties: {
        topic_id: { type: 'string', description: '主题 id，原样抄自 browse_library 的主题总览' },
      },
      required: ['topic_id'],
    },
  },
  {
    name: 'revise_outline',
    description: doc('revise_outline'),
    inputSchema: {
      type: 'object',
      properties: {
        topic_id: { type: 'string', description: '要修订的主题 id，原样抄自 browse_library / read_outline' },
        note: {
          type: 'string',
          description: '这一版干了什么的一句人话说明，必填；进版本历史，用户回滚时靠它认版本',
        },
        ops: {
          type: 'array',
          description: '这一批原语，整批原子：有一条不合法整批都不生效',
          items: OUTLINE_OP_SCHEMA,
        },
      },
      required: ['topic_id', 'note', 'ops'],
    },
  },
];

/** 工具名清单（分发时的白名单与错误文案用） */
export const MCP_TOOLS = TOOLS.map(tool => tool.name) as readonly string[];

/** 五件只读工具：无头侧（app 关着）也能本地执行的那几件 */
export const READONLY_MCP_TOOLS = [
  'browse_library',
  'search_library',
  'read_source_context',
  'read_excerpts',
  'read_outline',
] as const;
