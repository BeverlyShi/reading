/**
 * gateway/node — 网关的 Node 侧接线：Key 从环境变量 / 钥匙串读，fetch 用全局 fetch。
 *
 * 助手子进程、命令行、评测台、将来的服务进程用这里；界面用 src/services/llm/llmClient.ts 自己接线
 * （Key 经桌面壳的 get_api_key 读）。
 */

import { createGateway, type GatewayDeps, type ModelGateway } from './gateway.js';
import { PROVIDERS, type ProviderId, type ProviderInfo } from './providers/index.js';

/** 钥匙串每个服务商只读一次：macOS 可能弹授权框，同一进程里别反复问 */
const keychainCache = new Map<ProviderId, string>();

/**
 * 读某服务商的 Key：环境变量优先（开发与评测用），其次钥匙串。桌面 app 的助手子进程里钥匙串换成
 * 主进程交来的 Key（见 @reading/core/keychain 的 setHandedKeys），每次现查不缓存。
 */
export async function readProviderKey(provider: ProviderId | ProviderInfo): Promise<string | undefined> {
  const info = typeof provider === 'string' ? PROVIDERS[provider] : provider;
  const env = process.env[info.envVar]?.trim();
  if (env) return env;
  if (!info.keychainAccount) return undefined;
  const { getApiKey, usingHandedKeys } = await import('../keychain/index.js');
  const account = info.keychainAccount;
  if (usingHandedKeys()) return getApiKey(account) || undefined;
  let key = keychainCache.get(info.id);
  if (key === undefined) {
    key = getApiKey(account);
    keychainCache.set(info.id, key);
  }
  return key || undefined;
}

/** 测试用：清掉钥匙串缓存 */
export function resetKeyCache(): void {
  keychainCache.clear();
}

/** Node 侧的网关：全局 fetch + readProviderKey */
export function createNodeGateway(overrides: Partial<GatewayDeps> = {}): ModelGateway {
  return createGateway({
    fetch: (url, init) => fetch(url, init),
    readKey: readProviderKey,
    ...overrides,
  });
}
