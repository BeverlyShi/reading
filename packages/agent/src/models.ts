/**
 * models.ts — 助手能选的模型与 Key：都从模型网关（@reading/core/gateway）来。
 *
 * 下拉里的模型、各自落到哪家服务商哪个 Pi 模型 id，登记在网关的 AGENT_MODELS；Key 经网关的
 * readProviderKey 读（环境变量优先，其次钥匙串；桌面 app 里是主进程交来的那把），只交给 Pi 的
 * 内存凭据，不落 Pi 的 auth 文件。换服务商只改网关，这里不动。
 */

import { AGENT_MODEL_IDS } from '@reading/core/agent';
import {
  AGENT_MODELS, agentProviders, DEFAULT_AGENT_MODEL, isAgentModelId, PROVIDERS, UsageMeter, type AgentModel, type ProviderId,
} from '@reading/core/gateway';
import { readProviderKey } from '@reading/core/gateway/node';

export const MODEL_IDS = AGENT_MODEL_IDS;
export type WenjiModelId = (typeof MODEL_IDS)[number];

export const DEFAULT_MODEL: WenjiModelId = DEFAULT_AGENT_MODEL;

/** 下拉显示名 */
export const MODEL_LABELS: Record<WenjiModelId, string> = Object.fromEntries(
  MODEL_IDS.map(id => [id, AGENT_MODELS[id].label]),
) as Record<WenjiModelId, string>;

/** 默认模型的服务商（评测台等只认一家的地方用；助手本身按模型逐个查 modelRef） */
export const PROVIDER: ProviderId = AGENT_MODELS[DEFAULT_MODEL].provider;

export const isModelId = isAgentModelId;

/** 某个下拉模型在 Pi 模型目录里的位置 */
export function modelRef(id: WenjiModelId): AgentModel {
  return AGENT_MODELS[id];
}

/** 助手要用到的服务商 */
export const MODEL_PROVIDERS: ProviderId[] = agentProviders();

/** 助手对话的用量（每轮一条，Pi 算好的 token 与花费）；服务进程托管网关后并过去 */
export const agentUsage = new UsageMeter();

/** 没有 Key：界面据此出「填 key」卡片，所以单独一个类型而不是普通 Error */
export class MissingApiKeyError extends Error {
  readonly code = 'missing_key';
  constructor(provider: ProviderId = PROVIDER) {
    const { label, envVar } = PROVIDERS[provider];
    super(`还没有填 ${label} API Key：请在设置里填写（存在钥匙串里），或设置环境变量 ${envVar}。`);
    this.name = 'MissingApiKeyError';
  }
}

/** 读某服务商的 Key（缺省默认模型那家）：环境变量优先，其次钥匙串 / 主进程交来的 Key */
export function readModelKey(provider: ProviderId = PROVIDER): Promise<string | undefined> {
  return readProviderKey(provider);
}

/** 兼容旧名：DeepSeek 的 Key */
export function readDeepseekKey(): Promise<string | undefined> {
  return readProviderKey('deepseek');
}
