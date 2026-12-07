/**
 * 硅基流动 Key 的存取（设置页、首次启动提示、阅读器用）。Key 只存系统钥匙串（apiKeyStore），不入库。
 *
 * 原在 embeddingService.ts 里；界面侧的向量化流水线已随架构 v2 任务 B3 删除（检索的读侧与向量化在服务 / core），
 * 只剩这两个函数，挪到这里。
 */
import { getKeychainKey, saveKeychainKey } from './apiKeyStore';

const KEY_PROVIDER = 'siliconflow';
/** 改名前的 provider 名（那会儿叫「代理 token」），只在迁移时读一次 */
const LEGACY_KEY_PROVIDER = 'siliconflow-proxy';
const SETTINGS_KEY_SILICONFLOW = 'siliconflow_proxy_token';

export async function getSiliconflowKey(): Promise<string> {
  // BEV-298 P0：Key 只存 Keychain（apiKeyStore 统一存取 + 历史明文行懒迁移），禁止入库
  const current = await getKeychainKey(KEY_PROVIDER);
  if (current) return current;

  // 旧名（含它自己的 settings 历史明文行）读到就搬进新名一次，之后走上面那条
  const legacy = await getKeychainKey(LEGACY_KEY_PROVIDER, SETTINGS_KEY_SILICONFLOW);
  if (legacy) await saveKeychainKey(KEY_PROVIDER, legacy).catch(() => {});
  return legacy;
}

export async function saveSiliconflowKey(key: string): Promise<void> {
  await saveKeychainKey(KEY_PROVIDER, key, SETTINGS_KEY_SILICONFLOW);
}
