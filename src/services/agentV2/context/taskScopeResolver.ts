/**
 * context/taskScopeResolver.ts — 本轮检索范围解析（方案 §4.3）
 *
 * 提问后、Agent Loop 之前的独立一步：把「这本书」「主题 A 和 B 里怎么说的」这类指代解析成
 * 确定的 TaskScope 与检索沙箱，冻进任务包，本轮不再变。
 *
 * 配方与 SummaryPatch 同源——**模型只给建议，代码做验真**：模型负责区分环境指代（「这本书」=
 * 眼前正在读的）与对话指代（「刚才那本」，答案在历史里），这件事离不开语言理解；但它给的每
 * 一个 id 都要回到 library 里查真身，查不到的一律丢掉（模型编 id 是常态，删掉的书也会在旧
 * 对话里留着名字）。
 *
 * 本模块零 IO、不 import llm 客户端：模型调用经 deps.suggest 注入（实现在 taskScopePrompt.ts），
 * 于是全部降级规则都能脱离模型单测。
 *
 * 失败一律朝「范围偏大」倒，绝不朝「范围为空」倒（同 §4.2 兜底四规则的不对称原则）：
 * 多搜一本书最多费点预算，搜不到书是静默失忆，用户看不出来。
 */

import { parseRef, type AgentFocus, type RetrievalGrant, type SummaryReferent, type TaskScope } from '../protocol';

/** 模型的建议（未验真）。ambiguous 表示消解不唯一，如「前面那两本」指不清是哪两本 */
export interface ScopeSuggestion {
  topicIds: string[];
  bookIds: string[];
  mode: 'explicit' | 'current_environment' | 'library';
  /** 消解不唯一（「前面那两本」指不清是哪两本） */
  ambiguous: boolean;
  reason: string;
}

export interface TaskScopeResolverInput {
  question: string;
  /** 发送时冻结的环境（AgentFocus），用于环境指代 */
  focus?: AgentFocus;
  /** 摘要里的指代索引，用于对话指代（「刚才那本」） */
  referents: readonly SummaryReferent[];
  /** 近期原文，给模型判断对话指代用 */
  recentTurns: readonly { role: 'user' | 'assistant'; content: string }[];
  /** 全书架可检索书 + 全部主题，验真的唯一取值域 */
  library: { books: readonly { id: string; title: string }[]; topics: readonly { id: string; name: string }[] };
  /** 主题 → 成员书 id；explicit 模式下由它推导沙箱 */
  booksOfTopic: (topicId: string) => readonly string[];
  webAllowed: boolean;
}

export interface TaskScopeResolution {
  scope: TaskScope;
  grant: RetrievalGrant;
  /** 落 trace 用的一句话：怎么解析出来的、有没有降级 */
  reason: string;
  /** 代码验真时丢掉的 id（模型编的、或已被删掉的），落 trace */
  rejectedIds: string[];
  degraded: boolean;
}

const MODES: ReadonlyArray<TaskScope['mode']> = ['explicit', 'current_environment', 'library'];

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

/** 建议的外形校验：任一字段不对就整份不要（第 7 条降级），不做局部修补 */
function isScopeSuggestion(value: unknown): value is ScopeSuggestion {
  if (typeof value !== 'object' || value === null) return false;
  const s = value as Record<string, unknown>;
  return isStringArray(s.topicIds)
    && isStringArray(s.bookIds)
    && MODES.includes(s.mode as TaskScope['mode'])
    && typeof s.ambiguous === 'boolean'
    && typeof s.reason === 'string';
}

/** 去重 + 去空白，保持模型给出的先后顺序（第一本往往是问题里先提到的那本） */
function normalizeIds(ids: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of ids) {
    const id = raw.trim();
    if (id && !out.includes(id)) out.push(id);
  }
  return out;
}

/** 焦点里的 ref 解出指定类型的 id（书/主题），解不出即视为没有这一位 */
function idOf(ref: string | undefined, kind: 'book' | 'topic'): string | undefined {
  if (!ref) return undefined;
  const parsed = parseRef(ref);
  return parsed?.kind === kind ? parsed.id : undefined;
}

export async function resolveTaskScope(
  input: TaskScopeResolverInput,
  deps: { suggest: (input: TaskScopeResolverInput) => Promise<ScopeSuggestion> },
): Promise<TaskScopeResolution> {
  const knownBooks = new Set(input.library.books.map(book => book.id));
  const knownTopics = new Set(input.library.topics.map(topic => topic.id));
  const allBookIds = [...knownBooks];

  /**
   * 授权：硬边界恒等于全书架，软偏好按本轮范围收窄（见 protocol/contextCompiler.ts RetrievalGrant）。
   * preferred 为空即「本轮没有取材倾向」——prompt 不出建议句，摘要投影也不按书筛。
   */
  const grantOf = (preferred: string[]) => ({
    allowedBookIds: allBookIds,
    preferredBookIds: preferred,
    webAllowed: input.webAllowed,
  });

  /** 降级出口：范围放空 + 无取材偏好。绝不产生空偏好之外的收窄，失败一律朝「范围偏大」倒 */
  const toLibrary = (reason: string, degraded: boolean, rejectedIds: string[] = []): TaskScopeResolution => ({
    scope: { topicIds: [], bookIds: [], mode: 'library' },
    grant: grantOf([]),
    reason,
    rejectedIds,
    degraded,
  });

  let suggestion: ScopeSuggestion;
  try {
    suggestion = await deps.suggest(input);
  } catch (error) {
    // 一次模型抖动不该把提问打断：解析失败就是「没解析出范围」，退回今天的行为
    const message = error instanceof Error ? error.message : String(error);
    return toLibrary(`范围解析调用失败（${message}），降级放开全书架`, true);
  }
  if (!isScopeSuggestion(suggestion)) {
    return toLibrary('范围解析返回结构不合法，降级放开全书架', true);
  }

  // 验真先于分模式：current_environment / library 下模型给的 id 本就不会被采用，
  // 但「它编了什么」仍要如实落 trace，否则解析质量无从排查
  const rejectedIds: string[] = [];
  const topicIds: string[] = [];
  for (const id of normalizeIds(suggestion.topicIds)) {
    if (knownTopics.has(id)) topicIds.push(id);
    else rejectedIds.push(id);
  }
  const bookIds: string[] = [];
  for (const id of normalizeIds(suggestion.bookIds)) {
    if (knownBooks.has(id)) bookIds.push(id);
    else rejectedIds.push(id);
  }

  // 歧义降级。⚠️ 偏离方案 §4.3 第 4 条：原文是「无法唯一消解时先澄清，不猜」，但反问用户需要
  // 一条澄清 UI 通道，而那条通道随 probe / DecisionCard 一起被删了。这里按「降级放开全书架」
  // 实现——等价于今天的行为，模型自己在全书架里判断该搜哪本，不会因猜错范围而失忆。
  // 澄清通道重建后，这一段应改回「先问用户」。
  if (suggestion.ambiguous) {
    return toLibrary(`范围指代无法唯一消解（${suggestion.reason}），降级放开全书架`, true, rejectedIds);
  }

  if (suggestion.mode === 'explicit') {
    // 全军覆没：模型点了名，但点的全是不存在的 id——它认领的范围一个字都不可信，退回全书架，
    // 而不是返回一个空沙箱
    if (topicIds.length === 0 && bookIds.length === 0) {
      return toLibrary('明确提及的范围全部验真失败，降级放开全书架', true, rejectedIds);
    }
    // 部分验真失败同样降级：用户点名 A+B、B 没查到真身时，只拿 A 继续跑等于把他要的范围
    // 悄悄改小了一半，且 degraded=false——沙箱静默变窄没有任何一处看得见。宁可放开全书架
    if (rejectedIds.length > 0) {
      return toLibrary(
        `明确提及的范围部分验真失败（rejected: ${rejectedIds.join('、')}），降级放开全书架`,
        true,
        rejectedIds,
      );
    }
    const allowed: string[] = [];
    const push = (id: string) => {
      if (knownBooks.has(id) && !allowed.includes(id)) allowed.push(id);
    };
    for (const topicId of topicIds) for (const id of input.booksOfTopic(topicId)) push(id);
    for (const id of bookIds) push(id);
    if (allowed.length === 0) {
      return toLibrary('明确提及的范围展开后没有任何可检索的书，降级放开全书架', true, rejectedIds);
    }
    return {
      scope: { topicIds, bookIds, mode: 'explicit' },
      grant: grantOf(allowed),
      reason: `明确提及压过当前环境：${suggestion.reason}`,
      rejectedIds,
      degraded: false,
    };
  }

  if (suggestion.mode === 'current_environment') {
    // 范围取自**冻结环境**而非模型给的 id：环境指代的答案是「用户此刻在哪」，那是代码手里的
    // 确凿事实，没有让模型再认领一遍的道理。
    // currentTopic.ref 里必须是研究主题的 id（projects.id），取值域 library.topics 也必须来自
    // 同一张表——ref 里塞展示名、或取值域取书架分类标签 topics，都会让这个分支恒不命中，
    // 静默落到下面的 currentBook / library 上（工作台入口本就不冻结 currentBook，等于降级全书架）。
    const topicId = idOf(input.focus?.currentTopic?.ref, 'topic');
    if (topicId && knownTopics.has(topicId)) {
      const allowed: string[] = [];
      const push = (id: string) => {
        if (knownBooks.has(id) && !allowed.includes(id)) allowed.push(id);
      };
      for (const id of input.booksOfTopic(topicId)) push(id);
      // 焦点自带的成员书作补充：主题成员表与冻结焦点可能不同步（用户刚移动过书）
      for (const resource of input.focus?.mentionedResources ?? []) {
        const id = idOf(resource.ref, 'book');
        if (id) push(id);
      }
      if (allowed.length === 0) {
        return toLibrary('当前主题下没有可检索的书，降级放开全书架', true, rejectedIds);
      }
      // scope 只记「用户在问哪个主题」，成员书是沙箱的派生物，不回填进 scope.bookIds
      return {
        scope: { topicIds: [topicId], bookIds: [], mode: 'current_environment' },
        grant: grantOf(allowed),
        reason: `环境指代 → 当前主题：${suggestion.reason}`,
        rejectedIds,
        degraded: false,
      };
    }
    const bookId = idOf(input.focus?.currentBook?.ref, 'book');
    if (bookId && knownBooks.has(bookId)) {
      return {
        scope: { topicIds: [], bookIds: [bookId], mode: 'current_environment' },
        grant: grantOf([bookId]),
        reason: `环境指代 → 当前在读的书：${suggestion.reason}`,
        rejectedIds,
        degraded: false,
      };
    }
    // 书架页（环境里什么都没有）或环境里的书/主题已被删除
    return toLibrary('当前环境没有可用的书或主题，降级放开全书架', true, rejectedIds);
  }

  return toLibrary(`问题没有范围指代，放开全书架：${suggestion.reason}`, false, rejectedIds);
}
