/**
 * AgentLabPage/labRuntime.ts — 【dev-only】Skill Lab 跑一次生产 agent 循环的装配（纯模块，不依赖 React）
 *
 * Lab 从「平行实现」改成「生产管线的观测壳」：循环、护栏、工具执行、出口校验、收尾链全部用
 * src/services/agentV2/ 下的生产模块，本文件只做四件事——
 *  1. 把 Lab 面板的输入装配成冻结任务包（直接走生产的 buildAgentRunPlan，两侧同一个函数，
 *     装配不可能漂移）；提炼试跑另有一条入口（buildLabExtractionPlan），把点击入口那份
 *     提炼载荷与大纲上下文照生产口径冻进包里；
 *  2. 给工具执行器注入**内存版登记簿**：Lab 是实验台，不往真 DB 写研究会话，但别名分配语义
 *     必须与登记簿一致（同 candidateRef 幂等回原别名，新 candidateRef 取 MAX+1）——否则
 *     Lab 里看到的 src_N 与生产不是一回事，测评结论就不可迁移；
 *  3. 提炼试跑时把写大纲那件工具换成**演练桩**：只跑校验与风险重算两步纯函数，不落库、
 *     不执行，回执与真提交同形状——模型照常收尾，画布一个字节都不变；
 *  4. 循环结束后接生产收尾链（finalizeAgentAnswer），让 Lab 看得到「模型写的引用 → 晋升 →
 *     用户看到的角标」这条链上每一环的损耗。
 *
 * 检索 / 联网 / 读页 / 读大纲用的是真服务（productionToolRuntimeDeps 的那几项），
 * 只有登记簿与写大纲是桩。
 *
 * 写作试跑（runLabArticleWrite）同一条思路：执笔走生产执行器 executeWriteArticle 本身，
 * 取材与流式都是真的，只有产出物 CRUD 与写作事件换成内存桩——画布订阅着 articleEvents，
 * Lab 试跑不得惊动它。
 */

import {
  createStreamingModelCaller,
  runAgentLoop,
  type AgentDriverDeps,
  type AgentRunEvent,
  type AgentRunResult,
} from '@/services/agentV2/agent/agentDriver';
import type {
  AgentBookRef,
  AgentOutlineContext,
  AgentQaPair,
  FrozenTaskPacket,
} from '@/services/agentV2/agent/contextAssembly';
import { buildAgentSystemPrompt } from '@/services/agentV2/agent/agentSystemPrompt';
import { buildAgentRunPlan, webAllowedFor, type AgentRunPlan } from '@/services/agentV2/agent/runPlan';
import { DEFAULT_AGENT_LIMITS, type AgentLimits } from '@/services/agentV2/agent/limits';
import { AGENT_MODEL_STREAM_CONFIG } from '@/services/agentV2/agent/modelConfig';
import { createToolRuntime, productionToolRuntimeDeps, type ToolRuntimeDeps } from '@/services/agentV2/agent/toolRuntime';
import type { AgentEvidence } from '@/services/agentV2/agent/types';
import { finalizeAgentAnswer, type FinalizeAgentAnswerOutcome } from '@/services/agentV2/answer/finalizeAgentAnswer';
import {
  executeWriteArticle,
  type ArticleDraftContext, type ArticleDraftDeps, type WriteArticleReceipt,
} from '@/services/articleDraftService';
import type { DraftNode } from '@/services/prompts/articleDraft';
import type { CanvasArticle } from '@/services/canvas/types';
import { createInMemoryRegistry, type InMemoryRegistry } from '@/services/agentV2/testing/inMemoryRegistry';
import {
  bookRef,
  chapterRef,
  topicRef,
  type AgentFocus,
  type SourceConstraint,
} from '@/services/agentV2/protocol';
import { formatCurrentDateLine } from '@/services/agentV2/currentDate';
import {
  OP_LABEL_CN, normalizeChangePlan, planIdOf,
  type CanvasChangeOpType, type CanvasChangePlanOperation,
} from '@/services/canvas/changePlan';
import { recomputePlanRisk } from '@/services/canvas/changePlanRisk';
import { refKindOf, validateChangePlan } from '@/services/canvas/changePlanValidate';
import { loadOutlineSnapshot } from '@/services/canvas/changeSetStore';
import type { ChangeOpOutcome, ChangePlanResult } from '@/services/canvas/changeSetExecutor';
import type { OutlineDigest, OutlineSkeleton } from '@/services/canvas/outlineRead';

/**
 * 提炼试跑的演练模式。写大纲那件工具换成只算不写的桩，读大纲两件仍走真服务（只读，安全）。
 */
export interface LabOutlineDryRun {
  /** Lab 合成对话的消息 id 全集（sourceMessageIds 验真的取值域，同生产 loadSessionMessageIds） */
  sessionMessageIds: string[];
}

/**
 * Lab 的工具依赖：外部 IO 全走生产实现，只有登记簿三件套换成内存桩。三件必须整组替换——
 * 少替一件（历史上漏的是 upgradeCandidateSnapshot）就会落回真 SQLite，而 Lab 会话在库里
 * 没有行，读页升级失败后回落幂等短路，抓到的全文被丢掉。
 *
 * 给了演练模式再多替两件（写大纲 + 消息 id 全集）：**只替换、不新增键**，Lab 与生产的依赖
 * 键集必须一直相等，否则「Lab 少接了一件工具」这种漏装配没有任何一处会报错。
 */
export function buildLabToolDeps(
  registry: InMemoryRegistry,
  dryRun?: LabOutlineDryRun,
): ToolRuntimeDeps {
  const deps: ToolRuntimeDeps = { ...productionToolRuntimeDeps, ...registry.toolDeps };
  if (!dryRun) return deps;
  return {
    ...deps,
    submitChangePlan: input => dryRunSubmitChangePlan(input),
    // Lab 的对话是合成的，库里没有对应的消息行；消息归属验真按「必过」处理（页面横幅照实说明）
    loadSessionMessageIds: async () => dryRun.sessionMessageIds,
  };
}

/**
 * 生产口径下被锁死的两个值。页面只读这里，对拍测试也只钉这里——同一个「生产值」在页面里
 * 再写一遍，改生产常量时就必然漏掉一处，而漏掉的那处不会报错，只会让 Lab 悄悄测的是别的东西。
 *
 * 整份模板下线（Lab 不再编辑 system prompt 模板，只调 skill 文本）之后这里不再冻结模板：
 * 跑的恒是生产模板，没有第二种可能，留一位死配置只会让人以为它还有开关。
 */
export const LAB_PRODUCTION_PARITY = {
  thinking: AGENT_MODEL_STREAM_CONFIG.thinking,
  limits: DEFAULT_AGENT_LIMITS,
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
 * projects.id）：Lab 没有研究主题这张表，范围也恒为全书架（见下方 labScopePlan，恒 library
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
 * Lab 的本轮范围：恒为「全书架」+ 沙箱就是面板选中的那几本书，与生产同口径——生产侧
 * 沙箱恒等于全量书目索引，而面板选中的这几本就是 Lab 知道的全部书。
 */
function labScopePlan(books: AgentBookRef[], webAllowed: boolean) {
  return {
    taskScope: { topicIds: [], bookIds: [], mode: 'library' as const },
    retrievalGrant: {
      allowedBookIds: books.map(book => book.bookId),
      preferredBookIds: [],
      webAllowed,
    },
  };
}

/** 装配口径的共同输入 */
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
    /** 大纲上下文（提炼试跑才有）：政策位 outlineAllowed / extractionTurn 由组装层从它派生 */
    outline?: AgentOutlineContext;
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
    ...(input.outline ? { outline: input.outline } : {}),
    researchSessionId: input.researchSessionId,
    conversationId: input.conversationId,
  });
}

// ── 提炼试跑 ───────────────────────────────────────────────────────────────────

/**
 * Lab 合成的那条「被提炼的回答」的消息 id。生产里它是真消息行的 id（提炼载荷指着它，
 * 变更计划的 sourceMessageIds 也抄它）；Lab 的对话是用户粘的一段文本，没有库内的行，
 * 所以给一个固定的合成 id，让整条链上「谁是来源」这件事仍然说得通。
 */
export const LAB_SAMPLE_MESSAGE_ID = 'agent-lab:sample';

export interface LabExtractionInput {
  /** 目标研究主题（projects.id）：模型自报的一律不采信，工具执行器按它判 topic_mismatch */
  topicId: string;
  /** 主题名，只用于环境线索那一句（同生产 workspace 入口） */
  topicName: string;
  /** 用户粘进来的对话样本（要提炼的问答内容） */
  sample: string;
  books: AgentBookRef[];
  /** 现场读到的大纲摘要 / 骨架；读不到即缺省（同生产 outlineContextFor 的降级口径） */
  digest?: OutlineDigest;
  skeleton?: OutlineSkeleton;
  researchSessionId: string;
  conversationId: string;
}

/**
 * 提炼轮那条用户消息。措辞照生产入口（ChatPanel/extractionEntry.extractionEntryForMessage），
 * 只把那 40 字摘要换成样本原文——生产那句里的摘要只为指认「哪一条」，正文靠会话历史与
 * sourceMessageIds 回查得到，而 Lab 没有真会话，样本不嵌进这句话模型就看不到要提炼什么。
 */
export function labExtractionText(sample: string): string {
  return `请把这条回答提炼到画布：「${sample.trim()}」`;
}

/**
 * 提炼试跑的装配：走的还是 buildLabProductionPlan（同一个 buildAgentRunPlan），只是多冻一份
 * 大纲上下文——`outlineAllowed` / `extractionTurn` 两个政策位都由组装层从它派生，Lab 不自己
 * 摆开关（摆一个就等于在这里另立一套判据）。
 *
 * candidates 一律缺省：那是冻结时的向量召回，Lab 不跑它——「没找到相似观点」与「没查过」
 * 是两件事，编一个空数组会被模型当成系统已经替它查过重（同 outlineContextFor 的注释）。
 */
export function buildLabExtractionPlan(input: LabExtractionInput): AgentRunPlan {
  const outline: AgentOutlineContext = {
    topicId: input.topicId,
    ...(input.digest ? { digest: input.digest } : {}),
    ...(input.skeleton ? { skeleton: input.skeleton } : {}),
    // 点击入口冻结的提炼载荷，形状同 ChatPanel/extractionEntry 的 OutlineExtractionEntry
    extraction: { topicId: input.topicId, sourceMessageIds: [LAB_SAMPLE_MESSAGE_ID] },
  };
  return buildLabProductionPlan({
    question: labExtractionText(input.sample),
    books: input.books,
    // 生产的提炼入口都在主题工作台里点，环境线索照那一档来
    ...(() => {
      const focus = buildLabFocus({ kind: 'workspace', topicName: input.topicName, books: input.books });
      return focus ? { focus } : {};
    })(),
    // 提炼轮没有来源约束（用户没在对话里显式说「只看书」），同生产缺省档
    sourceConstraintMode: 'none',
    outline,
    researchSessionId: input.researchSessionId,
    conversationId: input.conversationId,
  });
}

/**
 * 写大纲的演练桩：**只跑生产那两步纯函数**（校验 → 风险重算），不落 ChangeSet、不执行、
 * 不碰画布，再把结果合成为与真提交同形状的回执。
 *
 * 为什么要走真校验而不是一律返回成功：提炼 skill 调不调得动这件工具、id 抄没抄对、版本号
 * 填没填对，全靠驳回回执才看得见——桩一律放行的话，Lab 里跑得最漂亮的那份 skill 到了生产
 * 会被整批驳回。快照走真库（只读），所以驳回的原因与生产逐字同源。
 *
 * 与生产的唯一差别是「写」这一步没发生：executed 里那些 createdId 是当场编的（真提交时
 * 由执行器预分配后落库），本次运行里模型再拿它去 read_outline 是查不到的——页面顶部那条
 * 常驻横幅说的就是这件事。
 */
async function dryRunSubmitChangePlan(input: {
  plan: Parameters<NonNullable<ToolRuntimeDeps['submitChangePlan']>>[0]['plan'];
  sessionMessageIds: string[];
}): Promise<ChangePlanResult> {
  const plan = normalizeChangePlan(input.plan);
  const planId = planIdOf(plan);
  const snapshot = await loadOutlineSnapshot(plan.topicId);
  // 消息归属按「必过」处理：Lab 的对话是合成的，计划圈的那几条本就不在库里，
  // 拿它当驳回理由只会把每一次试跑都堵死在同一处，而那一处恰恰不是要测的东西
  const sessionMessageIds = [...new Set([...input.sessionMessageIds, ...plan.sourceMessageIds])];

  const validation = validateChangePlan(plan, snapshot, { sessionMessageIds });
  if (!validation.ok) {
    return {
      planId,
      status: 'rejected',
      executed: [],
      pending: [],
      rejected: validation.rejections,
      summary: `本次没有写入任何内容：计划被整批驳回（${validation.rejections.length} 处问题）。`,
      outlineVersion: validation.currentVersion,
      duplicate: false,
    };
  }

  const risk = recomputePlanRisk(plan, snapshot, validation.refKinds);
  const outcomes = plan.operations.map((operation, seq): ChangeOpOutcome => ({
    seq,
    op: operation.op,
    risk: risk.ops[seq].risk,
    reason: operation.reason,
    riskNote: risk.ops[seq].note,
    ...(operation.ref ? { ref: operation.ref } : {}),
    // 新建类操作在真提交时会拿到预分配的真实 id；演练里当场编一个，回执形状才不缺一块
    ...(refKindOf(operation.op) ? { createdId: crypto.randomUUID() } : {}),
    ...(operation.targetId ? { targetId: operation.targetId } : {}),
  }));
  // 整批一个去向：任一高风险即全份转待确认（同 submitChangePlan 的 risk.overall 判据）
  const awaiting = risk.overall === 'high';
  return {
    planId,
    status: awaiting ? 'awaiting_confirm' : 'applied',
    executed: awaiting ? [] : outcomes,
    pending: awaiting ? outcomes : [],
    rejected: [],
    summary: dryRunSummary(plan.operations, awaiting),
    outlineVersion: snapshot.outlineVersion,
    duplicate: false,
  };
}

/** 变更摘要，措辞同 changeSetExecutor.summarize（那个是私有的，这里只能照抄同一套口径）。 */
function dryRunSummary(operations: CanvasChangePlanOperation[], awaiting: boolean): string {
  const counts = new Map<string, number>();
  for (const operation of operations) {
    counts.set(operation.op, (counts.get(operation.op) ?? 0) + 1);
  }
  const lines = [...counts.entries()].map(
    ([opType, n]) => `${OP_LABEL_CN[opType as CanvasChangeOpType] ?? opType} ${n} 项`,
  );
  const head = awaiting ? '以下变更影响既有内容，等待确认' : '已更新大纲';
  return [head, ...lines].join('\n');
}

// ── 写作试跑 ───────────────────────────────────────────────────────────────────

/**
 * Lab 试跑那篇文章的产出物 id。写作执行器的中止注册表按 articleId 记账（页面上的「停止」
 * 只拿得到 id），所以这里给一个固定值，页面照 abortArticleWrite(LAB_ARTICLE_ID) 中止。
 * 它不落任何一张真表——beginWrite 是内存桩，这一行只活在本次试跑里。
 */
export const LAB_ARTICLE_ID = 'agent-lab:article';

export interface LabArticleWriteInput {
  /** 目标研究主题（projects.id），同大纲侧口径 */
  topicId: string;
  /** 章节岛 id；不给即整份大纲 */
  islandId?: string;
  /** 写作指示（用户对这篇文章提的额外要求），可空 */
  instruction?: string;
  /** 编辑区当前那份写作 skill（本次执笔的 system prompt） */
  skillText: string;
  /** 流式增量：每次拿到的是写到当下的全文（同 articleEvents 的 delta 口径） */
  onDelta: (content: string) => void;
  /** 单测注入取材与流式；缺省即真取材（只读）+ 生产流式 */
  draftDeps?: Partial<ArticleDraftDeps>;
}

/**
 * 跑一次生产写作执行器（executeWriteArticle 本体，不是仿写）。与生产的差别只有产出物那一侧：
 * beginWrite 合成一行内存产出物、落库两件空操作、写作事件不进 articleEvents（画布订阅着它，
 * 试跑发一条就会在真画布上冒出一个不存在的节点）——增量改由 onDelta 上抛给页面自己渲染。
 *
 * 取材走真 loadArticleDraftContext（只读），流式走真 chatStream：这一页要测的恰恰是
 * 「这份 skill 配上这份材料写出来什么」，两头都换桩就什么都没测到。
 */
export async function runLabArticleWrite(input: LabArticleWriteInput): Promise<WriteArticleReceipt> {
  const at = Date.now();
  const instruction = input.instruction?.trim() ?? '';
  return executeWriteArticle(
    {
      topicId: input.topicId,
      ...(input.islandId ? { islandId: input.islandId } : {}),
      ...(instruction ? { instruction } : {}),
    },
    {
      ...input.draftDeps,
      skillText: input.skillText,
      beginWrite: async begin => ({
        id: LAB_ARTICLE_ID,
        topicId: begin.topicId,
        islandId: begin.islandId ?? '',
        title: begin.title,
        content: '',
        status: 'generating',
        instruction: begin.instruction ?? '',
        createdAt: at,
        updatedAt: at,
      } satisfies CanvasArticle),
      updateContent: async () => {},
      finishWrite: async () => {},
      emit: event => {
        if (event.type === 'delta' || event.type === 'finish') input.onDelta(event.content);
      },
      // 时钟钉死：落库是空操作，节流那条链连一次都不必醒来
      now: () => 0,
    },
  );
}

/** 一个观点在取材包里的份量（含其子树，两层视图里下沉的那些也算在父观点头上） */
export interface LabDraftNodeSummary {
  text: string;
  /** 入选的材料条数 */
  materials: number;
  /** 被材料预算截掉的条数 */
  omitted: number;
}

export interface LabDraftChapterSummary {
  title: string;
  /** 观点 / 问题节点数（含各级子节点） */
  nodes: number;
  materials: number;
  omitted: number;
  /** 顶层观点逐个的份量；更深的层级并进各自的顶层观点里 */
  claims: LabDraftNodeSummary[];
}

export interface LabDraftContextSummary {
  scopeKind: ArticleDraftContext['scopeKind'];
  chapters: LabDraftChapterSummary[];
  relations: number;
  materialsTruncated: boolean;
  nodeCount: number;
}

function tallyNode(node: DraftNode): { nodes: number; materials: number; omitted: number } {
  return (node.children ?? []).reduce((acc, child) => {
    const sub = tallyNode(child);
    return {
      nodes: acc.nodes + sub.nodes,
      materials: acc.materials + sub.materials,
      omitted: acc.omitted + sub.omitted,
    };
  }, { nodes: 1, materials: node.materials.length, omitted: node.omitted });
}

/**
 * 取材包概况：写作试跑的差异化观测——执笔前先看清楚「这次到底带了多少料进去」。
 * 纯函数，页面只负责摆版式；截断那一位（omitted / materialsTruncated）是重点，
 * 材料预算触顶时靠后的观点只剩陈述句，而成文出来是看不出这件事的。
 */
export function summarizeArticleDraftContext(context: ArticleDraftContext): LabDraftContextSummary {
  return {
    scopeKind: context.scopeKind,
    chapters: context.chapters.map(chapter => {
      const claims = chapter.nodes.map(node => {
        const tally = tallyNode(node);
        return { text: node.text, materials: tally.materials, omitted: tally.omitted };
      });
      const totals = chapter.nodes.map(tallyNode);
      return {
        title: chapter.title,
        nodes: totals.reduce((n, t) => n + t.nodes, 0),
        materials: totals.reduce((n, t) => n + t.materials, 0),
        omitted: totals.reduce((n, t) => n + t.omitted, 0),
        claims,
      };
    }),
    relations: context.relations.length,
    materialsTruncated: context.materialsTruncated,
    nodeCount: context.nodeCount,
  };
}

export interface LabRunInput {
  /** 已装配好的运行计划（buildLabProductionPlan / buildLabExtractionPlan 产出） */
  plan: AgentRunPlan;
  /** 跑的模板；缺省即生产模板本身（页面不再有模板编辑口，只有对拍测试显式传） */
  promptTemplate?: string;
  /** 面板里当前生效的提炼纪律段；不给即用生产的那一段（同一条管道，Lab 才测得到纪律段改动） */
  promptOutlineSection?: string;
  /** 提炼试跑的演练模式：写大纲只算不写（不给即写大纲走生产执行器） */
  outlineDryRun?: LabOutlineDryRun;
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
    ...(input.promptTemplate ? { template: input.promptTemplate } : {}),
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
      // 同生产装配（appEntryV2Assembly.ts）：会话 id 与目标主题只能由接线层给，
      // 少给 outlineTopicId，大纲三件工具一调就是 outline_unavailable
      conversationId: packet.conversationId,
      ...(packet.outline ? { outlineTopicId: packet.outline.topicId } : {}),
    },
    buildLabToolDeps(registry, input.outlineDryRun),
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
