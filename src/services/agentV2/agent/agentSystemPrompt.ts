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

import { OUTLINE_WORKFLOW_SECTION } from '../../prompts/skills/outlineExtraction';
import { getActiveSkillOverride } from '../../prompts/skills/skillPresetStore';
import type { AgentBookRef, AgentEnvironment, FrozenTaskPacket } from './contextAssembly';

// 提炼工作流已资产化到 prompts/skills（第一份 skill），这里原样 re-export：
// Lab 面板的可编辑段与对拍测试都从本模块取它，导入面不因搬家而改变
export { OUTLINE_WORKFLOW_SECTION };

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
- 判断依据是问题本身：问的是某本书的内容，就搜那本书；问的是跨书比较，就把相关的几本都搜；问的是书里不会有的事实（实时信息、书外知识），就直接联网，不必先在书里白搜一轮。问题指向的书不在上面列出的书里时，先用 find_books 按书名/作者查到它的 bookId，再拿这个 id 去检索。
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
  findBooks: '- find_books：按书名/作者/关键词查书架，返回匹配书目与 bookId；要搜清单之外的书，先用它拿 id',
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
  writeArticle: '- write_article：把当前研究主题的大纲写成文章并落到画布，范围可以是整份大纲或其中一章',
} as const;

/**
 * 「生成文章」段：主 agent 用 write_article 的规矩。
 *
 * 不放 prompts/skills——那里是「一件工作怎么做」的规范（写作规范归写作执行器），这一段讲的是
 * 「什么时候委托、委托前要问清什么、完成后怎么向用户交代」，属于主 agent 的工具使用规则。
 * 范围与写作指示是它唯一要定的两件事：材料由系统按范围取，长文不进对话。
 */
const ARTICLE_SECTION = `
生成文章（本轮有研究主题时才适用）：
- 范围明确（写整份大纲，或指名写某一章）就直接调 write_article，不必先展开节点详情；用户同时提了
  风格或内容上的要求（「口语化一点」「重点展开第二章」），把它忠实转述进 instruction。
- 范围不明确就先用 read_outline 读骨架，在对话里问清是写整纲还是写哪一章，得到答复再调，不要自己猜。
- 生成完成后告诉用户画布上已经出现了文章节点、点开即可阅读，同一范围再生成一次会覆盖更新它；
  **不要把文章内容贴进对话**，简短确认一句就够。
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

/** 展示书目（bookContext.books）的截断上限：全书架索引另走 libraryIndex，不受它管 */
export const LIBRARY_LIST_LIMIT = 40;

/**
 * 眼前书目的收尾。书架上其余的书这一轮完全不列，不说这一句，模型只会在眼前这几本里
 * 硬挑一本最像的搜——「书架上还有别的书、且够得着」必须由 prompt 明说。
 */
const FIND_BOOKS_TAIL = '书架上的其他书不在此列：用 find_books 按书名/作者/关键词查到 bookId，再用 search_book 检索。';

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
 * 眼前的书：阅读器情境列当前在读那本，主题情境列主题成员书，书架页一本都不列。
 *
 * 不再罗列整个书架（旧口径列到四十本封顶）：那份清单既撑 token，又让模型挑书时被反复出现的
 * 旧书吸走，而清单之外的书对它压根不存在。改成「眼前的书给 id + 其余的自己查」——
 * 环境书目解决「这本书」这类指代，find_books 解决「书架上还有什么」，两件事各归各。
 *
 * 列出的 bookId 必须是真 id 且落在沙箱内（工具执行器按沙箱校验）：列了却搜不动的书只会让
 * 模型撞一次 scope_denied 再重来，最坏情况是它认定「工具坏了」转去编答案。
 */
function libraryContextOf(packet: FrozenTaskPacket): string {
  const allowed = new Set(packet.searchableBookIds);
  if (allowed.size === 0) {
    return '本轮没有可检索的书，只能依靠联网信息或你自己的知识作答。';
  }
  // 书名从全量索引里回查：主题成员书未必落在展示书目那份截断清单里
  const known = new Map<string, AgentBookRef>();
  for (const book of [...packet.libraryIndex, ...packet.bookContext.books]) {
    if (allowed.has(book.bookId)) known.set(book.bookId, book);
  }
  const linesOf = (ids: readonly string[]): string => ids
    .map(id => known.get(id))
    .filter((book): book is AgentBookRef => Boolean(book))
    .map(bookLine)
    .join('\n');
  const env = packet.environment;
  if (env.kind === 'reader' && env.bookId) {
    const lines = linesOf([env.bookId]);
    if (lines) return `用户正在读的这本书（search_book 的 bookId 直接用它）：\n${lines}\n${FIND_BOOKS_TAIL}`;
  }
  if (env.kind === 'workspace') {
    const lines = linesOf(env.topicBookIds ?? []);
    if (lines) {
      return `当前主题「${env.topicName ?? ''}」下的书（search_book 的 bookId 取值）：\n${lines}\n${FIND_BOOKS_TAIL}`;
    }
  }
  return FIND_BOOKS_TAIL;
}

function toolListOf(packet: FrozenTaskPacket): string {
  const lines: string[] = [TOOL_LINES.searchBook, TOOL_LINES.findBooks];
  if (packet.policy.webAllowed) lines.push(TOOL_LINES.searchWeb, TOOL_LINES.fetchUrl);
  lines.push(TOOL_LINES.readConversation);
  // 判据与 buildAgentTools 同源：prompt 里介绍一件本轮没下发的工具，只会让模型去调它
  if (packet.policy.importAllowed) lines.push(TOOL_LINES.importToBookshelf);
  if (packet.policy.outlineAllowed) {
    lines.push(TOOL_LINES.readOutline, TOOL_LINES.submitCanvasChangePlan, TOOL_LINES.writeArticle);
  }
  return lines.join('\n');
}

/**
 * 大纲那一段的三档：提炼轮出完整工作流、普通轮出短句、没有目标研究主题时整段缺席
 * （两件工具都没下发，讲一遍提炼纪律只是每轮白烧的 token）。
 *
 * 面板给的自定义纪律段替换的是**完整那一档**的文本（提炼质量就是靠调它做测评），
 * 门控与档位本身不受覆盖影响。
 *
 * 完整那一档的文本有三层优先级：显式传入的 outlineSection（Lab 试跑，只影响这一次）
 * > 本机生效中的 skill 覆盖（Lab 里【应用】过某个预设，见 skillPresetStore）> 代码常量。
 * 覆盖必须在**每次调用时**读，不能在模块加载时取一次——应用完不刷新页面就得不到新文本。
 *
 * 生成文章那一段跟着有主题的轮次走（提炼轮与普通轮都带上）：用户随时可能在主题里说
 * 「把这份大纲写成文章」，而它只有三条规矩，不值得为它另开一个占位符与一档门控。
 */
function outlineWorkflowOf(packet: FrozenTaskPacket, outlineSection?: string): string {
  if (!packet.policy.outlineAllowed) return '';
  const outline = packet.policy.extractionTurn
    ? outlineSection ?? getActiveSkillOverride('outlineExtraction')?.text ?? OUTLINE_WORKFLOW_SECTION
    : OUTLINE_BRIEF_SECTION;
  return `${outline}${ARTICLE_SECTION}`;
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
