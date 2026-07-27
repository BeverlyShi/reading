/**
 * research/toolDefinitions.ts — 首轮工具集（BEV-369）
 *
 * 唯一真值：模型经原生 function-calling 注册这 6 个工具，路由规则与使用约束一律写在
 * description 里，system prompt 不得重复罗列（见 probe/systemPrompt.ts 顶部注释）。
 * 后续 BEV-371/372 的研究环检索调用（search_books/search_web 的真正执行）复用同一份定义。
 */

import type { SourceConstraint } from '../protocol';

const ANSWER_DIRECT_DESCRIPTION = [
  '直接作答，不检索新证据。仅用于无需获得新证据即可完整回答的任务：寒暄、感谢、告别、',
  '改写/压缩/翻译/调整格式、只解释或整理用户已提供或选中的文本、头脑风暴与非事实性创作、',
  '或答案明确来自应用固定能力说明的问题。',
  '不得仅因为你"记得"或"认为自己知道"答案就调用本工具——只要问题依赖需要验证的事实、',
  '书籍具体内容或最新信息，就不属于此类，应改用 begin_research 或 report_restricted。',
  '不得与 search_books / search_web 同轮调用。',
].join('');

const REQUEST_CLARIFICATION_DESCRIPTION = [
  '当用户问题指代的对象或范围存在实质歧义、且不同理解会导致回答内容或检索范围不同时调用。',
  '只询问当前必须澄清的一件事，不得罗列多个问题。',
  '不得与 search_books / search_web 同轮调用。',
].join('');

const REPORT_RESTRICTED_DESCRIPTION = [
  '当问题需要获得新证据、但用户已明确要求不检索（例如"不要搜索""不要查书或联网"）且该限制仍有效时调用。',
  '本工具不携带任何参数。不得与 search_books / search_web 同轮调用。',
].join('');

const BEGIN_RESEARCH_DESCRIPTION = [
  '当问题需要获得新证据、且检索未被用户禁止时调用，启动研究。',
  '鼓励在同一轮附带 1～3 个最关键的检索调用（search_books / search_web）：',
  '按"当前缺什么独立证据"组织检索，不要把问题句子里的每个名词都机械拆成一次检索；',
  '简单的单跳问题默认只发起 1 个检索调用。',
  '首轮只发起首批最关键的证据缺口，不要预测总共需要几轮、也不要穷举所有可能的子问题——',
  '后续缺口留给研究环在下一轮再发起。',
].join('');

const SEARCH_BOOKS_DESCRIPTION = [
  '在书籍正文中做语义检索，取回与查询相关的原文片段。',
  '只能与 begin_research 同轮调用，或在研究已经开始后使用。',
].join('');

const SEARCH_WEB_DESCRIPTION = [
  '联网检索，取回与查询相关的网页结果。',
  '只能与 begin_research 同轮调用，或在研究已经开始后使用。',
].join('');

export const FIRST_TURN_TOOLS: object[] = [
  {
    type: 'function',
    function: {
      name: 'answer_direct',
      description: ANSWER_DIRECT_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          answerDraft: {
            type: 'string',
            description: '基于现有上下文给出的完整答案草稿',
          },
          basis: {
            type: 'string',
            enum: ['conversation', 'transformation', 'provided_text', 'creative', 'system_context'],
            description: [
              'conversation=寒暄/感谢/告别或谈论对话本身；',
              'transformation=改写/压缩/翻译/调整现有内容格式；',
              'provided_text=仅解释或整理用户已提供或选中的文本；',
              'creative=头脑风暴/创作/生成问题或非事实性推理；',
              'system_context=答案明确存在于应用固定能力说明中',
            ].join(''),
          },
        },
        required: ['answerDraft', 'basis'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'request_clarification',
      description: REQUEST_CLARIFICATION_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            description: '向用户提出的单个澄清问题',
          },
          candidateRefs: {
            type: 'array',
            items: { type: 'string' },
            description: 'available_refs 中至少两个可能的指代候选 ref，供用户选择',
          },
        },
        required: ['question', 'candidateRefs'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'report_restricted',
      description: REPORT_RESTRICTED_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'begin_research',
      description: BEGIN_RESEARCH_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          resolvedQuestion: {
            type: 'string',
            description: [
              '完成指代消解后的独立问题：把"它/这本书/上面提到的"等指代替换为明确对象，',
              '写清用户明确提出的来源限制，使问题脱离聊天记录也能独立理解；',
              '不得补充用户未提出的分析维度、前提或子问题。',
            ].join(''),
          },
          resolvedScope: {
            type: 'object',
            properties: {
              refs: {
                type: 'array',
                items: { type: 'string' },
                description: '问题涉及的资源 ref，只能取自 available_refs；不限定范围时给空数组',
              },
            },
            required: ['refs'],
          },
          sourceConstraint: {
            type: 'object',
            properties: {
              mode: {
                type: 'string',
                enum: ['none', 'book_only', 'web_required', 'no_retrieval'],
                description: [
                  'none=无限制；book_only=只根据书内内容；web_required=必须联网；',
                  'no_retrieval=不得检索（本工具下应极少出现——需要证据却被禁止检索时应调用 report_restricted）',
                ].join(''),
              },
            },
            required: ['mode'],
          },
        },
        required: ['resolvedQuestion', 'resolvedScope', 'sourceConstraint'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_books',
      description: SEARCH_BOOKS_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索用的查询语句' },
          targetRefs: {
            type: 'array',
            items: { type: 'string' },
            description: '限定检索范围的书籍 ref（可选，取自 available_refs）',
          },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_web',
      description: SEARCH_WEB_DESCRIPTION,
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索用的查询语句' },
          freshness: {
            type: 'string',
            enum: ['day', 'week', 'month', 'year'],
            description: '时效性过滤（可选）',
          },
        },
        required: ['query'],
      },
    },
  },
];

const SOURCE_CONSTRAINT_LABELS: Record<SourceConstraint['mode'], string> = {
  none: '无',
  book_only: '仅书内',
  web_required: '必须联网',
  no_retrieval: '不检索',
};

/**
 * begin_research 的 tool_result 文本：冻结确认 + 预算首次披露。
 * 真正接进 transcript 是 BEV-372；本 issue 只实现并单测这个纯函数。
 */
export function buildBeginResearchToolResult(args: {
  scopeLabels: string[];
  sourceConstraint: SourceConstraint;
  budget: { searchCalls: number; pageReads: number };
}): string {
  const scope = args.scopeLabels.length > 0 ? args.scopeLabels.join('、') : '不限定';
  const constraint = SOURCE_CONSTRAINT_LABELS[args.sourceConstraint.mode];
  return `研究已开始。范围：${scope}。来源约束：${constraint}。`
    + `剩余预算：搜索 ${args.budget.searchCalls} 次，读页 ${args.budget.pageReads} 次。`;
}
