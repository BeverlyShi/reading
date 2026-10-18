/**
 * aiCompanion.ts — 「AI 伴读」的入口：文档、只读页、阅读器的选中工具条都走这里。
 *
 * 选中的那段裁好（core 的 makeQuote，最多 AGENT_QUOTE_MAX 字），连同出处交给助手：面板没开就打开，
 * 引用放进输入框、光标落进去，**不发送**，等用户写想做什么。助手的状态记录按需加载，工具条所在的组件不因此变重。
 */

import { makeQuote, type AgentQuoteSource } from '@reading/core/agent';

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
