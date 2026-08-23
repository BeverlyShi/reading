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
export const FIND_BOOKS = 'find_books';
export const SEARCH_WEB = 'search_web';
export const FETCH_URL = 'fetch_url';
export const READ_EVIDENCE = 'read_evidence';
export const READ_CONVERSATION = 'read_conversation';
export const IMPORT_TO_BOOKSHELF = 'import_to_bookshelf';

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
                    '把本次检索定向到某一本书。**问题指向某一本书时就传它**（用户正在读的那本、'
                    + '问题里点名的那本、上文建议优先搜的那本）；只有确实要跨书比较、或不确定答案'
                    + '在哪本里时才留空。取值必须是系统给出的可选书 id 之一，不要自己编造。'
                    + '留空会在全部可检索的书内搜，命中会更杂。',
                },
              }
            : {}),
        },
        required: ['query'],
      },
    },
  };
}

function findBooksTool(): object {
  return {
    type: 'function',
    function: {
      name: FIND_BOOKS,
      description:
        '按书名、作者或关键词在用户书架中查书，返回匹配的书目与 bookId。'
        + '书架清单只列出了一部分书，要检索不在当前清单里的书时，先用它拿到 bookId 再调 search_book。'
        + '查不到时换更短或不同的关键词重试。它只翻书目、不读正文，不是检索，不消耗检索次数。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '书名、作者名或书名里的关键词；词给得越少命中面越宽',
          },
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

function readConversationTool(): object {
  return {
    type: 'function',
    function: {
      name: READ_CONVERSATION,
      description:
        '回查本次会话的历史消息。当用户问起「之前聊过什么」「我问过哪些问题」，'
        + '或你需要回顾比上下文里更早的对话时使用；按时间倒序分页返回（最新在前），'
        + '每条带消息 id、角色与时间。它读的是本次会话自己的记录，不是检索，不消耗检索次数。',
      parameters: {
        type: 'object',
        properties: {
          before: {
            type: 'string',
            description:
              '翻页游标：某条消息的 id，取比它更早的消息。原样抄自上一页结果，不要自己编造；'
              + '留空则从最新一条开始',
          },
          limit: {
            type: 'number',
            description: '本页返回几条，默认 20，最多 50',
          },
        },
        required: [],
      },
    },
  };
}

function importToBookshelfTool(): object {
  return {
    type: 'function',
    function: {
      name: IMPORT_TO_BOOKSHELF,
      description:
        '把网页链接或本地文件导入用户的书架，落成一本可检索的内容，并自动归入主题。'
        + '仅当用户明确表示要「导入 / 收藏 / 加到书架」时才调用；'
        + '用户只是发来一个链接、没说要做什么时，先问清楚他是想导入书架还是让你读一读，不要擅自导入。'
        + '想读内容聊内容用 fetch_url，那条路不落书架。支持一次传多条，会依次导入后汇总。',
      parameters: {
        type: 'object',
        properties: {
          sources: {
            type: 'array',
            description: '要导入的来源，按用户给出的顺序排列',
            items: {
              type: 'object',
              properties: {
                kind: {
                  type: 'string',
                  enum: ['url', 'file'],
                  description: 'url = 网页/播客链接；file = 用户附件里的本地文件',
                },
                value: {
                  type: 'string',
                  description:
                    '完整网页地址，或用户附件里给出的文件绝对路径。必须原样抄自用户消息，不要自己拼路径',
                },
                name: { type: 'string', description: '展示名（可选），通常就是附件的文件名' },
              },
              required: ['kind', 'value'],
            },
          },
        },
        required: ['sources'],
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
  // 只取真正裁工具的那几位：extractionTurn 切的是 prompt 详略，与工具清单无关
  policy: Omit<AgentToolPolicy, 'extractionTurn'>,
  opts: { readEvidence?: boolean } = {},
): object[] {
  // 查书架不受任何政策管辖：它只读书目、不取材料，book_only 与单书会话照样要能问「书架上有没有 X」
  const tools: object[] = [searchBookTool(policy.multiBook), findBooksTool()];
  if (policy.webAllowed) {
    tools.push(searchWebTool(), fetchUrlTool());
  }
  // 回查自家会话记录不受来源政策管辖：book_only 限制的是「去哪里取外部材料」，
  // 不是「能不能想起自己刚才说过什么」
  tools.push(readConversationTool());
  // 导入不受**来源**政策管辖（book_only 的用户照样可以拖一本 PDF 进来说「导入」），但受
  // importAllowed 管辖：本轮用户既没给附件也没给链接时它没有任何作用对象，摆出去只会诱导
  // 模型凭空编一个来源，然后吃一个 import_denied 白花一轮
  if (policy.importAllowed) tools.push(importToBookshelfTool());
  if (opts.readEvidence) tools.push(readEvidenceTool());
  return tools;
}

/**
 * 同一套判据下的工具名清单（不带 schema）。执行器的「未知工具」兜底文案照它生成——
 * 那句话里写死三件工具时，压缩之后 read_evidence 明明可用却被说成不存在，模型据此
 * 判定回读不通、转头重新检索一遍。判据与 buildAgentTools 保持一致由单测对拍。
 */
export function agentToolNames(
  policy: Pick<AgentToolPolicy, 'webAllowed' | 'importAllowed'>,
  opts: { readEvidence?: boolean } = {},
): string[] {
  const names = [SEARCH_BOOK, FIND_BOOKS];
  if (policy.webAllowed) names.push(SEARCH_WEB, FETCH_URL);
  names.push(READ_CONVERSATION);
  if (policy.importAllowed) names.push(IMPORT_TO_BOOKSHELF);
  if (opts.readEvidence) names.push(READ_EVIDENCE);
  return names;
}

/**
 * 动作类工具：调用即改变用户的数据，做错了会留痕。
 *
 * 取材类（检索 / 读页 / 回读 / 回查会话）做错了不留痕，所以护栏对它们的口径是「换个说法再试」；
 * 对动作类那句话是**在劝模型再写一次**，必须分开（见 guards.ts 的去重文案）。
 *
 * 刻意只做一个集合、不做 `kind` 枚举：下一个动作工具（删书 / 改主题 / 导出）继承不了导入这
 * 四条纪律——「要有作用对象才下发」对删书是「书架非空」，「来源验真」对删书更无从谈起。
 * 现在把纪律钉在枚举上，第二个动作工具来时大概率要拆。等它真出现，seam 自己会显形。
 */
export const ACTION_TOOLS: ReadonlySet<string> = new Set([IMPORT_TO_BOOKSHELF]);
