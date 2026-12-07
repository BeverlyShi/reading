/**
 * gateway/providers — 服务商登记表：每家一行，写清对话适配器、报错用的名字、Key 从哪儿来。
 *
 * 换服务商 / 加服务商只改这里（加一个适配器）和 models.ts（任务与助手用哪家哪个模型）。
 */

import type { ProviderAdapter } from '../types.js';
import { deepseekAdapter, DEEPSEEK_BASE_URL } from './deepseek.js';

export type ProviderId = 'deepseek' | 'anthropic';

export interface ProviderInfo {
  id: ProviderId;
  /** 报错、提示里的服务商名 */
  label: string;
  /** 网关自己发请求用的对话适配器；只经 Pi 发请求的服务商（评测台的 anthropic）没有 */
  adapter?: ProviderAdapter;
  baseUrl: string;
  /** 钥匙串里的条目名（service = wenji，account = 这个）；没有 = 只认环境变量（app 里不填这家的 Key） */
  keychainAccount?: string;
  /** Node 侧（命令行、评测、开发）优先读的环境变量 */
  envVar: string;
  /** 早年 Key 明文存过的 settings 键，界面读到时懒迁移进钥匙串（见 src/services/apiKeyStore） */
  legacySettingsKey?: string;
}

export const PROVIDERS: Record<ProviderId, ProviderInfo> = {
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    adapter: deepseekAdapter,
    baseUrl: DEEPSEEK_BASE_URL,
    keychainAccount: 'deepseek',
    envVar: 'DEEPSEEK_API_KEY',
    legacySettingsKey: 'deepseek_api_key',
  },
  // 评测台对照组（经 Pi 发请求，见 packages/mcp/src/eval/models.ts）；app 里不用
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic',
    baseUrl: 'https://api.anthropic.com',
    envVar: 'ANTHROPIC_API_KEY',
  },
};

/** app 里要填 Key 的服务商（存钥匙串的）；主进程据此把 Key 交给知识库服务 */
export function keychainProviders(): ProviderInfo[] {
  return Object.values(PROVIDERS).filter(p => p.keychainAccount);
}

export function isProviderId(id: string): id is ProviderId {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, id);
}

export function getProvider(id: string): ProviderInfo | undefined {
  return isProviderId(id) ? PROVIDERS[id] : undefined;
}
