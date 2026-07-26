/**
 * research/plannerService.ts — 研究规划模型调用（BEV-363）
 *
 * 职责边界与 probe/probeService.ts 一致：只做 PlannerContext → 调模型 → 校验/归一 →
 * ResearchPlan。不查库、不解析资源——那些在 ResearchService 里组装好。
 *
 * 一次修复重试，再失败上抛 ProtocolValidationError：绝不静默把非法计划裁剪成
 * 一个「能跑」的计划，那等于让研究环去搜一个我们没读懂的方向。
 */

import { chatComplete } from '../../llm/llmClient';
import { withLlmTrace } from '../traceLlm';
import { parseJsonLoose } from '../../jsonParse';
import { rethrowIfAborted, type ChatResult, type LlmMessage } from '../../llm/types';
import { ProtocolValidationError, type ResearchPlan } from '../protocol';
import type { PlannerInput, PlannerService } from '../services';
import { buildPlannerPayload } from './plannerPayload';
import { PLANNER_SYSTEM_PROMPT } from './plannerSystemPrompt';
import { validateResearchPlan, type PlanValidationContext } from './planValidation';

/** 注入点：默认走 chatComplete('researchPlanner')，测试传桩不打网络 */
export type PlannerCompletion = (
  messages: LlmMessage[],
  signal: AbortSignal,
) => Promise<ChatResult>;

export interface CreatePlannerServiceOptions {
  complete?: PlannerCompletion;
  apiKey?: string;
}

function defaultCompletion(apiKey?: string): PlannerCompletion {
  return (messages, signal) => withLlmTrace('研究规划', messages, () => chatComplete('researchPlanner', messages, {
    thinking: false,
    responseFormat: 'json',
    temperature: 0.1,
    maxTokens: 1200,
    apiKey,
    signal,
  }));
}

function repairMessage(error: unknown): LlmMessage {
  const detail = error instanceof Error ? error.message : String(error);
  return {
    role: 'user',
    content: [
      `上一次输出不符合 ResearchPlan 约定：${detail}`,
      '只重新输出一个合法的 JSON 对象，不要解释，不要输出答案。',
    ].join('\n'),
  };
}

function validationContext(input: PlannerInput): PlanValidationContext {
  return {
    researchSessionId: input.researchSessionId,
    allowedRefs: new Set(input.context.resources.map(r => r.ref)),
    scopeStatus: input.context.task.scopeStatus,
    allowedSources: input.allowedSources,
  };
}

export function createPlannerService(opts: CreatePlannerServiceOptions = {}): PlannerService {
  const complete = opts.complete ?? defaultCompletion(opts.apiKey);

  return {
    async plan(input: PlannerInput): Promise<ResearchPlan> {
      const ctx = validationContext(input);
      const messages: LlmMessage[] = [
        { role: 'system', content: PLANNER_SYSTEM_PROMPT },
        { role: 'user', content: buildPlannerPayload(input.context, input.allowedSources) },
      ];

      const attempt = async (): Promise<ResearchPlan> => {
        const result = await complete(messages, input.signal);
        // parseJsonLoose 而非裸 JSON.parse：围栏与尾逗号是纯格式瑕疵，
        // 不该让整轮规划失败（与仓库其余 LLM-JSON 调用点一致）。
        return validateResearchPlan(parseJsonLoose<unknown>(result.content), ctx);
      };

      try {
        return await attempt();
      } catch (error) {
        rethrowIfAborted(error, input.signal);
        console.warn('[agentV2] 研究计划非法，触发一次修复重试:', error);
        messages.push(repairMessage(error));
        try {
          return await attempt();
        } catch (retryError) {
          rethrowIfAborted(retryError, input.signal);
          if (retryError instanceof ProtocolValidationError) throw retryError;
          throw new ProtocolValidationError(
            'ResearchPlan',
            retryError instanceof Error ? retryError.message : String(retryError),
          );
        }
      }
    },
  };
}
