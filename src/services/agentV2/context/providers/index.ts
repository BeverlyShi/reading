/**
 * context/providers/index.ts — Provider 注册表。
 *
 * **数组顺序就是消息顺序**，改这里等于改 prompt 的编排，别当成纯导出清单。
 * 缓做项（SessionArchive / UserMemory）将来插在 recentTurns 与 currentQuestion 之间——
 * 它们是「更远的记忆」，该排在近期原文之后、本轮问题之前；优先级表里的位置已经留好。
 */

import { currentQuestionProvider } from './currentQuestion';
import { outlineHintProvider } from './outlineHint';
import { recentTurnsProvider } from './recentTurns';
import { sessionSummaryProvider } from './sessionSummary';
import { systemRulesProvider } from './systemRules';
import type { ContextProvider } from './types';

export const DEFAULT_PROVIDERS: readonly ContextProvider[] = [
  systemRulesProvider,
  // 大纲存在性提示紧跟规则段：它是一句环境线索（「这个主题有没有大纲」），
  // 排在 system 片段里规则之后、记忆之前，与运行环境那几句读起来是一段
  outlineHintProvider,
  sessionSummaryProvider,
  recentTurnsProvider,
  currentQuestionProvider,
];

export {
  currentQuestionProvider,
  outlineHintProvider,
  recentTurnsProvider,
  sessionSummaryProvider,
  systemRulesProvider,
};
export { stripRenderedCitationMarkers } from './recentTurns';
export type { ContextProvider, ProviderInput, ProviderOutput } from './types';
