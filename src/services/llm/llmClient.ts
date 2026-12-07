/**
 * llm/llmClient.ts — 界面调模型的入口：模型网关（@reading/core/gateway）在界面进程里的接线。
 *
 * 服务商适配、任务 → 模型、重试与超时、DSML 兜底、用量统计都在网关里（与助手、服务进程共用一份）；
 * 这里只接三样界面特有的东西：fetch 走桌面壳的 appFetch、Key 经 apiKeyStore 读钥匙串（含历史明文行
 * 的懒迁移）、报错文字走 i18n。业务服务照旧只声明任务名：chatComplete / chatStream。
 */

import { createGateway, type ChatOptions, type ChatResult, type LlmMessage, type LlmTaskName, type StreamHandlers } from '@reading/core/gateway';
import i18n from '@/i18n';
import { getKeychainKey } from '../apiKeyStore';
import { appFetch } from '../httpClient';

export const gateway = createGateway({
  fetch: (url, init) => appFetch(url, init),
  readKey: provider => getKeychainKey(provider.keychainAccount, provider.legacySettingsKey),
  messages: {
    noKey: provider => i18n.t('app:ai.noApiKey', { provider }),
    timeout: seconds => i18n.t('app:ai.requestTimeout', { seconds }),
    streamIdle: seconds => i18n.t('app:ai.streamIdle', { seconds }),
  },
});

export function chatComplete(task: LlmTaskName, messages: LlmMessage[], opts?: ChatOptions): Promise<ChatResult> {
  return gateway.chatComplete(task, messages, opts);
}

export function chatStream(
  task: LlmTaskName,
  messages: LlmMessage[],
  handlers: StreamHandlers,
  opts?: ChatOptions,
): Promise<ChatResult> {
  return gateway.chatStream(task, messages, handlers, opts);
}

/** 探测某服务商的 Key 是否已配置（不抛异常；未知服务商 false） */
export function hasProviderKey(provider: string): Promise<boolean> {
  return gateway.hasKey(provider);
}

/**
 * DeepSeek Key 是否已配置。indexingService 据此决定是否跳过裸嵌入
 * （有 key → 上下文注释会跑，其章级重嵌入承担唯一一次向量化）。
 */
export function hasDeepseekKey(): Promise<boolean> {
  return gateway.hasKey('deepseek');
}
