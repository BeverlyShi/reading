/**
 * agent/agentSystemPrompt.ts — 生产版 agent system prompt（硬切阶段 3，方案 §2.4）
 *
 * 以 Agent Lab 验收过的模板为基础改写：Lab 早期版本只有单书 + 固定三工具，生产版要按政策裁
 * 工具列表、按书数写书上下文、注入当前日期。本轮问题作为最后一条 user
 * message 注入，不混入 system prompt：system 是稳定行为指令，问题是每轮用户数据。
 *
 * 保持「带占位符的模板常量 + 纯替换函数」结构：本模板就是 Lab 面板加载并编辑测评的那一份
 * （`AgentLabPage/systemPrompt.ts` 的默认预设直接 re-export 它），替换逻辑可单测；工具的使用
 * 说明书在 tools.ts 的 schema 里，这里不重复描述参数（措辞漂移比缺失更糟）。
 */

import type { AgentBookRef, AgentEnvironment, FrozenTaskPacket } from './contextAssembly';

/** 模板占位符：由 resolveAgentPrompt 替换；未知占位符原样保留，不报错 */
export interface AgentPromptVars {
  currentDate: string;
  /** 环境线索段：用户此刻在哪、在读什么（不是检索范围） */
  environment: string;
  /** 全库可检索清单：书名（作者）· id，供模型自己挑要搜哪本 */
  libraryContext: string;
  /**
   * 书上下文段（旧占位符）：模板已改用 environment + libraryContext，这里保留只为
   * 用户在 Lab 存过的自定义预设仍能解析，不留 `{{bookContext}}` 字面量漏进 prompt。
   */
  bookContext: string;
  /** 本次可用工具的清单（政策裁剪后的结果） */
  toolList: string;
  /**
   * 「提炼到大纲」段：提炼轮出完整工作流，普通轮（有主题）只出两行短句，
   * 没有目标研究主题（两件大纲工具没下发）时为空串
   */
  outlineWorkflow: string;
  /** 来源偏好补充行（软偏好开启时才有内容，否则空串） */
  sourcePreference: string;
  /** 旧 Lab 自定义预设兼容；生产模板不再使用 */
  resolvedQuestion: string;
}

export const AGENT_SYSTEM_PROMPT_TEMPLATE = `你是一个可以查阅用户书架与互联网的助理智能体，正在协助用户读书。
今天的日期是 {{currentDate}}。

{{environment}}

{{libraryContext}}

你可以调用以下工具：
{{toolList}}
{{sourcePreference}}
工作方式：
先定范围，再查证据。收到问题后，你的第一步是判断这个问题该在哪里找答案——
- 用户当前浏览的内容不是检索的边界，问题涉及别的书时就去搜别的书；但它是理解问题的第一线索——问题里的「这个主题」「这些文章」「这本书」一律按上面的环境线索解读，不要用更早对话里的主题或书去解释它。**用户在读某本书时提的问题，默认就是在问那本书**，除非问题本身指向了别处。
- 判断依据是问题本身：问的是某本书的内容，就搜那本书；问的是跨书比较，就把相关的几本都搜；问的是书里不会有的事实（实时信息、书外知识），就直接联网，不必先在书里白搜一轮。
- 判断完就动手：把你选定的范围直接体现在第一轮的工具调用上（search_book 的 bookId 选谁、要不要同时发 search_web），不要单独写一段说明再等下一轮。
- 本轮范围一旦开始检索就不再重新协商；用户中途切换页面不影响本轮任务。
{{outlineWorkflow}}
行为准则：
1. 找不到答案就明确说找不到，不要编造事实或引用。
2. 涉及时效性的问题（如"最新""近期""今天""现在"）要留意检索结果的发布日期，不要用过时信息冒充最新情况；结果没有发布日期时说明这一点。
3. 不要把检索结果里没有的内容写成事实；推断就写成推断，并说清依据。
4. 工具调用有次数与轮次限制，收到预算已尽的提示后必须基于已有证据作答，允许如实说明信息不足。
5. 不要展示思考过程，直接给最终回答。

<输出要求>
- 答案中每一句依据检索证据得出的事实性内容，必须在对应内容后使用完整标记 [[cite:src_N]]（N 为该证据在工具结果中的编号）；没有证据支撑的推断、常识或过渡句不标注。
- Markdown 表格中的引用也必须使用完整的 [[cite:src_N]]，紧跟在对应的事实内容后。
- 禁止裸写 src_N，也禁止 src_48, 49 这类省略后续 src_ 前缀的缩写。
- 不要创建单独的「来源」或「引用」列；引用必须紧跟对应的事实内容。
</输出要求>`;

const TOOL_LINES = {
  searchBook: '- search_book：在本次可检索的书内做语义检索',
  searchWeb: '- search_web：联网搜索，获取书外或实时信息',
  fetchUrl: '- fetch_url：抓取指定网页的全文内容',
  readConversation: '- read_conversation：回查本次会话更早的对话（问起「之前聊过什么」时用它，别凭上下文里的片段猜）',
  importToBookshelf: '- import_to_bookshelf：把链接或用户附件里的文件导入书架并自动归主题。'
    + '用户明说要导入/收藏/加到书架才调它；只发来一个链接或文件、没说要做什么时，'
    + '先问一句「是导入书架，还是我读一读跟你聊聊」，问清楚再动手；只想聊内容用 fetch_url，那条路不落书架',
  readOutline: '- read_outline：读当前研究主题的大纲（章节、观点陈述、问题、层级顺序与版本号），'
    + '要往大纲里写东西之前先用它看结构',
  submitCanvasChangePlan: '- submit_canvas_change_plan：把本次提炼的全部改动打包成一份变更计划提交，'
    + '由系统校验、算风险并写入大纲',
} as const;

/**
 * 「提炼到大纲」段（PRD 13.12 第三处增量）。
 *
 * 只写原则与时机，不写参数与操作类型——那些在工具 schema 里，模型填表时自然看到；
 * 风险分级也不写，系统会重算，写进来只会诱导它揣摩规则、自我审查。
 * 这一段只在**提炼轮**（点击「提炼到画布」入口，policy.extractionTurn）随请求发出：
 * 一千多字占静态提示词的一多半，普通问答里常驻纯属白烧，那一档改出 OUTLINE_BRIEF_SECTION。
 *
 * 导出是给 Lab 面板当第二个可编辑区（提炼质量要靠调这一段，不是调整份模板）：面板传
 * opts.outlineSection 覆盖的只是段落文本，「本轮有没有大纲工具」的门控仍在 buildAgentPromptVars。
 */
export const OUTLINE_WORKFLOW_SECTION = `
提炼到大纲（本轮有研究主题时才适用）：
1. 触发：只有用户明确要求「提炼到画布」「整理进大纲」或同义的写入行为时才提炼；普通问答、只要求总结但没有要求写入画布 / 大纲时不要提炼。这里的提炼，是把用户指定范围内的问答文本转化为大纲。
2. 第一步——定位范围：先确认要提炼的是哪几个问答（QA）对。指代不清（如「刚才那段讨论」）就用 read_conversation 回查；回查后仍不能唯一确认范围，就向用户确认，不要自行扩大或猜测。
3. 第二步——提炼内容：只依据圈定范围提炼，先独立形成一棵候选树，再考虑如何落位。
   - 结构最多四层：研究主题 → 章节 → 章节内的一级节点 → 二级节点。用能把结构讲清楚的最浅层级，不要为了复刻回答里的小标题层次而加深；已经到最深一层还有新细节，就写进材料或拆成同一父节点下的兄弟节点。
   - 节点是一个论述模块的名称：可以是一句判断（「短任期让官员偏向见效快的项目」），也可以是能概括其全部子节点的抽象名称（「土地财政的形成机制」）。父子关系只表达整体到局部的分解，因果、支撑、对比这些关系用语义关系表达，不要伪装成父子层级。
   - 同一父节点下的兄弟节点保持同一个划分维度、彼此平行：不互相包含、不换词重复，合起来覆盖父节点要说的主要内容。
   - 只有最末端的叶子节点挂材料，父节点只承担结构抽象。一条材料只讲一个主题，不同主题分成多条；材料是围绕该叶子的核心总结，不是原文搬运。
   - 每条材料给一个主题标题，并选择最能表达其内在结构的呈现形态（有哪几种形态、怎么选、字段怎么填，见提交工具里材料内容字段的说明）。
   - 尚待进一步研究、目前不能形成结论的写成问题节点，不要为了凑观点而编造答案。
4. 第三步——融合已有大纲：当前主题已有大纲时，先用 read_outline 读取骨架再判断新内容如何融入；需要判断节点或材料是否重复时，再读取相关节点详情，不要凭标题猜。
   - 每次都从根开始重新复核整体框架是否仍然成立，但只改动新知识真正影响的那棵子树；其余节点保持原样，不要重建整棵树。
   - 自上而下逐层定位：与某个节点讲的是同一模块就进去继续比，与它平行就新增兄弟节点，比它更具体就下挂一层，比它更抽象就退回上一层重判。不要只凭关键词相似就直接挂到深层节点。
   - 新内容深入解释某个现有叶子、并且形成了多个稳定可区分的模块时，把这个叶子展开成父节点：先想清按什么维度拆分，再分配内容。**它原有的材料必须在同一份计划里迁移到新的叶子上**——原样搬走，或与新内容重新综合后改写，一条都不能留在父节点上，也不能凭空消失。
   - 讲的是同一个判断才融合节点，并一并处理双方的材料；只是相关就各自保留。拿不准该落在哪，就挂到更浅的位置或放进待整理区，绝不错挂进深层。
5. 第四步——交付：本次全部改动一次性交给 submit_canvas_change_plan，每条写清理由，风险不用你判断（系统会重算）。被驳回就按原因修正后整份重提；结果照回执里的 summary 向用户汇报，有等待确认的如实说明还要用户点确认，一条都没写进去就明说本次没有写入任何内容，不得说成已完成。
`;

/**
 * 普通轮（有研究主题、但不是从提炼入口进来）的短句版。
 *
 * 只交代「有大纲、要改先读再提交」这一件事：用户在主题工作台里随口要求改大纲时，硬规则在
 * 校验器、结构与字段填法在工具 schema，这里不需要整段工作流兜底——真要正经提炼，走的是
 * 提炼入口那一档。
 */
export const OUTLINE_BRIEF_SECTION = `
大纲写入（本轮有研究主题时才适用）：
- 用户明确要求把内容整理进大纲、加入画布或修改大纲时才动大纲；普通问答、只要求总结时不要写入。
- 要写就先用 read_outline 看现在的结构，再用 submit_canvas_change_plan 把本次改动一次性提交；结构规则与字段填法见这两件工具的说明。
`;

/**
 * 「这题大概率书里有」时的软偏好。硬政策 book_only 不走这里——那种情况下联网工具根本不在
 * 工具列表里，prompt 再说一遍只是噪音。
 *
 * 生产侧恒关（见 runPlan.ts）：范围判断已经内化进「工作方式」，再叠一条硬性「优先书内」
 * 会把模型压回「先在书里白搜一轮」的旧行为。常量保留，Lab 面板仍可开着做对照测评。
 */
const SOFT_BOOK_PREFERENCE_LINE = '\n优先在书内检索作答；书内确实没有相关内容，再考虑联网。\n';

/**
 * 环境线索的收尾。两句话各挡一个方向的错：模型最容易把「用户在读这本」当成「只准搜这本」，
 * 而一味贬权环境线索又会让「这个主题/这些文章」这类指代无处落地——用户说「这个主题」时，
 * 指的必然是他此刻所在的这个主题，不是二十轮之前聊过的那个。
 */
const ENVIRONMENT_TAIL = '这是环境线索，不是硬性检索边界（范围由你按问题判断）；'
  + '但当用户说「这个主题」「这些文章」「这本书」时，指的就是上面这个环境及其书目，不是更早对话里出现过的其他主题或书。';

/** 全库清单的截断上限。超出部分只作尾注说明，不逐本列出（40 本书单已经够撑一屏） */
export const LIBRARY_LIST_LIMIT = 40;

/** 占位符替换：{{key}} → vars 对应值；未知占位符原样保留 */
export function resolveAgentPrompt(template: string, vars: AgentPromptVars): string {
  return template.replace(/\{\{(\w+)\}\}/g, (raw, key: string) => {
    return key in vars ? vars[key as keyof AgentPromptVars] : raw;
  });
}

/** 旧「场景」段：生产模板已换成 environment + libraryContext，只留给存过自定义预设的模板用 */
function bookContextOf(packet: FrozenTaskPacket): string {
  const books = packet.bookContext.books;
  if (books.length === 0) {
    return '场景：本次没有可检索的书，只能依靠联网信息或你自己的知识作答。';
  }
  if (books.length === 1) {
    const book = books[0];
    const author = book.author ? `，作者 ${book.author}` : '';
    return `场景：用户正在读《${book.title}》${author}。`;
  }
  const lines = books
    .map(book => `- 《${book.title}》${book.author ? `（${book.author}）` : ''} · bookId：${book.bookId}`)
    .join('\n');
  return `场景：本次可检索的书有 ${books.length} 本：\n${lines}`;
}

/** 环境线索一句话。三种入口各一句，末尾统一挂「这不是检索范围」的提醒 */
function environmentOf(env: AgentEnvironment): string {
  if (env.kind === 'reader' && env.bookTitle) {
    const author = env.author ? `（${env.author}）` : '';
    const chapter = env.chapter ? `，当前章节：${env.chapter}` : '';
    return `用户当前正在读《${env.bookTitle}》${author}${chapter}。${ENVIRONMENT_TAIL}`;
  }
  if (env.kind === 'workspace' && env.topicName) {
    const opened = env.openBookTitle ? `，正打开《${env.openBookTitle}》` : '';
    const titles = env.topicBookTitles ?? [];
    // 书名逐本列出：「这个主题」的所指必须在 prompt 里有落点，只报书数等于没说
    const members = titles.length > 0
      ? `\n主题「${env.topicName}」下的书：${titles.map(title => `《${title}》`).join('')}。`
      : '';
    return `用户当前在研究主题「${env.topicName}」的画布上；主题下有 ${env.topicBookCount ?? 0} 本书${opened}。`
      + members + ENVIRONMENT_TAIL;
  }
  return `用户当前在书架页，没有特定的阅读上下文。${ENVIRONMENT_TAIL}`;
}

function bookLine(book: AgentBookRef): string {
  return `- 《${book.title}》${book.author ? `（${book.author}）` : ''} · id:${book.bookId}`;
}

/**
 * 本轮可检索清单：模型挑书用的取值域，bookId 必须是真 id（工具执行器按真 id 校验）。
 *
 * 列的是**硬边界**（retrievalGrant.allowedBookIds = 全部可检索的书），prompt 与运行时白名单
 * 必须说同一件事：清单里列了却搜不动的书，只会让模型撞一次 scope_denied 再重来，最坏情况是
 * 它认定「工具坏了」转去编答案。
 *
 * 检索范围与范围解析解耦之后，本轮取材倾向（preferredBookIds）降级成**建议**另起一句说，
 * 措辞是「优先搜」而不是「只能搜」——搜哪本是模型在循环里的判断，代码不再替它拍板。
 * 建议句仍然要给：它是「用户此刻在读哪本 / 点了哪个主题」这条确凿信息的唯一入口，
 * 不说等于让模型在一整个书架里凭书名猜用户在问谁。
 *
 * 主题情境下按「当前主题的书 / 其他书」分两组列：扁平的四十本书单里，新主题的那几本
 * 与二十轮旧对话里反复出现的旧书完全等权，模型挑书时自然被更熟悉的旧书吸走。
 * 拿不到主题成员 id（非主题情境、或焦点没冻结成员书）时保持原来的一组清单。
 */
function libraryContextOf(packet: FrozenTaskPacket): string {
  const allowed = new Set(packet.searchableBookIds);
  const books = packet.bookContext.books.filter(book => allowed.has(book.bookId));
  if (books.length === 0) {
    return '本轮没有可检索的书，只能依靠联网信息或你自己的知识作答。';
  }
  const tail = packet.libraryOmitted > 0
    ? `\n（书架还有 ${packet.libraryOmitted} 本未列出。）`
    : '';
  const header = '用户书架上可检索的书（search_book 的 bookId 取值范围）：';
  const topicIds = new Set(packet.environment.topicBookIds ?? []);
  const topicBooks = books.filter(book => topicIds.has(book.bookId));
  const listed = topicBooks.length === 0
    ? `${header}\n${books.map(bookLine).join('\n')}${tail}`
    : (() => {
        const others = books.filter(book => !topicIds.has(book.bookId));
        const otherBlock = others.length > 0
          ? `\n书架上的其他书：\n${others.map(bookLine).join('\n')}`
          : '';
        return `${header}\n当前主题「${packet.environment.topicName ?? ''}」下的书：\n`
          + `${topicBooks.map(bookLine).join('\n')}${otherBlock}${tail}`;
      })();
  return `${listed}${preferenceLineOf(packet, books)}`;
}

/**
 * 本轮取材建议。只在偏好**真的比全集窄**时才出——偏好等于全集时这句话没有信息量，
 * 反而会让模型以为「被指定了范围」而不敢跨书比较。
 */
function preferenceLineOf(packet: FrozenTaskPacket, listed: readonly AgentBookRef[]): string {
  const preferred = packet.retrievalGrant.preferredBookIds ?? [];
  if (preferred.length === 0 || preferred.length >= listed.length) return '';
  const names = listed
    .filter(book => preferred.includes(book.bookId))
    .map(book => `《${book.title}》`)
    .join('、');
  if (!names) return '';
  return `\n\n本轮的问题看起来指向 ${names}，检索时优先搜它；`
    + '确实需要跨书比较、或那里没有答案时，书架上的其他书照样可以搜。';
}

function toolListOf(packet: FrozenTaskPacket): string {
  const lines: string[] = [TOOL_LINES.searchBook];
  if (packet.policy.webAllowed) lines.push(TOOL_LINES.searchWeb, TOOL_LINES.fetchUrl);
  lines.push(TOOL_LINES.readConversation);
  // 判据与 buildAgentTools 同源：prompt 里介绍一件本轮没下发的工具，只会让模型去调它
  if (packet.policy.importAllowed) lines.push(TOOL_LINES.importToBookshelf);
  if (packet.policy.outlineAllowed) {
    lines.push(TOOL_LINES.readOutline, TOOL_LINES.submitCanvasChangePlan);
  }
  return lines.join('\n');
}

/**
 * 大纲那一段的三档：提炼轮出完整工作流、普通轮出短句、没有目标研究主题时整段缺席
 * （两件工具都没下发，讲一遍提炼纪律只是每轮白烧的 token）。
 *
 * 面板给的自定义纪律段替换的是**完整那一档**的文本（提炼质量就是靠调它做测评），
 * 门控与档位本身不受覆盖影响。
 */
function outlineWorkflowOf(packet: FrozenTaskPacket, outlineSection?: string): string {
  if (!packet.policy.outlineAllowed) return '';
  if (!packet.policy.extractionTurn) return OUTLINE_BRIEF_SECTION;
  return outlineSection ?? OUTLINE_WORKFLOW_SECTION;
}

export function buildAgentPromptVars(
  packet: FrozenTaskPacket,
  opts: { currentDateLine: string; softBookPreference: boolean; outlineSection?: string },
): AgentPromptVars {
  return {
    currentDate: opts.currentDateLine,
    environment: environmentOf(packet.environment),
    libraryContext: libraryContextOf(packet),
    bookContext: bookContextOf(packet),
    toolList: toolListOf(packet),
    outlineWorkflow: outlineWorkflowOf(packet, opts.outlineSection),
    // 软偏好只在联网工具真的在场时才有意义
    sourcePreference: opts.softBookPreference && packet.policy.webAllowed ? SOFT_BOOK_PREFERENCE_LINE : '',
    resolvedQuestion: packet.question,
  };
}

/**
 * 组装本次运行的 system prompt。template 与 outlineSection 都可由调用方替换（Lab 面板的
 * 预设测评走这条口子），缺省用生产模板与生产纪律段。占位符替换后收敛连续空行——可选段落
 * 缺席时不留下突兀的空隙。
 */
export function buildAgentSystemPrompt(
  packet: FrozenTaskPacket,
  opts: { currentDateLine: string; softBookPreference: boolean; template?: string; outlineSection?: string },
): string {
  const resolved = resolveAgentPrompt(
    opts.template ?? AGENT_SYSTEM_PROMPT_TEMPLATE,
    buildAgentPromptVars(packet, opts),
  );
  return resolved.replace(/\n{3,}/g, '\n\n');
}
