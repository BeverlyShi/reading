/**
 * agent/tools.ts — 三件工具的 OpenAI function schema + 政策过滤（硬切阶段 1）
 *
 * 工具描述是模型唯一的使用说明书，措辞即契约：说清「什么时候用」「参数从哪来」，
 * 比在 system prompt 里补一段规矩更有效（模型读 schema 的时机就是它要调用的时机）。
 *
 * 政策过滤只做减法，不做改写：book_only 会话直接不给联网工具，单书会话不给 bookId 旋钮——
 * 让模型看不到不该用的口子，好过让它调用后再吃一个结构化拒绝。
 */

import type { AgentToolPolicy } from './types';

export const SEARCH_BOOK = 'search_book';
export const SEARCH_WEB = 'search_web';
export const FETCH_URL = 'fetch_url';
export const READ_EVIDENCE = 'read_evidence';

function searchBookTool(multiBook: boolean): object {
  return {
    type: 'function',
    function: {
      name: SEARCH_BOOK,
      description: '在用户书架中本次可检索的书内做语义检索，返回最相关的段落片段（含书名与章节标题）。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索问题或关键词，用书里会出现的说法，而不是提问原句' },
          ...(multiBook
            ? {
                bookId: {
                  type: 'string',
                  description:
                    '把本次检索定向到某一本书。仅当可检索的书有多本、且你确定答案只在其中一本里时才传；'
                    + '取值必须是系统给出的可选书 id 之一，不要自己编造。留空则在全部可检索的书内搜。',
                },
              }
            : {}),
        },
        required: ['query'],
      },
    },
  };
}

function searchWebTool(): object {
  return {
    type: 'function',
    function: {
      name: SEARCH_WEB,
      description: '联网搜索，获取实时信息或书外知识。结果附带来源 URL 与发布时间（如有）。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词' },
          topic: {
            type: 'string',
            enum: ['general', 'news', 'finance'],
            description: '搜索领域，默认 general；时事用 news，行情/财报用 finance',
          },
          freshness: {
            type: 'string',
            enum: ['day', 'week', 'month', 'year'],
            description: '时效性过滤，只在问题确实要求「最近」时才传',
          },
        },
        required: ['query'],
      },
    },
  };
}

function fetchUrlTool(): object {
  return {
    type: 'function',
    function: {
      name: FETCH_URL,
      description: '抓取指定网页的全文内容，用于把搜索摘要展开成原文（页面过长会被截断，截断会如实告知）。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '要抓取的网页 URL，通常取自 search_web 结果' },
        },
        required: ['url'],
      },
    },
  };
}

function readEvidenceTool(): object {
  return {
    type: 'function',
    function: {
      name: READ_EVIDENCE,
      description:
        '取回之前某次检索的完整原文。上下文变长后，较早的检索结果会被压缩成一条回执（只剩摘要与证据编号）；'
        + '当你需要那次结果的逐字原文（例如要引用其中一句）时用它，参数取回执里写明的 toolCallId。'
        + '它只是把你自己已经拿到过的东西再看一遍，不是新的检索，不消耗检索次数。',
      parameters: {
        type: 'object',
        properties: {
          toolCallId: {
            type: 'string',
            description: '要取回的那次调用的 toolCallId，必须原样抄自回执，不要自己编造',
          },
        },
        required: ['toolCallId'],
      },
    },
  };
}

/**
 * 按本次运行的政策裁出模型可见的工具列表。
 *
 * readEvidence 只在本轮**真的压过东西之后**才由驱动器打开：一轮都没压就把它摆上来，
 * 只会诱导模型去调一个没有任何回执可指的工具，白烧一轮。
 */
export function buildAgentTools(
  policy: AgentToolPolicy,
  opts: { readEvidence?: boolean } = {},
): object[] {
  const tools: object[] = [searchBookTool(policy.multiBook)];
  if (policy.webAllowed) {
    tools.push(searchWebTool(), fetchUrlTool());
  }
  if (opts.readEvidence) tools.push(readEvidenceTool());
  return tools;
}

/**
 * 同一套判据下的工具名清单（不带 schema）。执行器的「未知工具」兜底文案照它生成——
 * 那句话里写死三件工具时，压缩之后 read_evidence 明明可用却被说成不存在，模型据此
 * 判定回读不通、转头重新检索一遍。判据与 buildAgentTools 保持一致由单测对拍。
 */
export function agentToolNames(
  policy: Pick<AgentToolPolicy, 'webAllowed'>,
  opts: { readEvidence?: boolean } = {},
): string[] {
  const names = [SEARCH_BOOK];
  if (policy.webAllowed) names.push(SEARCH_WEB, FETCH_URL);
  if (opts.readEvidence) names.push(READ_EVIDENCE);
  return names;
}
