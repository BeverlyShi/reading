/**
 * models.ts — 评测台的模型选择与 Key 来源。
 *
 * 只注册 deepseek / anthropic 两个 provider。Key 通过 Agent 的 getApiKey 注入，不写进环境：
 *  - deepseek：环境变量 DEEPSEEK_API_KEY → app 存在钥匙串里的那把（@reading/core/keychain）；
 *  - anthropic：ANTHROPIC_API_KEY。
 *
 * deepseek 的模型 id 不在 pi-ai 内置清单里时（如 app 侧用的 deepseek-v4-flash），用 createProvider
 * 自定义一个同 provider id 的 deepseek，模型参数照抄内置 deepseek-flash，只换 id。
 */

import { createModels, createProvider, envApiKeyAuth, type Api, type Model, type MutableModels } from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { deepseekProvider } from '@earendil-works/pi-ai/providers/deepseek';

export type ModelName = 'deepseek-flash' | 'claude';
export type ReasoningLevel = 'low' | 'medium';

export interface ModelChoice {
  name: ModelName;
  /** 指定模型 id；不给就用默认 */
  modelId?: string;
  /** 思考档位；不给 = 关 */
  reasoning?: ReasoningLevel;
}

const DEFAULT_IDS: Record<ModelName, { provider: string; id: string }> = {
  'deepseek-flash': { provider: 'deepseek', id: 'deepseek-flash' },
  claude: { provider: 'anthropic', id: 'claude-sonnet-4-5' },
};

/** 内置 deepseek 清单里没有的 id：自定义 provider，参数照抄内置 deepseek-flash */
function customDeepseek(id: string): ReturnType<typeof createProvider> {
  const base = deepseekProvider().getModels().find(m => m.id === 'deepseek-flash');
  if (!base) throw new Error('pi-ai 内置 deepseek 清单里没有 deepseek-flash，无法照抄参数');
  return createProvider({
    id: 'deepseek',
    name: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    auth: { apiKey: envApiKeyAuth('DeepSeek API key', ['DEEPSEEK_API_KEY']) },
    models: [{ ...base, id, name: id, baseUrl: 'https://api.deepseek.com' }],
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
  const { provider, id: defaultId } = DEFAULT_IDS[choice.name];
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

/** 钥匙串只读一次：macOS 可能弹授权框，同一进程里别反复问 */
let keychainDeepseek: string | undefined;

async function deepseekKey(): Promise<string | undefined> {
  const env = process.env.DEEPSEEK_API_KEY?.trim();
  if (env) return env;
  if (keychainDeepseek === undefined) {
    const { getApiKey } = await import('@reading/core/keychain');
    keychainDeepseek = getApiKey('deepseek');
  }
  return keychainDeepseek || undefined;
}

/** Agent 的 getApiKey：按 provider 给 Key */
export async function getApiKeyFor(provider: string): Promise<string | undefined> {
  if (provider === 'deepseek') return deepseekKey();
  if (provider === 'anthropic') return process.env.ANTHROPIC_API_KEY?.trim() || undefined;
  return undefined;
}

/** 跑批开始前先确认拿得到 Key，拿不到直接说清楚，不必等第一遍报错 */
export async function assertApiKey(provider: string): Promise<void> {
  if (await getApiKeyFor(provider)) return;
  const hint = provider === 'deepseek'
    ? '设置环境变量 DEEPSEEK_API_KEY，或在 app 的设置里填 DeepSeek Key（存钥匙串）'
    : '设置环境变量 ANTHROPIC_API_KEY';
  throw new Error(`拿不到 ${provider} 的 API Key：请${hint}。`);
}
