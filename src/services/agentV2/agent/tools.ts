/**
 * agent/tools.ts — 三件工具的 OpenAI function schema + 政策过滤（硬切阶段 1）
 *
 * 工具描述是模型唯一的使用说明书，措辞即契约：说清「什么时候用」「参数从哪来」，
 * 比在 system prompt 里补一段规矩更有效（模型读 schema 的时机就是它要调用的时机）。
 *
 * 政策过滤只做减法，不做改写：book_only 会话直接不给联网工具，单书会话不给 bookId 旋钮——
 * 让模型看不到不该用的口子，好过让它调用后再吃一个结构化拒绝。
 */

import { CHANGE_OP_TYPES } from '../../canvas/changePlan';
import { MATERIAL_ROLES, REL_TYPES } from '../../canvas/types';
import type { AgentToolPolicy } from './types';

export const SEARCH_BOOK = 'search_book';
export const FIND_BOOKS = 'find_books';
export const SEARCH_WEB = 'search_web';
export const FETCH_URL = 'fetch_url';
export const READ_EVIDENCE = 'read_evidence';
export const READ_CONVERSATION = 'read_conversation';
export const IMPORT_TO_BOOKSHELF = 'import_to_bookshelf';
export const READ_OUTLINE = 'read_outline';
export const SUBMIT_CANVAS_CHANGE_PLAN = 'submit_canvas_change_plan';
export const WRITE_ARTICLE = 'write_article';

/** 详情档单次可展开的节点数上限（PRD 13.7「每次少量」）。 */
export const READ_OUTLINE_MAX_NODES = 8;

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

function readOutlineTool(): object {
  return {
    type: 'function',
    function: {
      name: READ_OUTLINE,
      description:
        '读取目标研究主题的大纲结构，用于判断本次提炼的内容该放在哪里、和哪些既有观点是同一个判断。'
        + '不传 nodeIds 时返回**骨架**：章节、每个观点的完整陈述句、问题的问题句、层级与顺序、'
        + '待整理区一览、当前大纲版本号 outlineVersion，以及每个节点的材料数、关系数、是否被用户改过；'
        + '骨架**不含任何材料正文**——观点陈述本身就是比较与定位的依据，绝大多数落位判断读骨架就够。'
        + '只有三种情况才传 nodeIds 展开详情：给某个既有观点补材料前查重、融合材料前要读原文、'
        + '两句陈述拿不准是不是同一个判断需要用材料核实。不要每次都拉详情。',
      parameters: {
        type: 'object',
        properties: {
          topicId: {
            type: 'string',
            description: '目标研究主题的 id，原样抄自系统给出的主题 id，不要自己编造',
          },
          nodeIds: {
            type: 'array',
            description:
              `要展开详情的观点 / 问题 id，原样抄自骨架结果，一次最多 ${READ_OUTLINE_MAX_NODES} 个；`
              + '不传即读骨架',
            items: { type: 'string' },
          },
        },
        required: ['topicId'],
      },
    },
  };
}

function submitCanvasChangePlanTool(): object {
  return {
    type: 'function',
    function: {
      name: SUBMIT_CANVAS_CHANGE_PLAN,
      description:
        '把本次提炼的全部改动打包成一份变更计划提交，由系统校验、重算风险并写入大纲。'
        + '判断做完就提交，一次任务只提交一次：新建章节 / 观点 / 问题、补材料、融合材料、挂载、改写、移动'
        + '全部写进同一份 operations，不要分几次交（后面的操作常挂在前面新建的节点上，拆开就断了）。'
        + '回执会告诉你哪些已直接写入、哪些转为等用户确认、哪些被驳回，还有一段 summary——'
        + '照 summary 向用户汇报，不要自己另算数字。校验失败是**整批驳回**（对象不存在、版本过期、'
        + '临时代号引用不闭合都算）：按驳回原因修正后把整份计划重新提交一次，不要只补交缺的那几条。',
      parameters: {
        type: 'object',
        properties: {
          topicId: {
            type: 'string',
            description: '目标研究主题的 id，原样抄自系统给出的主题 id，不要自己编造',
          },
          basedOnVersion: {
            type: 'number',
            description:
              '这份计划依据的大纲版本号，原样抄自 read_outline 返回的 outlineVersion。'
              + '写入前系统会比对，版本过期整批驳回（届时重读大纲再改计划）',
          },
          sourceMessageIds: {
            type: 'array',
            description:
              '本次提炼依据的消息 id（你圈定的那段问答），原样抄自 read_conversation 结果或系统给出的范围；'
              + '系统会验真，必须属于本次会话',
            items: { type: 'string' },
          },
          operations: {
            type: 'array',
            description: '本次的全部操作，数组顺序即执行顺序',
            items: {
              type: 'object',
              properties: {
                op: {
                  type: 'string',
                  enum: CHANGE_OP_TYPES,
                  description:
                    '操作类型。什么时候用哪个：\n'
                    + '· create_chapter 新建章节｜rename_chapter 改章节标题｜reorder_chapter 调章节顺序\n'
                    + '· create_claim 新增观点节点｜create_question 新增问题节点（暂时给不出结论的写成问题）\n'
                    + '· rewrite_node 改写既有节点的陈述（还是那一个节点，只换说法）｜'
                    + 'convert_node_kind 观点与问题互转\n'
                    + '· move_node 改节点的父子关系或章节归属（把候选节点与既有节点调成父子关系时用它）｜'
                    + 'reorder_node 调同级顺序｜move_to_inbox 移入待整理区\n'
                    + '· delete_node 删除既有节点（它下面还挂着子节点时，先把子节点移走）\n'
                    + '· append_material 给某个叶子**新增**一条材料：只有这条内容与该叶子上已有的材料'
                    + '讲的不是同一个主题时才用它\n'
                    + '· fuse_materials **融合材料**：把两条以上讲同一主题的既有材料合成一条重新叙事的材料，'
                    + '允许分属不同节点——融合两个节点、或把两个节点调成父子关系时，双方叶子上的材料就用它合并。'
                    + '融合后的完整内容必须写进 content.block，只把两段原文拼在一起不算融合\n'
                    + '· merge_materials 同一个观点下的重复材料去重（同节点、纯粹重复才用它；'
                    + '跨节点或需要重新叙事一律用 fuse_materials）\n'
                    + '· rewrite_material 改写一条既有材料的内容（新内容并入某条既有材料、'
                    + '或某条材料被提升成节点后要改写留下的那条时用它）\n'
                    + '· move_material 把一条材料原样搬到另一个节点（内容一个字不改；'
                    + '叶子展开成父节点后旧材料的去向）\n'
                    + '· create_relationship 新增语义关系（因果 / 支撑 / 对比这类关系用它，'
                    + '不要伪装成父子层级）｜create_reference 建立指向观点主位置的轻量引用',
                },
                targetId: {
                  type: 'string',
                  description:
                    '涉及既有对象时的目标 id（既有观点 / 问题 / 章节 / 材料），原样抄自 read_outline 结果；'
                    + '材料类操作（移动材料 / 改写材料）填要动的那条材料的 id；'
                    + '融合 / 去重材料（fuse_materials / merge_materials）填由哪条材料承接融合结果，'
                    + '必须是 materialIds 里的一条',
                },
                ref: {
                  type: 'string',
                  description:
                    '新建类操作的计划内临时代号（如 c1），供后面的操作用 parentRef / toRef / afterRef 引用'
                    + '刚建出来的这个对象。只在新建类操作里给，不要写成真实 id，也不要自己编 id',
                },
                parentRef: {
                  type: 'string',
                  description: '挂载位置：既有章节 / 观点的真实 id，或本计划内的临时代号；'
                    + '移动材料时填这条材料要搬去的那个节点；'
                    + '融合材料（fuse_materials）时填融合后那条材料要落在哪个节点',
                },
                content: {
                  type: 'object',
                  description: '本次操作要写的新内容，按操作类型填其中需要的几项',
                  properties: {
                    text: {
                      type: 'string',
                      description: '观点陈述 / 问题陈述 / 章节标题；'
                        + '材料类操作（补充 / 改写 / 融合材料）优先用 block 给结构化内容，'
                        + '只有实在没有结构可言时才退回这里填一段纯文本',
                    },
                    block: {
                      type: 'object',
                      description:
                        '材料的内容积木（补充材料 / 改写材料 / 融合材料 / 去重材料时给）：'
                        + '一条材料 = 一个主题 = 一个积木。'
                        + '选型看内容自身的结构——有先后 / 因果的链条 → timeline；并列的支撑点 → list；'
                        + '两方或多方对照 → table；原文措辞本身有价值 → quote；其余成段论述、以及拿不准 → text。'
                        + '融合材料（fuse_materials）时这里**必须**给融合后的完整积木，不给会被驳回；'
                        + '去重材料（merge_materials）不给则由系统按原顺序拼接两条原文。'
                        + '结构填得不完整不会整批驳回，系统会降级成文本积木保住内容——但那样就丢了形态，能填对就填对。'
                        + '提取时不得丢名目——原文里每一项自带的名称 / 序号 / 主语（如「第一板块」「H 章」）'
                        + '必须保留进对应字段，不能只留说明文字。',
                      properties: {
                        type: {
                          type: 'string',
                          enum: ['text', 'list', 'table', 'timeline', 'quote'],
                          description: '积木形态：文本 / 清单 / 对比表 / 时间线 / 引用',
                        },
                        title: {
                          type: 'string',
                          description:
                            '材料的主题标题（必填，≤12 字的名词短语，如「兴奋剂—镇静剂循环」）。'
                            + '它是这条材料讲的那一个主题，也是你下次判断「新内容并入哪条材料」的比对依据',
                        },
                        content: {
                          type: 'string',
                          description: '正文：type=text 时是一段论述（≤120 字），type=quote 时是原文摘录',
                        },
                        items: {
                          type: 'array',
                          description: 'type=list 的并列条目，2~10 条，每条 ≤40 字；'
                            + '每条以名目开头、写成「名目：说明」（如「第一板块：讲怎么读一本书」），'
                            + '原文里的序号 / 名称不得丢，只写说明文字不算合格',
                          items: { type: 'string' },
                        },
                        headers: {
                          type: 'array',
                          description: 'type=table 的表头，≤4 列；第一列放各行的对象名'
                            + '（被对比的那一方叫什么，如「板块」「阶段」），其余列才是对比维度',
                          items: { type: 'string' },
                        },
                        rows: {
                          type: 'array',
                          description: 'type=table 的数据行，≤8 行；每行的格数与 headers 对齐；'
                            + '每行第一格填这一行的对象名（与第一列表头对应），不能留空或只写说明',
                          items: { type: 'array', items: { type: 'string' } },
                        },
                        steps: {
                          type: 'array',
                          description: 'type=timeline 的步骤，2~10 步，按先后排列',
                          items: {
                            type: 'object',
                            properties: {
                              time: {
                                type: 'string',
                                description: '阶段名 / 序号 / 时间点（如「第一板块」「第 3 周」）；'
                                  + '原文有名目就必须填，仅当真的无名可给才留空串',
                              },
                              label: { type: 'string', description: '这一步的内容，≤40 字' },
                            },
                            required: ['label'],
                          },
                        },
                        loop: {
                          type: 'string',
                          description: 'type=timeline 的回环说明：链末又回到链首时才给（如「睡眠更差，回到白天更疲惫」）',
                        },
                        source: { type: 'string', description: 'type=quote 的出处（可选）' },
                      },
                      required: ['type', 'title'],
                    },
                    role: {
                      type: 'string',
                      enum: MATERIAL_ROLES,
                      description: '材料对观点的作用（补材料时可给）；与 block 的形态正交，别用形态倒推角色',
                    },
                    relationType: {
                      type: 'string',
                      enum: REL_TYPES,
                      description: '语义关系类型（新增关系时必填）',
                    },
                    label: { type: 'string', description: '关系说明文字（可选）' },
                    toRef: { type: 'string', description: '关系 / 引用的另一端：既有观点 id 或计划内临时代号' },
                    materialIds: {
                      type: 'array',
                      description:
                        '要融合 / 去重的材料 id（至少两条）。fuse_materials 用它点名要合成一条的那几条材料，'
                        + '**允许分属不同节点**；merge_materials 用它点名同一个观点下的重复材料，'
                        + '跨节点会被驳回。融合后的内容用 block 给出一个完整积木，'
                        + '由 targetId 指定的那条承接（不指定则由顺序最前的那条承接）',
                      items: { type: 'string' },
                    },
                    nodeKind: {
                      type: 'string',
                      enum: ['claim', 'question'],
                      description: '观点与问题互转时的目标形态',
                    },
                    afterRef: {
                      type: 'string',
                      description: '排在哪个兄弟之后（既有 id 或计划内临时代号）；不给即排到末尾',
                    },
                    sourceMessageId: {
                      type: 'string',
                      description: '这条内容归纳自哪条消息，必须是 sourceMessageIds 里的一条',
                    },
                  },
                },
                reason: {
                  type: 'string',
                  description: '这一条为什么这么改（一句话，会原样展示给用户）',
                },
              },
              required: ['op', 'reason'],
            },
          },
        },
        required: ['topicId', 'basedOnVersion', 'sourceMessageIds', 'operations'],
      },
    },
  };
}

/**
 * 把大纲写成文章。
 *
 * 刻意只给两个旋钮，**没有 topicId**：目标研究主题由入口冻结（同大纲两件工具的口径，模型
 * 自报的主题一律不采信），而这件工具调用即在画布上落产出物——给它一个指向别的主题的口子，
 * 抄错一个字就是把文章写进别人的主题里。范围与写作指示才是模型该定的两件事。
 */
function writeArticleTool(): object {
  return {
    type: 'function',
    function: {
      name: WRITE_ARTICLE,
      description:
        '把当前研究主题的大纲写成一篇文章，并作为产出物落到画布上。'
        + '用户要求「基于大纲/画布生成文章」「把这一章写成文章」、且范围已经明确时调用它；'
        + '范围不明确（不知道是整份大纲还是某一章）就先用 read_outline 读骨架，'
        + '在对话里和用户确认清楚再调，**不要自行猜测范围**。'
        + '材料由系统按范围自动取（章序、观点序、层级、材料与语义关系都会给到写作侧），'
        + '所以调它之前不需要用 read_outline 展开节点详情。'
        + '生成完成后产出物会作为一个节点出现在画布上，用户点开即可阅读；'
        + '同一范围重复生成会覆盖更新原来那篇，不会多出一篇。'
        + '回执只报结果（范围、字数、是否中断），照它向用户简短确认即可，不要把文章全文复述进对话。',
      parameters: {
        type: 'object',
        properties: {
          islandId: {
            type: 'string',
            description:
              '只写某一章时传这一章的 id，原样抄自 read_outline 骨架结果里的章节 id，不要自己编造；'
              + '不传即写整份大纲',
          },
          instruction: {
            type: 'string',
            description:
              '用户对这篇文章的风格 / 内容要求的忠实转述（如「口语化一点」「重点展开第二章」）；'
              + '用户没提就不要传，也不要自己替他加要求',
          },
        },
        required: [],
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
  // 大纲三件工具同判据：本轮没有目标研究主题时它们没有作用对象（见 types.ts outlineAllowed）。
  // 判据挂 policy 而不是 opts——压缩后重建清单只拿得到 policy，挂 opts 会让它们中途消失。
  // write_article 同判据：它写的就是这个主题的大纲，没有主题连范围都无从谈起
  if (policy.outlineAllowed) tools.push(readOutlineTool(), submitCanvasChangePlanTool(), writeArticleTool());
  if (opts.readEvidence) tools.push(readEvidenceTool());
  return tools;
}

/**
 * 同一套判据下的工具名清单（不带 schema）。执行器的「未知工具」兜底文案照它生成——
 * 那句话里写死三件工具时，压缩之后 read_evidence 明明可用却被说成不存在，模型据此
 * 判定回读不通、转头重新检索一遍。判据与 buildAgentTools 保持一致由单测对拍。
 */
export function agentToolNames(
  policy: Pick<AgentToolPolicy, 'webAllowed' | 'importAllowed' | 'outlineAllowed'>,
  opts: { readEvidence?: boolean } = {},
): string[] {
  const names = [SEARCH_BOOK, FIND_BOOKS];
  if (policy.webAllowed) names.push(SEARCH_WEB, FETCH_URL);
  names.push(READ_CONVERSATION);
  if (policy.importAllowed) names.push(IMPORT_TO_BOOKSHELF);
  if (policy.outlineAllowed) names.push(READ_OUTLINE, SUBMIT_CANVAS_CHANGE_PLAN, WRITE_ARTICLE);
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
 *
 * 第二件写工具（submit_canvas_change_plan）来了，seam 果然显形：它同属「调用即改用户数据」，
 * 但导入那三条私货（次数上限、来源沙箱、去重拦截）它一条都不继承——所以 guards.ts 里按
 * 导入立的规矩改成按**工具名**判，本集合只保留「这是写操作」这一层语义。
 * 第三件（write_article：调用即在画布上落一个产出物节点）照此办理，去重的措辞同样按工具名分流。
 */
export const ACTION_TOOLS: ReadonlySet<string> = new Set([
  IMPORT_TO_BOOKSHELF, SUBMIT_CANVAS_CHANGE_PLAN, WRITE_ARTICLE,
]);
