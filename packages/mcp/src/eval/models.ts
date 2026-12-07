/**
 * models.ts — 评测台的模型选择与 Key 来源：都从模型网关（@reading/core/gateway）来。
 *
 * --model 的可选值落到哪家、哪个模型登记在网关的 EVAL_MODELS；Key 经网关的 readProviderKey
 * （环境变量优先：DEEPSEEK_API_KEY / ANTHROPIC_API_KEY；deepseek 其次读 app 存在钥匙串里的那把），
 * 通过 Agent 的 getApiKey 注入，不写进环境。这里只剩 Pi 侧的接线（模型目录、自定义 deepseek 模型 id）。
 *
 * deepseek 的模型 id 不在 pi-ai 内置清单里时（如 app 侧用的 deepseek-v4-flash），用 createProvider
 * 自定义一个同 provider id 的 deepseek，模型参数照抄内置 deepseek-flash，只换 id。
 */

import { createModels, createProvider, envApiKeyAuth, type Api, type Model, type MutableModels } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { deepseekProvider } from '@earendil-works/pi-ai/providers/deepseek';
import { EVAL_MODELS, getProvider, PROVIDERS, type EvalModelName } from '@reading/core/gateway';
import { readProviderKey } from '@reading/core/gateway/node';

export type ModelName = EvalModelName;
export type ReasoningLevel = 'low' | 'medium';

export interface ModelChoice {
  name: ModelName;
  /** 指定模型 id；不给就用默认 */
  modelId?: string;
  /** 思考档位；不给 = 关 */
  reasoning?: ReasoningLevel;
}


/** 内置 deepseek 清单里没有的 id：自定义 provider，参数照抄内置 deepseek-flash */
function customDeepseek(id: string): ReturnType<typeof createProvider> {
  const base = deepseekProvider().getModels().find(m => m.id === 'deepseek-flash');
  if (!base) throw new Error('pi-ai 内置 deepseek 清单里没有 deepseek-flash，无法照抄参数');
  return createProvider({
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: PROVIDERS.deepseek.baseUrl,
    auth: { apiKey: envApiKeyAuth('DeepSeek API key', ['DEEPSEEK_API_KEY']) },
    models: [{ ...base, id, name: id, baseUrl: PROVIDERS.deepseek.baseUrl }],
    api: openAICompletionsApi(),
  });
}

export interface ResolvedModel {
  models: MutableModels;
  model: Model<Api>;
  provider: string;
  id: string;
}

export function resolveModel(choice: ModelChoice): ResolvedModel {
  const { provider, model: defaultId } = EVAL_MODELS[choice.name];
  const id = choice.modelId ?? defaultId;
  const models = createModels();
  models.setProvider(anthropicProvider());
  const builtin = deepseekProvider();
  models.setProvider(builtin.getModels().some(m => m.id === id) || provider !== 'deepseek' ? builtin : customDeepseek(id));
  const model = models.getModel(provider, id);
  if (!model) {
    const known = models.getModels(provider).map(m => m.id).join(' / ');
    throw new Error(`找不到模型 ${provider}/${id}，可用：${known}`);
  }
  return { models, model, provider, id };
}

/** Agent 的 getApiKey：按 provider 给 Key（网关的 readProviderKey；钥匙串每进程只读一次） */
export async function getApiKeyFor(provider: string): Promise<string | undefined> {
  const info = getProvider(provider);
  return info ? readProviderKey(info) : undefined;
}

/** 跑批开始前先确认拿得到 Key，拿不到直接说清楚，不必等第一遍报错 */
export async function assertApiKey(provider: string): Promise<void> {
  if (await getApiKeyFor(provider)) return;
  const info = getProvider(provider);
  const hint = !info
    ? `换一个网关登记过的服务商（${Object.keys(PROVIDERS).join(' / ')}）`
    : info.keychainAccount
      ? `设置环境变量 ${info.envVar}，或在 app 的设置里填 ${info.label} Key（存钥匙串）`
      : `设置环境变量 ${info.envVar}`;
  throw new Error(`拿不到 ${provider} 的 API Key：请${hint}。`);
}
