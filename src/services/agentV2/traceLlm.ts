/**
 * traceLlm.ts — Agent V2 模型调用级 trace（BEV-366）
 *
 * V1 的细粒度打点（上下文逐条、token、耗时）散在各 phase 里；V2 的模型调用全部
 * 收敛在各 Service 的 defaultCompletion，所以只需在这一个缝上包一层。
 *
 * 只包默认（真实网络）路径：测试传入的桩 completion 不经过这里，单测不吃 console 噪音。
 * console / 落盘复用 aiChatTrace 的同名函数——开关（window.__chatTrace /
 * __chatTraceDetail）、console 格式、NDJSON kind（context/usage/timing/llm_output）与 V1
 * 完全一致，评测采集器无需分链路适配。
 */

import type { ChatResult, LlmMessage } from '../llm/types';
import { traceContext, traceLlmOutput, traceTiming, traceUsage } from '../aiChatTrace';
import { sinkPromptEstimate, traceRecordingEnabled } from '../aiChatTraceSink';
import { estimateMessagesTokens } from './tokens';

type Run = () => Promise<ChatResult>;

/**
 * 包一次模型调用：上下文逐条 → 执行 → 耗时 + token。
 * label 关键词决定落盘 phase（aiChatTrace.phaseForLabel：探测/研究/校验/作答）。
 * 失败也记耗时——超时和报错的调用不留痕，评测里就成了凭空消失的时间。
 *
 * streamKey（BEV-368）：context 全文落盘的增量流标识——研究环每轮重放全部历史上下文，
 * 传 researchSessionId 可让 aiChatTraceSink 只落新增尾部；调用点拿不到稳定标识时留空，
 * 落盘退化为全量（见 aiChatTraceSink.ts sinkContext 头注释）。
 */
export async function withLlmTrace(
  label: string,
  messages: LlmMessage[],
  run: Run,
  streamKey?: string,
): Promise<ChatResult> {
  traceContext(label, messages, undefined, streamKey);
  // C1-c：prompt 总量估算在调用**之前**落，失败/超时的调用也留得下 prompt 规模。
  // 只落盘不打 console：真实 promptTokens 已由 traceUsage 打了 [token] 一行，估算值
  // 的用处在离线对比（估算 vs 实际、跨轮增长曲线），进 console 只是噪音。
  // F12：估算要扫全量 prompt，先问开关再算——生产环境 sink 恒关，否则每次调用白扫一遍。
  // 落盘的字段形状与开关打开时完全一致，只是不再无条件求值。
  if (traceRecordingEnabled()) {
    void sinkPromptEstimate(label, {
      estimatedPromptTokens: estimateMessagesTokens(messages),
      messageCount: messages.length,
    });
  }
  const started = performance.now();
  try {
    const result = await run();
    traceTiming(label, performance.now() - started);
    traceUsage(label, result.usage, result.model);
    traceLlmOutput(label, result);
    return result;
  } catch (error) {
    traceTiming(`${label}（失败）`, performance.now() - started);
    throw error;
  }
}
