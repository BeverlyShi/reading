/**
 * models.ts — 助手能选的模型与 Key。
 *
 * 只接 DeepSeek：下拉里两个，V4.1 Flash（默认）和 V4 Pro，都在 Pi 内置的 deepseek 目录里，不用自定义 provider。
 * Key 和 app 共用钥匙串里那一把（wenji / deepseek），只交给 Pi 的内存凭据，不落 Pi 的 auth 文件。
 */

import { AGENT_MODEL_IDS } from '@reading/core/agent';

export const MODEL_IDS = AGENT_MODEL_IDS;
export type WenjiModelId = (typeof MODEL_IDS)[number];

export const DEFAULT_MODEL: WenjiModelId = 'deepseek-flash';

/** 下拉显示名 */
export const MODEL_LABELS: Record<WenjiModelId, string> = {
  'deepseek-flash': 'V4.1 Flash',
  'deepseek-v4-pro': 'V4 Pro',
};

export const PROVIDER = 'deepseek';

export function isModelId(id: string): id is WenjiModelId {
  return (MODEL_IDS as readonly string[]).includes(id);
}

/** 没有 Key：界面据此出「填 key」卡片，所以单独一个类型而不是普通 Error */
export class MissingApiKeyError extends Error {
  readonly code = 'missing_key';
  constructor() {
    super('还没有填 DeepSeek API Key：请在设置里填写（存在钥匙串里），或设置环境变量 DEEPSEEK_API_KEY。');
    this.name = 'MissingApiKeyError';
  }
}

/** 钥匙串只读一次：macOS 可能弹授权框，同一进程里别反复问 */
let keychainKey: string | undefined;

/**
 * 环境变量优先（开发与评测用），其次钥匙串。桌面 app 的助手子进程里钥匙串换成主进程交来的 Key
 * （见 host.ts / @reading/core/keychain 的 setHandedKeys），每次现查不缓存
 */
export async function readDeepseekKey(): Promise<string | undefined> {
  const env = process.env.DEEPSEEK_API_KEY?.trim();
  if (env) return env;
  const { getApiKey, usingHandedKeys } = await import('@reading/core/keychain');
  if (usingHandedKeys()) return getApiKey(PROVIDER) || undefined;
  if (keychainKey === undefined) keychainKey = getApiKey(PROVIDER);
  return keychainKey || undefined;
}
