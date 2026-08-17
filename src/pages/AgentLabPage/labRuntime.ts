/**
 * AgentLabPage/labRuntime.ts — 【dev-only】Lab 跑一次生产 agent 循环的装配（纯模块，不依赖 React）
 *
 * Lab 从「平行实现」改成「生产管线的观测壳」：循环、护栏、工具执行、出口校验、收尾链全部用
 * src/services/agentV2/ 下的生产模块，本文件只做三件事——
 *  1. 把 Lab 面板的输入装配成冻结任务包（生产口径下直接走生产的 buildAgentRunPlan，
 *     两侧同一个函数，装配不可能漂移；关掉生产口径才用面板直给的政策位另拼一份）；
 *  2. 给工具执行器注入**内存版登记簿**：Lab 是实验台，不往真 DB 写研究会话，但别名分配语义
 *     必须与登记簿一致（同 candidateRef 幂等回原别名，新 candidateRef 取 MAX+1）——否则
 *     Lab 里看到的 src_N 与生产不是一回事，测评结论就不可迁移；
 *  3. 循环结束后接生产收尾链（finalizeAgentAnswer），让 Lab 看得到「模型写的引用 → 晋升 →
 *     用户看到的角标」这条链上每一环的损耗。
 *
 * 检索 / 联网 / 读页用的是真服务（productionToolRuntimeDeps 的那三项），只有登记簿是桩。
 */

import {
  createStreamingModelCaller,
  runAgentLoop,
  type AgentDriverDeps,
  type AgentRunEvent,
  type AgentRunResult,
} from '@/services/agentV2/agent/agentDriver';
import {
  assembleTaskPacket,
  type AgentBookRef,
  type AgentEnvironment,
  type AgentQaPair,
  type FrozenTaskPacket,
} from '@/services/agentV2/agent/contextAssembly';
import { AGENT_SYSTEM_PROMPT_TEMPLATE, buildAgentSystemPrompt } from '@/services/agentV2/agent/agentSystemPrompt';
import { buildAgentRunPlan, webAllowedFor, type AgentRunPlan } from '@/services/agentV2/agent/runPlan';
import { DEFAULT_AGENT_LIMITS, type AgentLimits } from '@/services/agentV2/agent/limits';
import { AGENT_MODEL_STREAM_CONFIG } from '@/services/agentV2/agent/modelConfig';
import { createToolRuntime, productionToolRuntimeDeps, type ToolRuntimeDeps } from '@/services/agentV2/agent/toolRuntime';
import type { AgentEvidence } from '@/services/agentV2/agent/types';
import { finalizeAgentAnswer, type FinalizeAgentAnswerOutcome } from '@/services/agentV2/answer/finalizeAgentAnswer';
import { createInMemoryRegistry, type InMemoryRegistry } from '@/services/agentV2/testing/inMemoryRegistry';
import {
  bookRef,
  chapterRef,
  topicRef,
  type AgentFocus,
  type SourceConstraint,
} from '@/services/agentV2/protocol';
import { formatCurrentDateLine } from '@/services/agentV2/currentDate';

/**
 * Lab 的工具依赖：外部 IO 全走生产实现，只有登记簿三件套换成内存桩。三件必须整组替换——
 * 少替一件（历史上漏的是 upgradeCandidateSnapshot）就会落回真 SQLite，而 Lab 会话在库里
 * 没有行，读页升级失败后回落幂等短路，抓到的全文被丢掉。
 */
export function buildLabToolDeps(registry: InMemoryRegistry): ToolRuntimeDeps {
  return { ...productionToolRuntimeDeps, ...registry.toolDeps };
}

/**
 * 生产口径下被锁死的三个值。页面只读这里，对拍测试也只钉这里——同一个「生产值」在页面里
 * 再写一遍，改生产常量时就必然漏掉一处，而漏掉的那处不会报错，只会让 Lab 悄悄测的是别的东西。
 */
export const LAB_PRODUCTION_PARITY = {
  thinking: AGENT_MODEL_STREAM_CONFIG.thinking,
  limits: DEFAULT_AGENT_LIMITS,
  promptTemplate: AGENT_SYSTEM_PROMPT_TEMPLATE,
} as const;

/**
 * 面板上的环境选择。三档与生产的三个入口一一对应（书架页 / 单书阅读器 / 主题画布），
 * 但这里只收「用户选了什么」，不产出任何环境文案——文案由生产的 environmentFromFocus
 * 从焦点派生，Lab 侧再拼一份就是平行实现，改一句措辞两边立刻不一致。
 */
export type LabFocusSelection =
  | { kind: 'bookshelf' }
  | { kind: 'reader'; book?: AgentBookRef; chapter?: string }
  | { kind: 'workspace'; topicName: string; books: AgentBookRef[]; openBook?: AgentBookRef };

const bookRefLabel = (book: AgentBookRef) => ({ ref: bookRef(book.bookId), label: `《${book.title}》` });

/**
 * 面板选择 → 冻结焦点：
 *  - 阅读器入口冻结 currentBook（+ 章节，ref 与 label 都取章节名，同生产用 href 的口径）；
 *  - 工作台入口冻结 currentTopic + mentionedResources（主题下的书），正打开的那本只进
 *    openBook——它是环境线索，不是检索范围（见 protocol/shared.ts openBook 注释）；
 *  - 书架页没有任何焦点，返回 undefined（不造 'book:' 这样的脏 ref）。
 *
 * currentTopic.ref 由面板输入的主题名派生，与生产不同形（appEntry.focusFor 用的是
 * projects.id）：Lab 没有研究主题这张表，也不跑范围解析（见下方 labScopePlan，恒 library
 * 模式），这个 ref 只是喂给环境文案的展示占位，没有任何消费者拿它回表查值域。
 */
export function buildLabFocus(selection: LabFocusSelection): AgentFocus | undefined {
  if (selection.kind === 'reader') {
    if (!selection.book) return undefined;
    const chapter = selection.chapter?.trim();
    return {
      currentBook: bookRefLabel(selection.book),
      ...(chapter
        ? { currentChapter: { ref: chapterRef(selection.book.bookId, chapter), label: chapter } }
        : {}),
    };
  }
  if (selection.kind === 'workspace') {
    const topicName = selection.topicName.trim();
    if (!topicName) return undefined;
    return {
      currentTopic: { ref: topicRef(topicName), label: topicName },
      mentionedResources: selection.books.map(bookRefLabel),
      ...(selection.openBook ? { openBook: bookRefLabel(selection.openBook) } : {}),
    };
  }
  return undefined;
}

/**
 * Lab 的范围解析结果：恒为「全书架」+ 沙箱就是面板选中的那几本书。
 *
 * 生产的 taskScopeResolver 要调一次模型、要查主题成员，Lab 面板既没有主题也没有对话历史，
 * 跑那一步只会让面板每次运行多等一个 RTT、还引入一个与被测对象无关的变量。范围解析的
 * 对照测评自有单测，Lab 只负责观测循环本身。
 */
function labScopePlan(books: AgentBookRef[], webAllowed: boolean) {
  return {
    taskScope: { topicIds: [], bookIds: [], mode: 'library' as const },
    // Lab 不跑范围解析，硬边界与软偏好都取全部书：偏好留空会让 prompt 少一句建议，
    // 与生产的 library 模式（同样无偏好）保持一致更重要——这里跟着生产走。
    retrievalGrant: {
      allowedBookIds: books.map(book => book.bookId),
      preferredBookIds: [],
      webAllowed,
    },
  };
}

/** 两种装配口径的共同输入 */
export interface LabPlanInput {
  question: string;
  books: AgentBookRef[];
  /** 上一轮问答对，两侧任一为空即视为首轮（截断口径归组装层） */
  lastQaPair?: AgentQaPair;
  researchSessionId: string;
  conversationId: string;
}

/**
 * 生产口径装配：与生产接线层（agentAnswerActor.ts）调的是同一个 buildAgentRunPlan，
 * 本函数只做入参转交。环境线索走生产的 environmentFromFocus 从焦点派生——面板的环境
 * 选择器交出来的就是 appEntry.focusFor 同款焦点（buildLabFocus），三种入口都复现得出来。
 */
export function buildLabProductionPlan(
  input: LabPlanInput & {
    sourceConstraintMode: SourceConstraint['mode'];
    focus?: AgentFocus;
  },
): AgentRunPlan {
  return buildAgentRunPlan({
    question: input.question,
    books: input.books,
    // 面板上选中的那几本就是 Lab 知道的全部书，没有第二份全库清单
    libraryIndex: input.books,
    ...(input.focus ? { focus: input.focus } : {}),
    ...(input.lastQaPair ? { lastQaPair: input.lastQaPair } : {}),
    ...labScopePlan(input.books, webAllowedFor(input.sourceConstraintMode)),
    sourceConstraintMode: input.sourceConstraintMode,
    researchSessionId: input.researchSessionId,
    conversationId: input.conversationId,
  });
}

/**
 * 自由模式装配：两个政策位由面板直给（生产恒推 softBookPreference=false，这里能开着做对照
 * 测评），环境线索按单书阅读器口径伪造——生产的三态由 runPlan.environmentFromFocus 从冻结
 * 焦点派生，Lab 没有焦点，这里只保证 {{environment}} 不漏成字面量。
 */
export function buildLabFreePlan(
  input: LabPlanInput & { webAllowed: boolean; softBookPreference: boolean },
): AgentRunPlan {
  const packet = assembleTaskPacket({
    question: input.question,
    books: input.books,
    libraryIndex: input.books,
    environment: labEnvironment(input.books),
    ...(input.lastQaPair ? { lastQaPair: input.lastQaPair } : {}),
    ...labScopePlan(input.books, input.webAllowed),
    policy: { webAllowed: input.webAllowed },
    researchSessionId: input.researchSessionId,
    conversationId: input.conversationId,
  });
  return { packet, softBookPreference: input.softBookPreference };
}

/** 面板上只有「选中的书」这一个环境信号，按单书阅读器口径拼（只在自由模式生效） */
export function labEnvironment(books: AgentBookRef[]): AgentEnvironment {
  const book = books[0];
  if (!book) return { kind: 'bookshelf' };
  return { kind: 'reader', bookTitle: book.title, ...(book.author ? { author: book.author } : {}) };
}

export interface LabRunInput {
  /** 已装配好的运行计划（生产口径 / 自由模式各自的装配函数产出） */
  plan: AgentRunPlan;
  /** 面板里当前生效的模板（生产口径下即生产模板本身） */
  promptTemplate: string;
  /** 面板里当前生效的提炼纪律段；不给即用生产的那一段（同一条管道，Lab 才测得到纪律段改动） */
  promptOutlineSection?: string;
  thinking: boolean;
  limits: AgentLimits;
  /** 收尾链的来源约束：与装配用的那一个同源，收口链才和生产判一样的 source_forbidden */
  sourceConstraintMode: SourceConstraint['mode'];
  onEvent: (event: AgentRunEvent) => void;
  onAnswerDelta: (text: string) => void;
  /** 每次工具执行落地后回吐一次完整证据表，供时间线的证据卡片实时展开 */
  onEvidence: (evidence: AgentEvidence[]) => void;
  signal?: AbortSignal;
  /** 对拍测试注入脚本化模型；缺省即生产流式装配 */
  callModelStream?: AgentDriverDeps['callModelStream'];
  /** 固定当前日期（对拍测试用）；缺省取当天 */
  currentDateLine?: string;
}

export interface LabRunOutput {
  result: AgentRunResult;
  packet: FrozenTaskPacket;
  /** 本次真正发给模型的 system prompt（面板编辑后的模板解析结果） */
  systemPrompt: string;
  registry: InMemoryRegistry;
  /** 生产收尾链的产物；模型调用彻底失败（result.kind==='error'）时缺省 */
  finalize?: FinalizeAgentAnswerOutcome;
}

/** 跑一次生产 agent 循环 + 生产收尾链。抛错原样上抛，由页面显示。 */
export async function runLabAgent(input: LabRunInput): Promise<LabRunOutput> {
  const { packet, softBookPreference } = input.plan;
  const systemPrompt = buildAgentSystemPrompt(packet, {
    currentDateLine: input.currentDateLine ?? formatCurrentDateLine(),
    softBookPreference,
    template: input.promptTemplate,
    ...(input.promptOutlineSection ? { outlineSection: input.promptOutlineSection } : {}),
  });

  const registry = createInMemoryRegistry();
  // 轮次由驱动器推进，执行器现取（同生产装配 appEntryV2Assembly.ts）
  let round = 1;
  const runtime = createToolRuntime(
    {
      researchSessionId: packet.researchSessionId,
      currentTurnIndex: () => round - 1,
      searchableBookIds: packet.searchableBookIds,
      bookTitles: packet.bookTitles,
      libraryIndex: packet.libraryIndex,
      policy: packet.policy,
      importGrant: packet.importGrant,
    },
    buildLabToolDeps(registry),
  );

  const result = await runAgentLoop(packet, {
    callModelStream: input.callModelStream
      ?? createStreamingModelCaller('agentLab', { thinking: input.thinking }),
    executeTool: async (name, argsJson) => {
      const outcome = await runtime.executeTool(name, argsJson);
      input.onEvidence(runtime.evidenceList());
      return outcome;
    },
    evidenceList: runtime.evidenceList,
    limits: input.limits,
    systemPrompt,
    onEvent: event => {
      if (event.type === 'round_started') round = event.round;
      input.onEvent(event);
    },
    onAnswerDelta: input.onAnswerDelta,
    ...(input.signal ? { signal: input.signal } : {}),
  });

  if (result.kind === 'error') return { result, packet, systemPrompt, registry };

  const finalize = await finalizeAgentAnswer(
    {
      researchSessionId: packet.researchSessionId,
      conversationId: packet.conversationId,
      contract: { sourceConstraint: { mode: input.sourceConstraintMode } },
      answerText: result.answerText,
      guardEvents: result.guardEvents,
    },
    {
      candidateByAlias: registry.candidateByAlias,
      evidenceByCandidateRef: registry.evidenceByCandidateRef,
      insertEvidenceV2: registry.insertEvidenceV2,
      // soft 模式下 verifyCitationQuotes 被跳过，这颗抛错桩守的就是这条不变量：
      // 真被调到说明收尾链的 soft 语义变了，Lab 得当场炸而不是悄悄读一个空句子表
      chunkSentences: () => {
        throw new Error('soft 模式不应调用逐字验真');
      },
    },
  );
  return { result, packet, systemPrompt, registry, finalize };
}
