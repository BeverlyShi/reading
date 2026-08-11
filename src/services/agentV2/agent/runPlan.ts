/**
 * agent/runPlan.ts — 「契约 → 冻结任务包 + 政策措辞」的纯推导
 *
 * 从接线层（agentAnswerActor.ts）里抽出来的一段纯计算：webAllowed / softBookPreference 怎么
 * 从 sourceConstraint 与书目推出来，是生产与 Lab 都必须一致的口径——Lab 面板上那两个开关如果
 * 跟这里推的不是同一套，Lab 的测评结论就迁不回生产。零 IO，可纯函数单测。
 */

import {
  assembleTaskPacket,
  type AgentBookRef,
  type AgentEnvironment,
  type AgentQaPair,
  type AgentRecalledMemories,
  type FrozenTaskPacket,
} from './contextAssembly';
import { parseRef, type ProbeContextFocus, type SourceConstraint } from '../protocol';

export interface AgentRunPlanInput {
  resolvedQuestion: string;
  books: AgentBookRef[];
  /** 发送时冻结的焦点：环境线索一句话从它机械派生 */
  focus?: ProbeContextFocus;
  /** 全库清单被截断的书数，原样转交组装层 */
  libraryOmitted?: number;
  lastQaPair?: AgentQaPair;
  /** 召回记忆（摘要 + 近期轮次）：由 actor 读库并截断后传入，这里只转交给组装层 */
  recalledMemories?: AgentRecalledMemories;
  sourceConstraintMode: SourceConstraint['mode'];
  researchSessionId: string;
  conversationId: string;
}

export interface AgentRunPlan {
  packet: FrozenTaskPacket;
  /** 「优先翻书」的软偏好，只改 prompt 措辞，不裁工具 */
  softBookPreference: boolean;
}

/** 焦点里的书名标签自带书名号（`《活着》`），环境线索按结构化字段存，措辞归 prompt 层 */
function titleOf(label: string | undefined): string | undefined {
  const title = (label ?? '').replace(/^《|》$/g, '').trim();
  return title || undefined;
}

/**
 * 冻结焦点 → 环境线索（C.2）。三种入口按 focusFor（appEntry.ts）冻结出的字段区分：
 * 主题工作台有 currentTopic，单书阅读器有 currentBook，两者皆无即书架页。
 * 作者从本次书目里回查——焦点只冻结了 ref 与展示标签，没有作者。
 */
export function environmentFromFocus(
  focus: ProbeContextFocus | undefined,
  books: AgentBookRef[],
): AgentEnvironment {
  if (focus?.currentTopic) {
    const openBookTitle = titleOf(focus.openBook?.label);
    const members = focus.mentionedResources ?? [];
    const topicBookTitles = members
      .map(resource => titleOf(resource.label))
      .filter((title): title is string => Boolean(title));
    const topicBookIds = members
      .map(resource => parseRef(resource.ref)?.id)
      .filter((id): id is string => Boolean(id));
    return {
      kind: 'workspace',
      topicName: focus.currentTopic.label,
      topicBookCount: members.length,
      ...(topicBookTitles.length > 0 ? { topicBookTitles } : {}),
      ...(topicBookIds.length > 0 ? { topicBookIds } : {}),
      ...(openBookTitle ? { openBookTitle } : {}),
    };
  }
  const bookTitle = titleOf(focus?.currentBook?.label);
  if (bookTitle) {
    const bookId = focus?.currentBook ? parseRef(focus.currentBook.ref)?.id : undefined;
    const author = books.find(book => book.bookId === bookId)?.author;
    const chapter = focus?.currentChapter?.label;
    return {
      kind: 'reader',
      bookTitle,
      ...(author ? { author } : {}),
      ...(chapter ? { chapter } : {}),
    };
  }
  return { kind: 'bookshelf' };
}

/**
 * 显式 book_only 与推断出的软偏好在 SourceConstraint 里没有区分位（protocol/shared.ts
 * 只有四个 mode）。从简：约束存在即按硬政策处理（联网工具不进工具列表）。
 *
 * softBookPreference 恒 false（C.2）：范围判断已经内化进 system prompt 的「工作方式」段，
 * 再叠一条硬性「优先书内」会把模型压回旧行为——问股价也要先在书里白搜一轮。Lab 面板那个
 * 开关仍在（对照测评要用），只是生产侧不再推导出 true。
 */
export function buildAgentRunPlan(input: AgentRunPlanInput): AgentRunPlan {
  const webAllowed = input.sourceConstraintMode !== 'book_only';
  const softBookPreference = false;
  const packet = assembleTaskPacket({
    resolvedQuestion: input.resolvedQuestion,
    books: input.books,
    environment: environmentFromFocus(input.focus, input.books),
    libraryOmitted: input.libraryOmitted ?? 0,
    ...(input.lastQaPair ? { lastQaPair: input.lastQaPair } : {}),
    ...(input.recalledMemories ? { recalledMemories: input.recalledMemories } : {}),
    policy: { webAllowed },
    researchSessionId: input.researchSessionId,
    conversationId: input.conversationId,
  });
  return { packet, softBookPreference };
}
