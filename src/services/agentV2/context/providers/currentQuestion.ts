/**
 * context/providers/currentQuestion.ts — 本轮问题，始终是最后一条 user 消息。
 *
 * 单独成一个 Provider 而不是在流水线末尾硬拼一条消息：问题与 system 同属不可裁剪档，
 * 让它也走片段那一套，预算表里就不必为「有一条消息不受表管」开特例。
 */

import type { ContextSection } from '../../protocol/contextCompiler';
import { SECTION_PRIORITY } from '../contextBudget';
import { makeSection } from '../contextManifest';
import type { ContextProvider, ProviderInput } from './types';

export const currentQuestionProvider: ContextProvider = {
  id: 'currentQuestion',

  async collect(input: ProviderInput): Promise<ContextSection[]> {
    return [makeSection({
      id: 'question:current',
      provider: 'currentQuestion',
      priority: SECTION_PRIORITY.currentQuestion,
      render: { target: 'message', message: { role: 'user', content: input.packet.question } },
      provenance: { kind: 'runtime' },
    })];
  },
};
