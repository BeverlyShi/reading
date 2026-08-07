/**
 * research/toolDefinitions.ts — 首轮工具集（BEV-369）+ 研究阶段工具集（BEV-372/373）
 *
 * 唯一真值：模型经原生 function-calling 注册这些工具，路由规则与使用约束一律写在
 * description 里，system prompt 不得重复罗列（见 probe/systemPrompt.ts / research/researcherPrompt.ts
 * 顶部注释）。search_books/search_web 的工具对象在首轮与研究阶段两处复用同一份定义
 * （同一个对象引用，不重复声明），read_page（BEV-373）只在研究阶段出现，submit_answer
 * 是研究环收口的唯一出口。
 */

import type { ClosureReason, SourceConstraint } from '../protocol';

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
  '先判断证据目标：coverage 仅限指向**全书/全章结构**的问题，用 evidenceGoal=coverage——',
  '触发词例如"讲了什么/讲了啥/概括/概述/主要内容/目录/结构"；',
  '查找最相关的事实、原因、观点或数据用 evidenceGoal=relevance——',
  '"核心观点/主要主张是什么"属于此类：问的是作者的主张而非书的结构脉络，',
  '不得仅因问题提到"这本书"就误判为 coverage。',
  '"书里关于 X 是怎么讲/怎么说的""作者对 X 的看法"这类**主题/内容指向**问题同样判 relevance——',
  '问的是某个具体主题在书中怎么讲，不是全书结构脉络，即使措辞里带"这本书"也不改判。',
  '概览之外还带具体诉求时（如"这本书讲了什么，重点说下方法论"）仍判 coverage，',
  '并把该具体诉求原样保留进 resolvedQuestion，供研究环在骨架之上补做定向检索，不得只判 relevance 丢掉概览诉求。',
  'coverage 的首批目录/引言/精确章节/全文读取由代码执行，本轮不得附带检索调用，也不得提前猜后续语义 query。',
  '再判断问题复杂度：complexity=single_point 仅限单一概念定义、单一事实查询（如"什么是X"',
  '"Y的作者是谁"）；枚举/比较/综合/概览类诉求，或拿不准的情况，一律用 complexity=multi_part，',
  '不确定时优先选 multi_part——误判为 single_point 会让研究环预算过早收紧。',
  'relevance 必须在同一轮附带 1～3 个最关键的检索调用（search_books / search_web）：',
  '按"当前缺什么独立证据"组织检索，不要把问题句子里的每个名词都机械拆成一次检索；',
  '简单的单跳问题默认只发起 1 个检索调用。',
  '只要首个证据缺口的检索方向已经明确——无论是书内还是联网——就应当在本轮同时附带首批',
  '检索调用，不要留给研究环下一轮再发起。',
  '首轮只发起首批最关键的证据缺口，不要预测总共需要几轮、也不要穷举所有可能的子问题——',
  '后续缺口留给研究环在下一轮再发起。',
].join('');

const SEARCH_BOOKS_DESCRIPTION = [
  '在书籍正文中做语义检索，取回与查询相关的原文片段。',
  '只能与 begin_research 同轮调用，或在研究已经开始后使用。',
  '部分结果附带 context_note [non-citable]：AI 生成的导航说明，只用于判断命中是否相关、',
  '覆盖了哪个语义角色（定义/原因/方案等），不是书籍原文——禁止从 context_note 生成',
  'citationQuotes 或事实性主张，citation quote 与事实主张只能取自候选正文本身。',
].join('');

const SEARCH_BOOKS_QUERY_DESCRIPTION = [
  '定义、原因、论证、观点、比较类问题：用一个完整自然短句并保留疑问词（为什么/如何/是什么），',
  '不要把疑问句和关键词标签硬拼在一起——反例："What is Busy Brain definition"、',
  '"X meaning explained"、"开源模型毫无价值 理由"；正例：How does the book define ',
  '"Busy Brain"?、"作者为什么认为开源模型毫无价值"。只有查专名、数字、逐字出处定位这类',
  '不需要语义理解的检索才允许用带主体的紧凑关键词串（如"检视阅读 类型 做法"）。',
  'query 要描述当前尚缺的哪一份证据，不要机械复述用户问题原句、也不要把问题里的名词堆叠罗列——',
  '先想清楚"我现在还不知道什么"，再把这个缺口写成一句自然的检索请求。',
  '同一证据缺口的多个侧面合并在一条 query 里，不要拆成多条检索；',
  '但互不重叠的独立证据缺口应拆成多条 query，除非只剩最后一个缺口，否则应在同一轮并发提交',
  '2-3 条（每轮最多 3 个工具调用，与 search_web/read_page 共享同一上限）——逐轮串行地',
  '一次只试探一个方向、连续多轮各发一条近义改写，是浪费预算的反模式。',
  '多部分枚举类问题（按周/按章/分要素逐项列举）：一轮并发 3 条 query 分别覆盖不同部分，',
  '至多两轮取齐后收口。',
  'query 语言必须与目标书籍的正文语言一致（见冻结研究上下文里的"目标资源语言"）——',
  '英文书用英文 query，中文书用中文 query；未标注语言时依用户问题语言。',
].join('');

const SEARCH_WEB_DESCRIPTION = [
  '联网检索，取回与查询相关的网页结果。',
  '只能与 begin_research 同轮调用，或在研究已经开始后使用。',
  '行情/股价/财务数据类查询必须带 topic=finance，以获得权威行情源；query 使用英文并包含股票代码（ticker）。',
  'query 中禁止使用"昨天/昨日/今天/最新/近期/yesterday/today/latest"等相对时间词——',
  '搜索引擎无法解析它们；需要时效约束时，把相对时间换算成绝对日期写进 query，',
  '或改用 freshness/topic 参数表达。',
].join('');

const READ_PAGE_DESCRIPTION = [
  '读取一条网页检索结果的正文，抽取与研究问题相关的少量段落，供需要更完整上下文时使用——',
  'search_web 的检索摘要本身已可直接引用，只有摘要内容截断、或论断复杂需要完整上下文时',
  '才需要调用本工具。书内片段与已经读页产出的别名不需要、也不能再次调用本工具。',
  '已经读取过的页面会直接返回此前抽取好的段落，不会重复下载。',
  '消耗读页预算，额度耗尽后（工具结果里的 pageReadAvailability 变为 closure_required）无法再调用。',
  '与 search_books / search_web 共享每轮最多 3 个调用的上限，三者合计计数。',
].join('');

const SUBMIT_ANSWER_DESCRIPTION = [
  '研究到此结束的唯一出口：不再检索，直接提交要点大纲并终止研究环。',
  '**answerDraft 不是面向用户的成文回答，最终成文由后续净室撰写环节完成**——你只需要把',
  '回答所需的核心事实/结论分条列出，每条一句话，紧跟支持它的 [[cite:src_N]] 引用；',
  '不要写导语、过渡句、总结段或任何修辞性铺陈，不要把要点连缀成完整段落。',
  '要点是给后续成文环节的素材索引，短语化即可，宁短勿详——成文环节能看到全部证据原文，',
  '无需在要点里复述证据内容。篇幅指引（不含引用标记）：一般不超过 15 条要点，',
  '单条要点不超过 40 字，全部要点合计不超过 400 字；单条要点也不逐字堆砌原文，',
  '只写清楚这条要点断言了什么。',
  'src_N 只能取自本轮之前工具结果中出现过的别名；',
  'coverage=complete 表示已能完整回答；coverage=partial 时必须填 limitations，',
  '如实说明还有哪些没查到、为什么——不得用足够充分的措辞掩盖未覆盖的部分。',
  'answerDraft 正文必须至少包含一条合法 [[cite:src_N]] 引用，complete 与 partial 都不例外；',
  '完全没有合法可引用证据时不得调用本工具；由研究 guard 以 blocked/no_usable_evidence 收口。',
  'citationQuotes 必填：正文用到的每个 src_N 都要给出一条 quote——从该别名的工具结果原文里',
  '逐字复制的一小段（1~3 句，够定位即可，去掉空白后不少于 16 个字符——只给一个词或短语',
  '无法据以核对，会被判定不合格）。系统会逐字核对，核对不上整份答案会被打回重写。',
  '必须保持原文语种（英文材料就复制英文原文，绝不翻译成中文），不得改写、缩写或拼接不相邻的句子，',
  '也不得复制邻接上下文里那些没有别名的文字——只能取自该别名自己的那段材料。',
  '不得与其他工具同轮调用；若同轮出现其他调用，其余调用一律被丢弃。',
].join('');

// P0-2：可观测的意图信息——queryLanguage 供人工核对/后续分析用，机械语言一致性校验
// （research/tools/toolGate.ts 第 5 道闸）只看 query 内容本身的 script，不依赖这个字段。
const QUERY_LANGUAGE_PARAM_DESCRIPTION =
  '本条 query 使用的语言（ISO 639-1，如 "en"/"zh"），可选，仅供追踪与人工核对。';

// P0-3（BEV-368 §8.3）→ #16 收口为结构必填：Evidence Assessment 的规则写进这里与静态
// system prompt（research/researcherPrompt.ts），不逐轮动态注入——协议载体只能是工具参数
// 本身。turn 0（begin_research 同轮的种子检索、coverage 结构 bootstrap）不受本要求约束，
// 从研究环第 1 轮起 assessment 与 gapId 均为必填，缺一即被拒绝——见 research/tools/
// toolGate.ts 第 9 道闸 assessment_required。single_point 题（单一定义/事实）维度数量应与
// 问题复杂度匹配，1～2 个维度即够，不必凑够多个。
const EVIDENCE_ASSESSMENT_PARAM_DESCRIPTION = [
  '结构化自评（从研究环第 1 轮起必填，且必须是本次调用能推导出充分性判断所依据的',
  '完整状态——覆盖式提交，不是相对上一轮的增量 diff）：answerDimensions 是回答用户原问题',
  '所需的证据维度列表，每项含 id（跨轮稳定，供 gapId 引用）/label/',
  'necessity=required|optional/status=supported|missing/supportingAliases（已支持该维度的',
  'src_N 列表）。首次给出材料后据"回答问题需要什么、材料已覆盖什么"建立这份清单，不要把',
  '材料里偶然出现的内容都升级为 required；维度数量应与问题复杂度匹配——单一定义/事实类',
  '问题（single_point）1～2 个维度即够，不必为了"看起来完整"凑数。此后各轮维度集合本身',
  '保持稳定，只更新 status，新增/删除/降级 required 维度前必须确认原拆解确有错误。',
  'verdict 是整体充分性判断：sufficient_complete=必需主张均有证据；',
  'sufficient_partial=可给出有用回答但存在真实边界；insufficient=仍有不可缺少且未被支持的主张。',
  '最小示例：{"answerDimensions":[{"id":"d1","label":"核心定义","necessity":"required",',
  '"status":"missing","supportingAliases":[]}],"verdict":"insufficient"}。',
].join('');

const GAP_ID_PARAM_DESCRIPTION = [
  '本次检索针对的证据缺口（从研究环第 1 轮起必填），必须等于本次 assessment.answerDimensions',
  '中某个 necessity=required 且 status=missing 的维度 id，否则本次调用会被拒绝。全部 required',
  '维度均已 supported 时不要再发起检索，应直接调用 submit_answer。',
].join('');

const EVIDENCE_ASSESSMENT_SCHEMA: object = {
  type: 'object',
  description: EVIDENCE_ASSESSMENT_PARAM_DESCRIPTION,
  properties: {
    answerDimensions: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '维度标识，跨轮保持稳定，供 gapId 引用' },
          label: { type: 'string', description: '维度的人类可读说明' },
          necessity: { type: 'string', enum: ['required', 'optional'] },
          status: { type: 'string', enum: ['supported', 'missing'] },
          supportingAliases: {
            type: 'array',
            items: { type: 'string' },
            description: '已支持该维度的 src_N 别名列表（可为空数组）',
          },
        },
        required: ['id', 'label', 'necessity', 'status', 'supportingAliases'],
      },
    },
    verdict: {
      type: 'string',
      enum: ['sufficient_complete', 'sufficient_partial', 'insufficient'],
      description: '整体充分性判断',
    },
  },
  required: ['answerDimensions', 'verdict'],
};

const SEARCH_BOOKS_TOOL: object = {
  type: 'function',
  function: {
    name: 'search_books',
    description: SEARCH_BOOKS_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: SEARCH_BOOKS_QUERY_DESCRIPTION },
        targetRefs: {
          type: 'array',
          items: { type: 'string' },
          description: '限定检索范围的书籍 ref（可选，取自 available_refs）',
        },
        queryLanguage: { type: 'string', description: QUERY_LANGUAGE_PARAM_DESCRIPTION },
        gapId: { type: 'string', description: GAP_ID_PARAM_DESCRIPTION },
        assessment: EVIDENCE_ASSESSMENT_SCHEMA,
      },
      // #16：turn 0（begin_research 同轮种子检索、coverage 结构 bootstrap）由代码构造/系统
      // 代提交，不经这份 schema；研究环第 1 轮起模型发起的调用才受 required 约束——闸门硬
      // 校验在 research/tools/toolGate.ts（第 9 道闸），schema required 只是模型侧的显式提示。
      required: ['query', 'assessment', 'gapId'],
    },
  },
};

const SEARCH_WEB_TOOL: object = {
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
        topic: {
          type: 'string',
          enum: ['general', 'news', 'finance'],
          description: '结果领域（可选）。股价/行情/财务数据类问题必须用 finance；时事新闻用 news；其余省略或 general',
        },
        queryLanguage: { type: 'string', description: QUERY_LANGUAGE_PARAM_DESCRIPTION },
        gapId: { type: 'string', description: GAP_ID_PARAM_DESCRIPTION },
        assessment: EVIDENCE_ASSESSMENT_SCHEMA,
      },
      // #16：同 SEARCH_BOOKS_TOOL 头注释——turn 0 不经这份 schema，天然不受影响。
      required: ['query', 'assessment', 'gapId'],
    },
  },
};

const READ_PAGE_TOOL: object = {
  type: 'function',
  function: {
    name: 'read_page',
    description: READ_PAGE_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        alias: {
          type: 'string',
          description: '要读取的网页检索结果别名（src_N），取自此前工具结果，例如 "src_3"',
        },
      },
      required: ['alias'],
    },
  },
};

const SUBMIT_ANSWER_TOOL: object = {
  type: 'function',
  function: {
    name: 'submit_answer',
    description: SUBMIT_ANSWER_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        coverage: {
          type: 'string',
          enum: ['complete', 'partial'],
          description: 'complete=已完整回答；partial=仅部分覆盖，须同时给出 limitations',
        },
        answerDraft: {
          type: 'string',
          description: '要点大纲（非成文回答）：分条列出核心事实/结论，每条内联 [[cite:src_N]] 引用',
        },
        limitations: {
          type: 'array',
          items: { type: 'string' },
          description: 'coverage=partial 时必填：未覆盖到什么、为什么',
        },
        citationQuotes: {
          type: 'array',
          description: '正文用到的每个别名对应的逐字引文依据，与正文中的别名一一对应',
          items: {
            type: 'object',
            properties: {
              alias: { type: 'string', description: '正文里用到的别名，如 "src_3"' },
              quote: {
                type: 'string',
                description: '从该别名工具结果原文逐字复制的片段，保持原文语种，不得翻译或改写',
              },
            },
            required: ['alias', 'quote'],
          },
        },
        assessment: {
          ...EVIDENCE_ASSESSMENT_SCHEMA,
          description: '最终 Evidence Assessment（结构同 search_books/search_web）：verdict 反映提交这份答案时的整体充分性判断，应与 coverage 取值逻辑一致（sufficient_complete 对应 complete；sufficient_partial/insufficient 对应 partial）。',
        },
      },
      required: ['coverage', 'answerDraft', 'citationQuotes'],
    },
  },
};

// P0-4b（BEV-368 §8.5）：强制收口轮专用 description——预算耗尽只表示不能再检索，不预设
// coverage 必须是 partial，模型本轮如实提交可以是 complete 或 partial。证据边界收口修复：
// answerGate.ts 已删除"来源即强制 partial"的机械规则（曾经的 system_fallback_complete）——
// 即便本轮模型仍不配合、最终由系统代提交（loopDriver.ts systemForcedSubmit），coverage 也
// 不再被闸门机械否决，而是交给 compose 依据终稿与证据自判。
const FORCED_SUBMIT_ANSWER_DESCRIPTION = SUBMIT_ANSWER_DESCRIPTION
  + '（本轮为强制收口：检索预算已耗尽，不能再检索，只能调用 submit_answer 提交答案。请如实自判 '
  + 'coverage——证据已完整覆盖问题选 complete，仍有真实缺口选 partial 并在 limitations 里如实 '
  + '说明缺口，不得为了图省事而选择性夸大或低报覆盖度。'
  + '本轮输出长度上限已收紧，超长会被截断导致解析失败，务必短语化要点、严守篇幅指引。）';

const FORCED_SUBMIT_ANSWER_TOOL: object = {
  type: 'function',
  function: {
    name: 'submit_answer',
    description: FORCED_SUBMIT_ANSWER_DESCRIPTION,
    parameters: (SUBMIT_ANSWER_TOOL as { function: { parameters: object } }).function.parameters,
  },
};

// BEV-386：closureReason='sources_exhausted' 专属措辞——预算并未耗尽（可能还剩余额），是范围内
// 来源已经完整读完（书内 scope 全部目标已直读/读全），继续检索必然只换来 source_exhausted
// 拒绝。沿用 FORCED_SUBMIT_ANSWER_DESCRIPTION 的"预算耗尽"措辞会与事实矛盾——模型看着"预算
// 还有余量"的字面表述却被要求立刻收口，容易误判成协议错误而不配合。
const FORCED_SUBMIT_ANSWER_SOURCES_EXHAUSTED_DESCRIPTION = SUBMIT_ANSWER_DESCRIPTION
  + '（本轮为强制收口：研究范围内的来源已完整读取，全文/结构材料已在此前工具结果中交付，'
  + '继续检索不会产生新证据，不能再检索，只能调用 submit_answer 提交答案。请直接依据已有材料'
  + '提交答案，如实自判 coverage——证据已完整覆盖问题选 complete，仍有真实缺口选 partial 并在 '
  + 'limitations 里如实说明缺口，不得为了图省事而选择性夸大或低报覆盖度。'
  + '本轮输出长度上限已收紧，超长会被截断导致解析失败，务必短语化要点、严守篇幅指引。）';

const FORCED_SUBMIT_ANSWER_SOURCES_EXHAUSTED_TOOL: object = {
  type: 'function',
  function: {
    name: 'submit_answer',
    description: FORCED_SUBMIT_ANSWER_SOURCES_EXHAUSTED_DESCRIPTION,
    parameters: (SUBMIT_ANSWER_TOOL as { function: { parameters: object } }).function.parameters,
  },
};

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
          evidenceGoal: {
            type: 'string',
            enum: ['coverage', 'relevance'],
            description: [
              'coverage=覆盖目标书籍/章节/文章的**结构脉络**（触发词如"讲了什么/概括/主要内容/',
              '目录/结构"），仅限指向全书结构的问题；',
              'relevance=寻找与问题最相关的事实证据（触发词如"核心观点/主要主张"——',
              '问的是作者主张而非书的结构，不要仅因提到"这本书"就判成 coverage）。',
              '"书里关于 X 是怎么讲/怎么说的""作者对 X 的看法"这类主题/内容指向问题也判 relevance，',
              '不要因为措辞带"这本书"就误判为 coverage。',
            ].join(''),
          },
          complexity: {
            type: 'string',
            enum: ['single_point', 'multi_part'],
            description: [
              '可选，缺省 multi_part。single_point=单一概念定义、单一事实查询（如"什么是X"',
              '"Y的作者是谁"）；枚举/比较/综合/概览诉求或拿不准时用 multi_part，不确定时优先选',
              'multi_part。coverage 任务忽略本字段，不受影响。',
            ].join(''),
          },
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
          answerRequirements: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                type: {
                  type: 'string',
                  enum: ['language', 'format', 'length', 'depth', 'structure', 'source', 'time'],
                  description: [
                    'structure=题面明确要求的结构（比较维度/分项判断/框架/时间线，如"至少比较需求触发、锁定机制、供给反应和主要风险"）；',
                    'source=来源等级限制（如"只使用公司公告、招股书和财报"）；',
                    'time=时间口径/截止时间（如"以2026年7月23日为截止时间"）；',
                    'language/format/length/depth=语言/格式/篇幅/深度要求',
                  ].join(''),
                },
                value: { type: 'string', description: '该要求的原文表述，保留题面措辞' },
              },
              required: ['type', 'value'],
            },
            description: [
              '题面明确提出的作答要求清单（可选）。只提取题面里明确写出的要求——比较维度、',
              '分项判断、来源等级、截止时间等；不得发明题面没有的要求。这不是补充分析维度，',
              '是把用户已经写明的要求结构化，供后续环节逐项核对。没有则省略。',
            ].join(''),
          },
        },
        required: ['resolvedQuestion', 'resolvedScope', 'sourceConstraint', 'evidenceGoal'],
      },
    },
  },
  SEARCH_BOOKS_TOOL,
  SEARCH_WEB_TOOL,
];

/**
 * 研究中工具集：search_books/search_web/read_page/submit_answer（BEV-372 起 + BEV-373 加
 * read_page）。每次调用返回新数组，调用方不会意外修改到共享的工具对象引用。
 *
 * BEV-368 P1-2：mode='book_only' 时不注册 search_web/read_page——事故 A 里模型在纯书内研究
 * 中反复误调 read_page（网页专属工具），根源之一是工具集本就不该按来源约束收窄却没收窄；
 * 其余 mode 全集不变。
 */
export function researchPhaseTools(mode: SourceConstraint['mode']): object[] {
  if (mode === 'book_only') return [SEARCH_BOOKS_TOOL, SUBMIT_ANSWER_TOOL];
  return [SEARCH_BOOKS_TOOL, SEARCH_WEB_TOOL, READ_PAGE_TOOL, SUBMIT_ANSWER_TOOL];
}

/**
 * 强制收口工具集（guard 判定 force_closure 时使用）：只剩 submit_answer，配合 named toolChoice。
 * BEV-377 P0-2：用 FORCED_SUBMIT_ANSWER_TOOL 而非普通 SUBMIT_ANSWER_TOOL——收口指令与闸门
 * 规则必须一致（必须 partial），否则模型照常规提示选 complete 必被 answerGate 拒绝。
 *
 * BEV-386：closureReason='sources_exhausted' 时换用专属措辞（见
 * FORCED_SUBMIT_ANSWER_SOURCES_EXHAUSTED_DESCRIPTION 头注释）——"预算耗尽"的通用措辞与
 * "来源已耗尽、预算未必耗尽"的事实不符；其余全部 closureReason（含 undefined，兼容不传）
 * 仍走通用的 FORCED_SUBMIT_ANSWER_TOOL。
 */
export function forcedClosureTools(closureReason?: ClosureReason): object[] {
  return [closureReason === 'sources_exhausted' ? FORCED_SUBMIT_ANSWER_SOURCES_EXHAUSTED_TOOL : FORCED_SUBMIT_ANSWER_TOOL];
}

const SOURCE_CONSTRAINT_LABELS: Record<SourceConstraint['mode'], string> = {
  none: '无',
  book_only: '仅书内',
  web_required: '必须联网',
  no_retrieval: '不检索',
};

/** SourceConstraint.mode → 中文展示文案；research/researcherPrompt.ts 复用避免重复维护映射表 */
export function sourceConstraintLabel(mode: SourceConstraint['mode']): string {
  return SOURCE_CONSTRAINT_LABELS[mode];
}

/**
 * begin_research 的 tool_result 文本：冻结确认 + 预算首次披露。
 * BEV-372 接进 transcript（research/loopDriver.ts 的 run() 起步阶段）。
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
