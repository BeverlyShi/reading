/**
 * aiChatRegisterToolDef.ts — update_research_state 工具定义
 */

export function defineRegisterTool(): object {
  return {
    type: 'function',
    function: {
      name: 'update_research_state',
      description:
        '登记本轮研究进展：提交子问题清单全量、新增证据。每轮必须调用。' +
        '【纪律】quote 必须逐字复制自原文段落，不得改写/概括，程序会校验，不逐字会被丢弃；' +
        '不确定支撑关系就不登记；无新证据也要提交 questions 状态。',
      parameters: {
        type: 'object',
        properties: {
          new_evidence: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                source_para: {
                  type: 'integer',
                  description: '【段落 N】的 N（此前工具结果里的段落编号）',
                },
                quote: {
                  type: 'string',
                  description:
                    '逐字复制自该段落原文的片段（禁止改写/概括）。' +
                    '规范化后必须是原文的子串，否则被校验拒绝并计入拒绝统计。',
                },
                supports: {
                  type: 'array',
                  items: { type: 'string' },
                  description: '该证据支撑的子问题 id 列表（如 ["Q1", "Q2"]）',
                },
              },
              required: ['source_para', 'quote', 'supports'],
            },
            description: '本轮新增证据',
          },
          questions: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: {
                  type: 'string',
                  description: '问题编号（Q1, Q2, ...）',
                },
                text: {
                  type: 'string',
                  description: '问题文本',
                },
                status: {
                  type: 'string',
                  enum: ['open', 'supported', 'partial', 'no_coverage'],
                  description:
                    'open=待检索 | supported=已支撑 | partial=部分支撑 | no_coverage=书中无相关内容',
                },
                missing: {
                  type: 'string',
                  description: 'partial 时缺什么（可选）',
                },
              },
              required: ['id', 'text', 'status'],
            },
            description: '全量子问题清单（每轮需完整输出）',
          },
          conflicts: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                a: {
                  type: 'integer',
                  description: '证据 E id（如 1, 2, 3...）',
                },
                b: {
                  type: 'integer',
                  description: '证据 E id',
                },
                note: {
                  type: 'string',
                  description: '观点分歧说明（可选）',
                },
              },
              required: ['a', 'b'],
            },
            description: '已登记证据间的冲突关系（可选）',
          },
        },
        required: ['new_evidence', 'questions'],
      },
    },
  };
}
