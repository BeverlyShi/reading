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
import type { ContextSection } from '../../protocol/contextCompiler';

/** Provider 看得到的全部输入：本轮冻结任务包 + 渲染期参数 */
export interface ProviderInput {
  packet: FrozenTaskPacket;
  currentDateLine: string;
  softBookPreference: boolean;
  /** 调用方直接给出的 system prompt（Lab 面板测评时传）；给出即不再套生产模板 */
  systemPromptOverride?: string;
  /** Lab 面板的自定义模板；仅在没有 systemPromptOverride 时生效 */
  systemPromptTemplate?: string;
}

export interface ContextProvider {
  id: string;
  collect(input: ProviderInput): Promise<ContextSection[]>;
}
