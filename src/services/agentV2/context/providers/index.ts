/**
 * context/providers/index.ts — Provider 注册表。
 *
 * **数组顺序就是消息顺序**，改这里等于改 prompt 的编排，别当成纯导出清单。
 * 缓做项（SessionArchive / UserMemory）将来插在 recentTurns 与 currentQuestion 之间——
 * 它们是「更远的记忆」，该排在近期原文之后、本轮问题之前；优先级表里的位置已经留好。
 */

import { currentQuestionProvider } from './currentQuestion';
import { recentTurnsProvider } from './recentTurns';
import { sessionSummaryProvider } from './sessionSummary';
import { systemRulesProvider } from './systemRules';
import type { ContextProvider } from './types';

export const DEFAULT_PROVIDERS: readonly ContextProvider[] = [
  systemRulesProvider,
  sessionSummaryProvider,
  recentTurnsProvider,
  currentQuestionProvider,
];

export {
  currentQuestionProvider,
  recentTurnsProvider,
  sessionSummaryProvider,
  systemRulesProvider,
};
export { stripRenderedCitationMarkers } from './recentTurns';
export type { ContextProvider, ProviderInput, ProviderOutput } from './types';
