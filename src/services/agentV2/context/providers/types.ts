/**
 * context/providers/types.ts — 上下文来源的极小接口（方案 §4.4）
 *
 * 一个 Provider 只回答一件事：**本轮我这一路要往桌上摆哪几份材料**。它不知道预算是多少、
 * 不知道自己排第几、也不负责渲染——那些是流水线的事。将来做 Session Archive、User Memory，
 * 就是各写一个 Provider 注册进来，主循环与其他 Provider 一行不动。
 *
 * collect 返回 Promise：本期这几个 Provider 都是纯函数，但缓做项要读库，
 * 现在就把接口留成异步，省得将来为一个 async 改一圈签名。
 */

import type { FrozenTaskPacket } from '../../agent/contextAssembly';
import type { ContextSection, ExcludedSection, TaskScope } from '../../protocol/contextCompiler';

/** Provider 看得到的全部输入：本轮冻结任务包 + 渲染期参数 */
export interface ProviderInput {
  packet: FrozenTaskPacket;
  /** 本轮范围（生产路径取自 packet.taskScope；摘要按它投影，见 SessionSummaryProvider） */
  taskScope: TaskScope;
  /** 现存主题 id 清单，摘要投影判「主题是否已删」用（生产路径取自 packet.knownTopicIds） */
  knownTopicIds: readonly string[];
  currentDateLine: string;
  softBookPreference: boolean;
  /** 调用方直接给出的 system prompt（Lab 面板测评时传）；给出即不再套生产模板 */
  systemPromptOverride?: string;
  /** Lab 面板的自定义模板；仅在没有 systemPromptOverride 时生效 */
  systemPromptTemplate?: string;
  /** Lab 面板的自定义提炼纪律段；同上，且「本轮有没有大纲工具」的门控不受它影响 */
  systemPromptOutlineSection?: string;
}

/**
 * 一次 collect 的产出。除了要摆上桌的片段，还要交出**自己主动筛掉的那些**——
 * 「少注入一条相关记忆」是用户察觉不到的静默失忆，只有 100% 记进 Manifest 才能从
 * 事故变成可排查的日志（方案 §4.2 兜底规则四）。
 */
export interface ProviderOutput {
  sections: ContextSection[];
  /** 本 Provider 自己筛掉的片段：不进 prompt，但必须进 Manifest */
  excluded?: ExcludedSection[];
}

export interface ContextProvider {
  id: string;
  collect(input: ProviderInput): Promise<ProviderOutput>;
}
