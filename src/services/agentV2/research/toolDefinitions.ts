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
  '当回答需要新证据、且用户未禁止检索时调用，启动研究。本轮附带行为由 evidenceGoal 决定：',
  'coverage 时首批结构读取（目录/引言/章节/全文）由代码执行，本轮不得附带任何检索调用，',
  '也不得提前猜后续 query；relevance 时必须同轮附带 1～3 个最关键的 search_books / search_web ',
  '调用——按「当前缺什么独立证据」组织，不要把问题里的名词机械拆成检索，单跳问题默认 1 个。',
  '只发起首批缺口，后续留给研究环下一轮，不要预测总轮数、不要穷举子问题。',
].join('');

const SEARCH_BOOKS_DESCRIPTION = [
  '在书籍正文中做语义检索，取回与查询相关的原文片段。',
  '只能与 begin_research 同轮调用，或在研究已经开始后使用。',
  '部分结果附带 context_note [non-citable]：AI 生成的导航说明，只用于判断命中是否相关、',
  '覆盖了什么内容（定义/原因/方案等），不是书籍原文——禁止从 context_note 生成',
  'citationQuotes 或事实性主张，citation quote 与事实主张只能取自候选正文本身。',
].join('');

const SEARCH_BOOKS_QUERY_DESCRIPTION = [
  '用一个完整自然短句描述当前尚缺的那份证据。先想清楚『我现在还不知道什么』，再把缺口写成',
  '一句检索请求，不要机械复述用户问题或堆叠名词。定义、原因、论证、观点、比较类问题保留疑问词；',
  '只有查专名、数字、逐字出处定位时才使用紧凑关键词串。',
  '同一证据缺口的多个侧面可在同一轮用多条互不重复的 query 并发覆盖并共用 gapId；',
  '互不重叠的独立缺口使用不同 gapId。多部分枚举题一轮并发覆盖不同部分，至多两轮取齐后收口。',
  'query 语言必须与目标书籍正文语言一致；未标注时使用用户问题语言。',
].join('');

const SEARCH_WEB_DESCRIPTION = [
  '联网检索，取回与当前证据缺口相关的网页结果。',
  '只能与 begin_research 同轮调用，或在研究已经开始后使用。',
  '检索结果摘要可以用于判断来源是否相关；当摘要被截断、语义不完整，或需要核对复杂论断的上下文时，',
  '再对相应结果调用 read_page。\n',
  'query 中不得使用『昨天/昨日/今天/最新/近期/yesterday/today/latest』等相对时间词。涉及时间时，',
  '必须根据 task.currentDate 或已解析的 resolvedQuestion 换算成明确日期或时间范围；',
  '需要宽泛的近期过滤时可同时使用 freshness。\n',
  '行情、股价和财务数据查询必须设置 topic=finance，并在 query 中使用英文公司名或股票代码；',
  '时事新闻设置 topic=news；其他问题使用 general 或省略 topic。',
].join('');

const SEARCH_WEB_QUERY_DESCRIPTION = [
  '用一个完整、自然的检索语句描述当前仍缺少的证据，不要机械复述用户原问题或堆叠关键词。',
  'query 应包含必要的主体、关系和已解析的绝对时间范围，使其脱离聊天记录仍可理解。\n',
  '同一证据缺口需要从多个不同角度取证时，可以在同一轮提交多条互不重复的 query，并共用同一个 gapId；',
  '互不重叠的独立缺口使用不同 gapId。完全相同或只有无意义措辞变化的 query 不得重复提交。\n',
  'query 语言应根据目标网页来源选择：中文来源优先使用中文，英文或国际来源优先使用英文；',
  '不要因为当前书籍是英文，就强制所有网页检索使用英文。',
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
  '本条 query 实际使用的语言代码（ISO 639-1，例如 en、zh），用于 trace 与评测观测；'
  + '必须与 query 文本一致，但不替代代码对 query 文本和目标资源语言的校验。';

// P0-3（BEV-368 §8.3）→ #16 收口为结构必填 → #10「Probe 入口契约」把必填扩到 Turn 0：
// Evidence Assessment 的规则写进这里与静态 system prompt（research/researcherPrompt.ts），
// 不逐轮动态注入——协议载体只能是工具参数本身。Probe 在 Turn 0 建立维度集合（全部 missing、
// aliases 为空、verdict=insufficient），Researcher 此后只更新状态；coverage 的结构 bootstrap
// 由代码构造、不经这份 schema，天然不受影响。硬校验见 research/tools/toolGate.ts 第 9/10 道闸
// （assessment_required / invalid_initial_assessment）。single_point 题（单一定义/事实）维度
// 数量应与问题复杂度匹配，1～2 个维度即够，不必凑够多个。
const EVIDENCE_ASSESSMENT_PARAM_DESCRIPTION = [
  '结构化自评（从研究环第 1 轮起必填，且必须是本次调用能推导出充分性判断所依据的',
  '完整状态——覆盖式提交，不是相对上一轮的增量 diff）：answerDimensions 是回答用户原问题',
  '所需的证据维度列表，每项含 id（跨轮稳定，供 gapId 引用）/label/',
  'necessity=required|optional/status=supported|missing/supportingAliases（已支持该维度的',
  'src_N 列表）。入口/Probe 清单拥有维度定义权；Researcher 默认只更新 status 与',
  'supportingAliases，不在普通检索中新增、删除、重命名维度或降级 required。唯一过渡例外是',
  'transcript/上下文中完全没有入口或历史 assessment 的 coverage bootstrap：看过 bootstrap 后',
  '必须建立一次用户问题层维度，不得把目录、章节或 section 直接当成回答维度；建立后冻结。',
  'verdict 是整体充分性判断：sufficient_complete=必需主张均有证据；',
  'sufficient_partial=可给出有用回答但存在真实边界；insufficient=仍有不可缺少且未被支持的主张。',
  '最小示例：{"answerDimensions":[{"id":"d1","label":"核心定义","necessity":"required",',
  '"status":"missing","supportingAliases":[]}],"verdict":"insufficient"}。',
].join('');

const SEARCH_BOOKS_GAP_ID_DESCRIPTION = [
  '本次检索针对的证据缺口，必须等于本次 assessment.answerDimensions 中某个 necessity=required',
  '且 status=missing 的维度 id。同轮多条不同 query 可以指向同一维度；完全相同的 query 仍会被拒绝。',
  '全部 required 维度均 supported 时不要再检索，应调用 submit_answer。',
].join('');

const SEARCH_WEB_GAP_ID_DESCRIPTION = [
  '本次检索针对的证据缺口，必须等于本次 assessment.answerDimensions 中某个 necessity=required',
  '且 status=missing 的维度 id。同轮多条不同 query 可以指向同一维度；完全相同的 query 仍会被拒绝。',
  '全部 required 维度均 supported 时不得继续检索，应调用 submit_answer。',
].join('');

const SEARCH_BOOKS_ASSESSMENT_DESCRIPTION = [
  '结构化自评，每次调用必填，表示本次调用时点的完整证据状态，不是增量 diff。首轮与 begin_research',
  '同轮时，沿用入口/Probe 给出的回答维度；它们必须全部 status=missing、supportingAliases=[]。',
  'relevance 或已有历史 assessment 时必须沿用该维度集合，严禁重建。仅当 transcript/上下文中',
  '完全没有入口或历史 assessment（coverage 结构 bootstrap）时，看过 bootstrap 后可且必须建立',
  '一次用户问题层的 answerDimensions，不得把目录、章节或 section 直接当成回答维度；建立后冻结，',
  '只更新状态和来源。调用本工具表示研究继续，verdict=insufficient。',
  '同轮并发调用必须携带完全相同的 assessment。',
].join('');

const SEARCH_WEB_ASSESSMENT_DESCRIPTION = [
  '本次调用时点的完整证据状态，不是相对上一轮的增量 diff。首轮与 begin_research 同轮时，基于用户',
  '问题沿用入口/Probe 给出的证据维度；所有维度必须 status=missing、supportingAliases=[]。',
  'relevance 或已有历史 assessment 时必须沿用该维度集合，严禁重建。仅当 transcript/上下文中',
  '完全没有入口或历史 assessment（coverage 结构 bootstrap）时，看过 bootstrap 后可且必须建立',
  '一次用户问题层的 answerDimensions，不得把目录、章节或 section 直接当成回答维度；建立后冻结，',
  '只更新 status 和 supportingAliases。调用本工具表示研究继续，',
  'verdict=insufficient。',
  '同轮并发的所有 search_books / search_web 调用必须携带完全相同的 assessment。',
].join('');

const SEARCH_BOOKS_VERDICT_DESCRIPTION = [
  '搜索调用表示仍在继续研究，必须为 insufficient。sufficient_complete/sufficient_partial ',
  '只允许在 submit_answer 的最终 assessment 出现。',
].join('');

const SEARCH_WEB_VERDICT_DESCRIPTION = [
  '搜索调用表示仍在继续研究，必须为 insufficient。sufficient_complete/sufficient_partial ',
  '只允许在 submit_answer 的最终 assessment 出现。',
].join('');

/**
 * 检索工具专用的 assessment schema：与 submit_answer 共用的宽松版（EVIDENCE_ASSESSMENT_SCHEMA）
 * 相比多了 additionalProperties:false 与 src_N 的 pattern 约束——收口调用要留出系统代提交的余地，
 * 检索调用则必须严格。两个检索工具的措辞各自独立（书内/联网的语境不同），结构完全一致。
 */
function searchAssessmentSchema(description: string, verdictDescription: string): object {
  return {
    type: 'object',
    additionalProperties: false,
    description,
    properties: {
      answerDimensions: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', description: '跨轮保持稳定、供 gapId 引用的维度标识。' },
            label: { type: 'string', description: '维度的人类可读说明。' },
            necessity: { type: 'string', enum: ['required', 'optional'] },
            status: { type: 'string', enum: ['supported', 'missing'] },
            supportingAliases: {
              type: 'array',
              items: { type: 'string', pattern: '^src_\\d+$' },
              description: '已支持该维度的 src_N 别名；Turn 0 必须为空数组。',
            },
          },
          required: ['id', 'label', 'necessity', 'status', 'supportingAliases'],
        },
      },
      verdict: {
        type: 'string',
        enum: ['insufficient'],
        description: verdictDescription,
      },
    },
    required: ['answerDimensions', 'verdict'],
  };
}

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
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: SEARCH_BOOKS_QUERY_DESCRIPTION },
        targetRefs: {
          type: 'array',
          items: { type: 'string' },
          description: '限定检索范围的书籍或章节 ref，只能取自冻结研究上下文允许的 refs；不需要进一步限定时传空数组。',
        },
        queryLanguage: { type: 'string', description: QUERY_LANGUAGE_PARAM_DESCRIPTION },
        gapId: { type: 'string', description: SEARCH_BOOKS_GAP_ID_DESCRIPTION },
        assessment: searchAssessmentSchema(SEARCH_BOOKS_ASSESSMENT_DESCRIPTION, SEARCH_BOOKS_VERDICT_DESCRIPTION),
      },
      // #10：Turn 0（begin_research 同轮的种子检索）也走这份 schema，assessment/gapId 一并必填；
      // 只有 coverage 的结构 bootstrap 由代码构造、不经这里。闸门硬校验在 research/tools/
      // toolGate.ts（第 9/10 道闸），schema required 只是模型侧的显式提示。
      required: ['query', 'targetRefs', 'gapId', 'assessment'],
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
      additionalProperties: false,
      properties: {
        query: { type: 'string', description: SEARCH_WEB_QUERY_DESCRIPTION },
        freshness: {
          type: 'string',
          enum: ['day', 'week', 'month', 'year'],
          description: '可选的结果时效过滤。仅在问题确实要求近期信息时使用。freshness 是宽泛过滤条件，不能替代 query 中已经明确要求的具体日期或时间范围。',
        },
        topic: {
          type: 'string',
          enum: ['general', 'news', 'finance'],
          description: '可选的结果领域。finance=行情、股价和财务数据；news=新闻事件及近期报道；general=其他网页资料。没有明确领域时省略或使用 general。',
        },
        queryLanguage: { type: 'string', description: QUERY_LANGUAGE_PARAM_DESCRIPTION },
        gapId: { type: 'string', description: SEARCH_WEB_GAP_ID_DESCRIPTION },
        assessment: searchAssessmentSchema(SEARCH_WEB_ASSESSMENT_DESCRIPTION, SEARCH_WEB_VERDICT_DESCRIPTION),
      },
      // #10：同 SEARCH_BOOKS_TOOL 头注释；search_web 没有书籍范围概念，不设 targetRefs，
      // 其 gap 指纹天然等价于 gapId + search_web + []。
      required: ['query', 'gapId', 'assessment'],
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
              '判据一句话：问题把书当**对象**（问这本书整体长什么样）还是当**来源**（问书里某个内容）？',
              'coverage=前者，仅限指向全书/全章结构脉络的问题（讲了什么/概括/主要内容/目录/结构）；',
              'relevance=后者，查找最相关的事实、原因、观点或数据。',
              '判例：「核心观点/主要主张是什么」→ relevance（问的是主张，不是结构）；',
              '「书里关于X怎么讲」「作者对X的看法」→ relevance（主题指向）；措辞带「这本书」不改变判定。',
              '「这本书讲了什么，重点说下方法论」→ coverage，且把「方法论」这个具体诉求原样保留进',
              'resolvedQuestion，不得丢掉概览诉求。',
            ].join(''),
          },
          complexity: {
            type: 'string',
            enum: ['single_point', 'multi_part'],
            description: [
              '可省略，缺省 multi_part；coverage 任务忽略本字段。single_point=单一概念定义或单一事实',
              '查询（「什么是X」「Y的作者是谁」）；枚举/比较/综合类诉求或拿不准时一律 multi_part——',
              '误判成 single_point 会让研究预算过早收紧。',
            ].join(''),
          },
          resolvedQuestion: {
            type: 'string',
            description: [
              '指代消解后的独立问题：用真实对象名替换「它/这本书/上面第二点」等指代，写明用户明确提出的',
              '来源限制，使问题脱离聊天记录仍可独立理解；不得补充用户未提出的分析维度、前提或子问题。',
            ].join(''),
          },
          refs: {
            type: 'array',
            items: { type: 'string' },
            description: '限定研究范围的资源 ref，只能取自 available_refs；不限定范围时给空数组。',
          },
          sourceMode: {
            type: 'string',
            // no_retrieval 不属于本工具的合法来源模式：需要证据却被禁止检索时只能
            // report_restricted（probe/normalize.ts 对非法值一律打回，不静默回落）。
            enum: ['none', 'book_only', 'web_required'],
            description: [
              '用户明确提出且仍有效的来源限制：none=未提出；book_only=只根据书内；web_required=必须联网。',
            ].join(''),
          },
          answerRequirements: {
            type: 'array',
            description: [
              '题面明确写出的作答要求（可选，没有则省略）：只做结构化转录，不得发明题面没有的要求。',
            ].join(''),
            items: {
              type: 'object',
              properties: {
                type: {
                  type: 'string',
                  enum: ['language', 'format', 'length', 'depth', 'structure', 'source', 'time'],
                  description: [
                    'structure=明确要求的结构（比较维度/分项/框架/时间线）；source=来源等级限制；',
                    'time=时间口径或截止时间；language/format/length/depth=语言/格式/篇幅/深度。',
                  ].join(''),
                },
                value: { type: 'string', description: '保留题面原文措辞。' },
              },
              required: ['type', 'value'],
            },
          },
        },
        required: ['resolvedQuestion', 'refs', 'sourceMode', 'evidenceGoal'],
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
