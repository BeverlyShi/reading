/**
 * research/capabilities.ts — 来源约束 × 工具可用性（BEV-363）
 *
 * 研究环开工前的唯一硬闸：约束要求的来源与实际能用的工具没有交集时，
 * 直接落 blocked，不进模型。让 Planner 先规划、再在执行时逐条撞墙，
 * 既烧模型调用，又只能给出一份「搜了但什么都没有」的空洞产出。
 */

import { isWebSearchAvailable } from '../../webSearchService';
import type {
  AgentBlocked,
  ResearchSource,
  ResourceDescriptor,
  SourceConstraint,
} from '../protocol';

export interface CapabilitiesInput {
  sourceConstraint: SourceConstraint;
  resources: ResourceDescriptor[];
}

export interface ResearchCapabilities {
  allowedSources: ResearchSource[];
  /** 有值即研究环不必开工，直接以此收口 */
  blocked?: AgentBlocked;
}

function blocked(reasonCode: AgentBlocked['reasonCode'], message: string): ResearchCapabilities {
  return { allowedSources: [], blocked: { reasonCode, message, retryable: false } };
}

export async function resolveCapabilities(
  input: CapabilitiesInput,
  deps: { webAvailable?: () => Promise<boolean> } = {},
): Promise<ResearchCapabilities> {
  const bookAvailable = input.resources.some(r => r.availability === 'available');

  // no_retrieval 本该在探测环就走 restricted / direct。真走到这里说明上游判断自相矛盾，
  // 宁可停下也不能默许一次「用户明确禁止」的检索。
  if (input.sourceConstraint.mode === 'no_retrieval') {
    return blocked('source_unavailable', '本次提问要求不检索，无法进入研究。');
  }

  if (input.sourceConstraint.mode === 'book_only') {
    return bookAvailable
      ? { allowedSources: ['book'] }
      : blocked('source_unavailable', '限定范围内的书还没建好检索索引，暂时无法在书中查证。');
  }

  const webAvailable = await (deps.webAvailable ?? isWebSearchAvailable)();

  if (input.sourceConstraint.mode === 'web_required') {
    return webAvailable
      ? { allowedSources: ['web'] }
      : blocked('tool_unavailable', '这次提问要求联网查证，但联网检索当前不可用。');
  }

  const allowedSources: ResearchSource[] = [];
  if (bookAvailable) allowedSources.push('book');
  if (webAvailable) allowedSources.push('web');
  return allowedSources.length > 0
    ? { allowedSources }
    : blocked('source_unavailable', '书内检索索引未就绪，联网检索也不可用，暂时无法查证。');
}
