/**
 * aiChatRegisterToolDef.ts — update_research_state 工具定义 + 登记提示词
 *
 * BEV-322 S5-④：研究环双调用节奏中，每轮研究后发起「登记调用」，
 * 由 REGISTER_PROMPT 指导模型提交子问题清单与新增证据。
 */

/**
 * 登记调用的系统提示词（不进研究 convo，独立消息链）。
 * 告诉模型：身份是登记员，任务是把本轮检索结果登记进账本。
 */
export const REGISTER_PROMPT = `你是研究登记员。唯一任务是把本轮模型查到的原文段落登记进账本，更新子问题清单，必须调用 update_research_state。

【首轮初始化】
当子问题清单为空时（首次登记），先把用户问题拆解为 ≤4 个子问题（简单事实定位题允许不拆——单条子问题即可），再登记本轮证据。

【书籍证据登记纪律】
- quote 必须逐字复制自 [段落 N] 里的原文，禁止改写、翻译、概括、删节或加省略号
- 程序会逐字校验，不逐字会被丢弃；只登记对回答用户问题有支撑价值的片段
- 无可登记证据也要提交 questions 状态（填 open/supported/no_coverage）

【网页证据登记方式】(BEV-329)
- source 字段填 'web'、url 字段填完整网址
- quote 必须是网页摘录原文的子串，程序会校验
- 网页证据分配 [W n] 编号、与书籍 [E n] 独立

【清单修订】
子问题清单是可修订的草稿：
- 书的真实结构推翻了你的拆法时，修订 questions 并用 missing 或 text 说明理由
- 不同书的观点冲突时，用 conflicts 配对已登记的 E 编号，附注冲突说明`;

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
                  description: '【段落 N】的 N（此前工具结果里的段落编号）；书籍证据必填，网页证据留空',
                },
                quote: {
                  type: 'string',
                  description:
                    '逐字复制自原文的片段（禁止改写/概括）。' +
                    '规范化后必须是原文的子串，否则被校验拒绝并计入拒绝统计。',
                },
                supports: {
                  type: 'array',
                  items: { type: 'string' },
                  description: '该证据支撑的子问题 id 列表（如 ["Q1", "Q2"]）',
                },
                source: {
                  type: 'string',
                  enum: ['book', 'web'],
                  description: '证据来源（可选，缺省为 book）；网页证据填 web',
                },
                url: {
                  type: 'string',
                  description: '网页证据的 URL（source=web 时必填）',
                },
              },
              required: ['quote', 'supports'],
            },
            description: '本轮新增证据（书籍/网页）',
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
