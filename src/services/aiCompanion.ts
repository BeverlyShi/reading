/**
 * aiCompanion.ts — 「AI 伴读」的入口：文档、只读页、阅读器的选中工具条都走这里。
 *
 * 选中的那段裁好（core 的 makeQuote，最多 AGENT_QUOTE_MAX 字），连同出处交给助手：面板没开就打开，
 * 引用放进输入框、光标落进去，**不发送**，等用户写想做什么。助手的状态记录按需加载，工具条所在的组件不因此变重。
 */

import { makeQuote, type AgentQuoteSource } from '@reading/core/agent';

/**
 * 摊到「AI 伴读」按钮上：助手面板没固定时点面板外面会收起，但这些按钮是往面板里送东西的，按下去不算「点外面」
 * （否则先收起再被 askAbout 打开，面板闪一下）。面板那侧按 AGENT_KEEP_OPEN_SELECTOR 认。
 */
export const KEEP_AGENT_OPEN = { 'data-agent-keep-open': '' } as const;
export const AGENT_KEEP_OPEN_SELECTOR = '[data-agent-keep-open]';

/** 助手只在桌面 app（Electron）里有：别处不出这个按钮 */
export function aiCompanionAvailable(): boolean {
  return typeof window !== 'undefined' && 'wenji' in window;
}

/** 选中的字是空的返回 false（调用方照常收起工具条） */
export function askAiAbout(text: string, source: AgentQuoteSource): boolean {
  const quote = makeQuote(text, source);
  if (!quote) return false;
  void import('@/stores/agentStore').then(({ useAgentStore }) => useAgentStore.getState().askAbout(quote));
  return true;
}
