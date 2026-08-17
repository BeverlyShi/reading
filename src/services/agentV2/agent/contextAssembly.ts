/**
 * agent/contextAssembly.ts — 冻结任务包组装（硬切阶段 3，方案 §2.2/§3.4）
 *
 * 执行核（agentDriver）只认一个入参：**冻结任务包**。谁去查书目、
 * 谁去翻会话历史，执行核一概不知道——这层隔离是全局 Agent 化（阶段 2~4）只换注入内容、
 * 不动执行核的前提。
 *
 * 本模块零 IO：入参由接线层（appEntry）从 resourceResolver / conversationStore
 * 取好后传进来，这里只做归一化与拼形状，因此可以纯函数单测。
 *
 * 第一版包内容（方案已定论）：question + 书上下文 + 最近一轮问答对。
 * 带上最近一轮问答对的理由：本轮问题是单句，扛不住「你说的第二点展开讲讲」
 * 这类必须看到上一轮答案本身的追问，而这类追问在阅读产品里高频。
 */

import { sliceByCodePoints } from '../tokens';
import type { AgentExtraction, RetrievalGrant, RollingSummaryState, TaskScope } from '../protocol';
import type { ClaimRecallHit } from '../../canvas/claimEmbedding';
import type { OutlineDigest, OutlineSkeleton } from '../../canvas/outlineRead';
import { collectImportGrant, isImportGrantEmpty, type ImportGrant } from './importGrant';
import type { AgentToolPolicy } from './types';

/**
 * 上一轮答案的注入上限：追问要的是「上次说了什么」的骨架，不是逐字全文；
 * 长答案原样带进来会把每一轮的前缀撑肥（agent 循环上下文本就滚雪球）。
 */
const LAST_ANSWER_MAX_CHARS = 1200;
/** 上一轮问题一般是一句话，给个宽松上限只为防异常长输入 */
const LAST_QUESTION_MAX_CHARS = 400;

/** 本次可检索的一本书（书名/作者是给模型看的语境，bookId 是工具参数的取值域） */
export interface AgentBookRef {
  bookId: string;
  title: string;
  author?: string;
}

/** 书上下文：单书会话即长度为 1 的列表，多书会话按解析顺序排列 */
export interface AgentBookContext {
  books: AgentBookRef[];
}

/** 最近一轮问答对（用户原话 + 上次给出的答案） */
export interface AgentQaPair {
  question: string;
  answer: string;
}

/** 记忆里的一轮原文（角色 + 内容），形态与 LlmMessage 的对话轮一致，注入时逐条回灌 */
export interface AgentMemoryTurn {
  role: 'user' | 'assistant';
  content: string;
  /**
   * 这一轮的原始消息 ID，供 Context Manifest 记出处（「这段哪来的」要能追回原材料）。
   * 环境切换标注等合成轮没有对应的库内消息，缺省即「不是从某条消息来的」。
   */
  messageId?: string;
}

/**
 * 召回记忆：滚动摘要 + 近期轮次原文。
 *
 * 这个槽位把滚动摘要与近期原文送进 agent：IO 在 actor，截断与可用性判定在组装层，
 * 执行核只管把它铺进起始消息。
 */
export interface AgentRecalledMemories {
  /**
   * 可用的滚动摘要**原状态**；无可用摘要（stale/旧 schema/结构残缺）时缺省。
   *
   * 这里刻意不是拍好的文本：投影（安全字段过滤 + scope 投影 + envChanged 剥离）要逐条判断，
   * 还要把被过滤掉的条目记进 Manifest，那是 SessionSummaryProvider 的活；接线层只负责取数。
   */
  summary?: {
    state: RollingSummaryState;
    /** 本轮环境与摘要生成时的环境不同（切了主题/换了书） */
    envChanged: boolean;
  };
  /** 近期轮次原文，时间升序，已按 token 预算截断 */
  recentTurns: readonly AgentMemoryTurn[];
}

/**
 * 环境线索（C.2）：用户此刻在哪、在读什么。**不是检索范围**——范围由模型按问题自己判断，
 * 这里只提供「他现在看着什么」的语境，prompt 里会明确写清这层区别。
 * 结构化而非成句：措辞归 agentSystemPrompt.ts，本模块零文案。
 */
export interface AgentEnvironment {
  /** reader = 单书阅读器；workspace = 主题画布；bookshelf = 书架页（无特定阅读上下文） */
  kind: 'reader' | 'workspace' | 'bookshelf';
  /** reader：正在读的书 */
  bookTitle?: string;
  /**
   * reader：正在读那本书的 id。prompt 只列「眼前的书」之后，这一位是它在书目段里的唯一落点——
   * 没有 id 就只剩一个书名，模型没法直接调 search_book。
   */
  bookId?: string;
  author?: string;
  chapter?: string;
  /** workspace：主题名与主题下的书数 */
  topicName?: string;
  topicBookCount?: number;
  /**
   * workspace：主题成员书的书名与 id（焦点 mentionedResources 派生）。
   * 只报书数不报书名时，「这个主题」在 prompt 里没有任何可落地的对象，模型只能回退去
   * 最近对话里找——切主题后必然找回旧书；书名进环境段、id 供书目段逐本列出（libraryContextOf）。
   */
  topicBookTitles?: string[];
  topicBookIds?: string[];
  /** workspace：画布上正打开的那本书（scope.focusBookId 派生） */
  openBookTitle?: string;
}

/**
 * 大纲上下文（大纲 2.0 · PRD 13.5）：三层供给里前两层的**原材料**，取数在接线层
 * （agentAnswerActor 冻结时读一次），Provider 与工具 schema 只消费它，绝不自己去查库。
 *
 * 分成三块是因为它们的成本与时机完全不同：
 *  - `digest` 每轮都要（环境线索那一行），只有几个计数；
 *  - `skeleton` 只在点击入口预载（意图已明确，省掉一轮 read_outline）；对话入口不预载，
 *    由模型自己判断要不要读——普通问答白读一遍大纲是纯浪费；
 *  - `extraction` 是点击入口冻结的载荷（来源消息、用户补充要求）。
 */
export interface AgentOutlineContext {
  /** 目标研究主题（projects.id）。没有主题的会话整个 outline 段缺省。 */
  topicId: string;
  /** 轻量存在性摘要；取数失败即缺省（那一行提示随之消失，不编一个假数） */
  digest?: OutlineDigest;
  /** 点击入口预载的骨架；对话入口恒缺省 */
  skeleton?: OutlineSkeleton;
  /**
   * 与来源消息语义最接近的既有观点（冻结时向量召回，只在点击入口）。召回不可用 / 无命中
   * 即缺省——「没找到相似观点」与「没查过」是两件事，前者会被模型当成系统已经替它查过重。
   */
  candidates?: ClaimRecallHit[];
  /** 点击「提炼到画布」时冻结的载荷 */
  extraction?: AgentExtraction;
}

export interface FrozenTaskPacket {
  /** 本轮用户问题；以 user message 注入，不混入 system prompt */
  question: string;
  bookContext: AgentBookContext;
  /**
   * 全书架可检索书目，**不截断**：find_books 的匹配底表，也是检索沙箱与书名表的来源。
   * prompt 里只列眼前的书（在读那本 / 主题成员书），书架其余部分对模型是隐形的，
   * 只能靠查才够得着——所以索引这一份必须全。
   */
  libraryIndex: AgentBookRef[];
  /** 环境线索；调用方不给时按「书架页」处理（无上下文即无线索，不编一个） */
  environment: AgentEnvironment;
  /** 展示书目被 limit 截掉的书数；0 = 没有截断。prompt 不再列全书架，只有取数侧还看它 */
  libraryOmitted: number;
  /** 最近一轮问答对，首轮提问时缺省 */
  lastQaPair?: AgentQaPair;
  /** 召回记忆（摘要 + 近期轮次）；调用方不给时为「无摘要 + 空轮次」，行为同改造前 */
  recalledMemories: AgentRecalledMemories;
  /** 本轮范围（提问时冻结，循环内不再变）：前置解析取消后恒为 library */
  taskScope: TaskScope;
  /**
   * 本轮检索授权。`allowedBookIds`（硬边界，searchableBookIds 由它派生，工具执行器按它拦
   * bookId）恒等于全书架书目索引；`preferredBookIds`（软偏好）恒空——搜哪本是模型在循环里
   * 的判断，代码不再替它拍板。
   */
  retrievalGrant: RetrievalGrant;
  /**
   * 当前仍存在的全部主题 id（冻结沙箱时顺带查到的）。摘要投影拿它判定「条目的主题是不是
   * 已经被删了」——删掉的主题不该让条目跟着消失，就地降级进全局桶照常注入（兜底规则三）。
   * 空数组即「不知道有哪些主题」，此时一律按已删除处理，同样偏向多注入。
   */
  knownTopicIds: string[];
  /**
   * 主题 id → 成员书 id（冻结沙箱时顺带查到的）。摘要投影拿它把本轮的书展开成「包含这些书
   * 的主题」，好让在主题里记下的记忆，从单书入口再问那本书时也召得回来（见 summaryProjection）。
   * 空对象即「不知道谁包含谁」，此时行为与展开前完全一致。
   */
  topicMemberBooks: Record<string, string[]>;
  policy: AgentToolPolicy;
  /**
   * 本轮导入沙箱：用户自己给过的文件路径与链接。与 retrievalGrant 同一个定位——运行时权限点，
   * 工具执行器按它拦 sources，越界返回 import_denied（见 importGrant.ts）。
   */
  importGrant: ImportGrant;
  /**
   * 本次工具可碰的书 id 全集 = 检索沙箱，恒等于 libraryIndex。**不等于** bookContext.books
   * ——后者是展示口径（焦点书 ∪ 截断过的全库清单），这里才是权限边界：find_books 查到清单外
   * 的书，那个 id 拿去 search_book 必须搜得动。
   */
  searchableBookIds: string[];
  bookTitles: Map<string, string>;
  /** 大纲上下文；没有目标研究主题时缺省（policy.outlineAllowed 同步为 false） */
  outline?: AgentOutlineContext;
  researchSessionId: string;
  conversationId: string;
  /**
   * 本轮任务 id。写工具要它：ChangeSet 按 (taskId, planId) 记账，崩溃重放才认得出
   * 「这次写入已经做过了」。缺省（Lab 观测壳 / 单测）即不归属任何任务。
   */
  taskId: string;
}

export interface AssembleTaskPacketInput {
  question: string;
  /** 本次可检索的书（已由 resourceResolver 过滤过索引态）：焦点书 + 全库清单的并集 */
  books: AgentBookRef[];
  /**
   * 全书架可检索书目（见 FrozenTaskPacket.libraryIndex）。缺省即沿用 books——Lab 与单测
   * 没有独立的全库清单，展示书目就是它们知道的全部书。
   */
  libraryIndex?: AgentBookRef[];
  /** 环境线索，缺省视为书架页 */
  environment?: AgentEnvironment;
  /** 全库清单的截断数，缺省 0 */
  libraryOmitted?: number;
  lastQaPair?: AgentQaPair;
  /** 召回记忆（摘要 + 近期轮次）；由接线层从仓库取好并截断后传入，本模块只做归一化 */
  recalledMemories?: AgentRecalledMemories;
  /** 本轮范围（taskScopeWiring 冻结）：本模块只转交，不自己推断范围 */
  taskScope: TaskScope;
  /** 检索沙箱（同上）；本模块把 allowedBookIds 归一成 searchableBookIds */
  retrievalGrant: RetrievalGrant;
  /** 现存主题 id 清单，缺省空数组（见 FrozenTaskPacket.knownTopicIds） */
  knownTopicIds?: string[];
  /** 主题成员书映射，缺省空对象（见 FrozenTaskPacket.topicMemberBooks） */
  topicMemberBooks?: Record<string, string[]>;
  /** 显式 book_only 等政策决策由接线层给出，本模块不推断 */
  policy?: Pick<AgentToolPolicy, 'webAllowed'>;
  /** 大纲上下文（接线层读好传入）；不给即本轮没有研究主题 */
  outline?: AgentOutlineContext;
  researchSessionId: string;
  conversationId: string;
  /** 本轮任务 id；缺省即空串（Lab 观测壳与部分单测没有真任务） */
  taskId?: string;
}

function trimmed(value: string | undefined): string {
  return (value ?? '').trim();
}

/** 书目归一：按 bookId 去重去空、书名缺失时用 bookId 顶上（展示清单与全库索引同一把尺子） */
function normalizeBooks(list: readonly AgentBookRef[]): AgentBookRef[] {
  const books: AgentBookRef[] = [];
  const seen = new Set<string>();
  for (const book of list) {
    const bookId = trimmed(book.bookId);
    if (!bookId || seen.has(bookId)) continue;
    seen.add(bookId);
    const author = trimmed(book.author);
    books.push({
      bookId,
      title: trimmed(book.title) || bookId,
      ...(author ? { author } : {}),
    });
  }
  return books;
}

/**
 * 组装冻结任务包。
 *
 * 归一化口径：
 * - 书列表按 bookId 去重并丢掉 id 为空的条目（工具参数的取值域必须干净，模型照抄会用它）；
 * - 全库索引（find_books 的匹配底表）走同一把尺子归一，不给即沿用书列表；
 * - 书名缺失时用 bookId 顶上，宁可难看也不给模型一个空书名；
 * - multiBook 由归一化后的书数派生，不由调用方声明——两处各说各话时模型会看到不存在的旋钮；
 * - 上一轮问答对任一侧为空即整体丢弃（半截的问答对只会让模型误解上下文）；
 * - 沙箱书 id 同书列表口径去重去空，但**不与书列表求交**：沙箱是权限，书列表是展示，
 *   两者由接线层保证同源（都出自本轮那份可检索书目），这里不替它做二次判断；
 * - 召回记忆里内容为空的轮次丢弃；摘要状态原样转交（投影归 SessionSummaryProvider）；
 * - 环境线索缺省即「书架页」（没有真信号就不造假信号，同 resourceResolver 的口径）。
 */
export function assembleTaskPacket(input: AssembleTaskPacketInput): FrozenTaskPacket {
  const books = normalizeBooks(input.books);
  const libraryIndex = normalizeBooks(input.libraryIndex ?? input.books);

  // 书名表按全量索引建：沙箱也是全量的，回执里出现清单外那本书时得报得出书名而不是一串 id
  const bookTitles = new Map<string, string>();
  for (const book of [...libraryIndex, ...books]) bookTitles.set(book.bookId, book.title);

  const lastQuestion = trimmed(input.lastQaPair?.question);
  const lastAnswer = trimmed(input.lastQaPair?.answer);
  const lastQaPair: AgentQaPair | undefined = lastQuestion && lastAnswer
    ? {
        question: sliceByCodePoints(lastQuestion, LAST_QUESTION_MAX_CHARS),
        answer: sliceByCodePoints(lastAnswer, LAST_ANSWER_MAX_CHARS),
      }
    : undefined;

  const allowedBookIds: string[] = [];
  for (const raw of input.retrievalGrant.allowedBookIds) {
    const bookId = trimmed(raw);
    if (bookId && !allowedBookIds.includes(bookId)) allowedBookIds.push(bookId);
  }
  // 软偏好同样归一，并且**必须收敛在硬边界之内**：偏好一本不让搜的书，模型照它去搜只会
  // 撞 scope_denied，而那本书压根不在书目里——它连编都编不出来。
  const preferredBookIds: string[] = [];
  for (const raw of input.retrievalGrant.preferredBookIds ?? []) {
    const bookId = trimmed(raw);
    if (bookId && allowedBookIds.includes(bookId) && !preferredBookIds.includes(bookId)) {
      preferredBookIds.push(bookId);
    }
  }

  const summary = input.recalledMemories?.summary;
  const recalledMemories: AgentRecalledMemories = {
    ...(summary ? { summary } : {}),
    recentTurns: (input.recalledMemories?.recentTurns ?? [])
      .filter(turn => trimmed(turn.content))
      .map(turn => ({
        role: turn.role,
        content: turn.content.trim(),
        ...(turn.messageId ? { messageId: turn.messageId } : {}),
      })),
  };

  // 导入沙箱与检索沙箱同源同时机：都在提问时冻好，循环内不再变。它取的是**用户说过的话**
  // （本轮问题 + 近期轮次里 user 侧那些），所以本模块自己就能算，不用接线层再喂一份。
  const importGrant = collectImportGrant({
    question: input.question,
    recentTurns: recalledMemories.recentTurns,
  });

  return {
    question: trimmed(input.question),
    bookContext: { books },
    libraryIndex,
    environment: input.environment ?? { kind: 'bookshelf' },
    libraryOmitted: Math.max(0, input.libraryOmitted ?? 0),
    ...(lastQaPair ? { lastQaPair } : {}),
    recalledMemories,
    taskScope: input.taskScope,
    retrievalGrant: { ...input.retrievalGrant, allowedBookIds, preferredBookIds },
    knownTopicIds: input.knownTopicIds ?? [],
    topicMemberBooks: input.topicMemberBooks ?? {},
    policy: {
      // multiBook 按**硬边界**大小算，也就是 bookId 参数的取值域。检索沙箱与范围解耦之后
      // 这个数恒等于全部可检索的书，于是书架多于一本时旋钮就一直亮着——这正是要的：
      // 搜哪本由模型自己判断（软偏好写在 prompt 里给它当建议），不再由前置解析替它决定。
      webAllowed: input.policy?.webAllowed ?? true,
      multiBook: allowedBookIds.length > 1,
      // 同 multiBook：政策位由沙箱派生，不由调用方声明。没有可导入的东西却把工具摆出去，
      // 模型只能凭空编一个来源，而那正是 import_denied 要拦的事——不如不给
      importAllowed: !isImportGrantEmpty(importGrant),
      // 同上：有没有目标研究主题决定这两件工具有没有作用对象。纯书 / 书架页会话给了
      // read_outline，模型只能编一个 topicId 出来
      outlineAllowed: Boolean(input.outline?.topicId),
      // 提炼轮的判据就是「点击入口冻结了提炼载荷」，与 agentDriver 记 extractionTask 同源。
      // 它只切 prompt 里那段工作流的详略，工具下发仍看 outlineAllowed
      extractionTurn: Boolean(input.outline?.extraction),
    },
    importGrant,
    searchableBookIds: allowedBookIds,
    bookTitles,
    ...(input.outline?.topicId ? { outline: input.outline } : {}),
    researchSessionId: input.researchSessionId,
    conversationId: input.conversationId,
    taskId: input.taskId ?? '',
  };
}
