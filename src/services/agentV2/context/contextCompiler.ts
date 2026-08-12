/**
 * context/contextCompiler.ts — 上下文的唯一组装入口（方案 §4.4）
 *
 * 一条四步流水线：**各 Provider 各自产片段 → 统一预算裁剪 → 统一渲染成 messages →
 * 顺手产出 Manifest**。执行核（agentDriver）从此不再自己拼任何一段上下文，它只消费编译结果。
 *
 * 这个形状换来三件事：
 *  1. 拓展性是结构性的——加一种上下文来源就是加一个 Provider，主循环与其他 Provider 一行不动；
 *  2. 裁剪规则是一张表（contextBudget）而不是散落的 if；
 *  3. Manifest 是免费的——片段本来就带出处与 token 数，记账单就是片段列表的序列化。
 *
 * 本模块零 IO：Provider 要的原材料都在冻结包里，取数在接线层（agentAnswerActor）。
 */

import { buildAgentTools } from '../agent/tools';
import type { CompiledAgentContext } from '../protocol/contextCompiler';
import { applyBudget } from './contextBudget';
import { buildManifest, renderSections } from './contextManifest';
import { DEFAULT_PROVIDERS } from './providers';
import type { ContextProvider, ProviderInput } from './providers/types';

export interface CompileOptions {
  /**
   * 本轮上下文的 token 上限（估算口径）；缺省 0 = 不设上限。
   *
   * 目前分区预算仍由上游各自把关（近期原文 TOKEN_BUDGET.recentMax、摘要 summaryMax、
   * 书单 LIBRARY_LIST_LIMIT），全局上限等评测定出数字再开——先摆一个拍脑袋的数字，
   * 只会让「为什么这段被砍了」变成两套规则打架。
   */
  budgetLimit?: number;
  /** 覆盖 Provider 注册表（单测与 Lab 对照用；生产走 DEFAULT_PROVIDERS） */
  providers?: readonly ContextProvider[];
}

/** 编译本轮上下文。Provider 并发收集，产出顺序仍按注册表顺序（Promise.all 保序）。 */
export async function compileAgentContext(
  input: ProviderInput,
  options: CompileOptions = {},
): Promise<CompiledAgentContext> {
  const providers = options.providers ?? DEFAULT_PROVIDERS;
  const budgetLimit = options.budgetLimit ?? 0;

  const outputs = await Promise.all(providers.map(provider => provider.collect(input)));
  const collected = outputs.flatMap(output => output.sections);
  // Provider 自己筛掉的（如摘要按 scope 过滤）与预算砍掉的一并进单子：两种排除原因不同，
  // 但「没进 prompt 的必须查得到」这条一样（status 已在 ExcludedSection 里分开记）
  const filtered = outputs.flatMap(output => output.excluded ?? []);
  const { kept, dropped } = applyBudget(collected, budgetLimit);
  const { systemPrompt, messages } = renderSections(kept);

  return {
    systemPrompt,
    messages,
    tools: buildAgentTools(input.packet.policy),
    manifest: buildManifest({
      conversationId: input.packet.conversationId,
      budgetLimit,
      included: kept,
      excluded: [...filtered, ...dropped],
    }),
  };
}
