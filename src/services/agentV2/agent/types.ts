/**
 * agent/types.ts — agent 循环工具层的共享类型（硬切阶段 1）
 *
 * 只放 tools.ts / toolRuntime.ts 都要用的形状，避免两边互相 import 造成环，也避免单文件超限。
 */

/**
 * 一条已登记进证据登记簿的候选，模型只看得到 alias（src_N）与 snippet；
 * candidateRef / sourceFacts 是代码侧的真值，供引用晋升与作答渲染使用。
 */
export interface AgentEvidence {
  /** `src_N`，N 即登记簿分配的 alias_ordinal（不在内存里自增） */
  alias: string;
  candidateRef: string;
  sourceType: 'book' | 'web';
  snippet: string;
  /** 与 SearchCandidateRecord.sourceFacts 同一份形状：book/web 各自的定位事实 */
  sourceFacts: Record<string, unknown>;
}

import type { ImportedBookCard, OutlineChangeCard } from '../protocol';

/** 单次工具执行的结果：回灌给模型的 tool 消息内容 + 本次新登记的证据 */
export interface ToolExecOutcome {
  toolMessageContent: string;
  evidence: AgentEvidence[];
  /**
   * submit_canvas_change_plan 专有：本次变更的结果卡载荷（其余工具恒缺省）。
   * 整批驳回不带——那一档没有可展示、可操作的变更，由模型在对话里自己解释。
   */
  outlineChange?: OutlineChangeCard;
  /** import_to_bookshelf 专有：本次落地的书，供对话内渲染书卡片（其余工具恒缺省） */
  importedBooks?: ImportedBookCard[];
  /**
   * import_to_bookshelf 专有：本次**处理过**的条目总数（成功 / 重复 / 转后台 / 失败都算）。
   * 与 importedBooks.length 不是一回事——后者只含点得开的那几本。过程卡的「导入 N 项」
   * 报的是处理量，不是成功量。
   */
  importProcessed?: number;
}

/**
 * 工具政策：决定模型这一次运行能看到哪些工具、以及 search_book 要不要暴露 bookId 旋钮。
 * - `webAllowed=false`：用户显式 book_only，search_web / fetch_url 根本不进工具列表——
 *   不给模型「调用了再被拒」的机会，省一整轮往返；
 * - `multiBook=false`：检索范围只有一本书，bookId 参数对模型没有意义，schema 里不出现。
 * - `importAllowed=false`：本轮没有任何可导入的东西（用户既没给附件也没给链接），
 *   import_to_bookshelf 不进工具列表——同 read_evidence 的判据：没有作用对象的工具摆上去，
 *   只会诱导模型空调一轮；而它恰好又是这条循环里唯一会改用户数据的工具。
 * - `outlineAllowed=false`：本轮没有目标研究主题（纯书 / 书架页会话），read_outline 与
 *   submit_canvas_change_plan 都没有作用对象，不下发。这一位**必须挂在 policy 上**而不是
 *   buildAgentTools 的 opts 上：长任务触发工具上下文压缩时会拿 policy 重建工具清单，
 *   挂在 opts 上的工具会在那一刻凭空消失（PRD 13.9）。
 * - `extractionTurn`：本轮是不是从「提炼到画布」入口进来的。它**不裁工具**（普通轮用户临时
 *   要求改大纲照样得有那两件工具），只决定 prompt 里出完整的提炼工作流还是两行短句——
 *   整段一千多字常驻在普通问答里，等于每轮白烧一半静态提示词。
 */
export interface AgentToolPolicy {
  webAllowed: boolean;
  multiBook: boolean;
  importAllowed: boolean;
  outlineAllowed: boolean;
  extractionTurn: boolean;
}
