/**
 * context/providers/systemRules.ts — 稳定身份、行为、引用与安全规则。
 *
 * 目前这一段仍连着日期 / 环境 / 书目一起解析（生产模板把它们写在占位符里），故 provenance
 * 记 'runtime' 而不是 'static'：说它是纯静态就等于在记账单上撒谎。等 RuntimeContextProvider
 * 把动态数据接管过去（方案 §4.4 第 2 条），这里才真的变成缓存友好的静态前缀。
 */

import { buildAgentSystemPrompt } from '../../agent/agentSystemPrompt';
import { SECTION_PRIORITY } from '../contextBudget';
import { makeSection } from '../contextManifest';
import type { ContextProvider, ProviderInput, ProviderOutput } from './types';

export const systemRulesProvider: ContextProvider = {
  id: 'systemRules',

  async collect(input: ProviderInput): Promise<ProviderOutput> {
    const text = input.systemPromptOverride
      ?? buildAgentSystemPrompt(input.packet, {
        currentDateLine: input.currentDateLine,
        softBookPreference: input.softBookPreference,
        ...(input.systemPromptTemplate ? { template: input.systemPromptTemplate } : {}),
        ...(input.systemPromptOutlineSection ? { outlineSection: input.systemPromptOutlineSection } : {}),
      });
    // 空 system 不产片段：宁可这轮没有 system 消息，也不发一条空的让 trace 看不出差别
    if (!text) return { sections: [] };
    return { sections: [makeSection({
      id: 'system:rules',
      provider: 'systemRules',
      priority: SECTION_PRIORITY.systemRules,
      render: { target: 'system', text },
      provenance: { kind: 'runtime' },
    })] };
  },
};
