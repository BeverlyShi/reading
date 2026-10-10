import { invoke } from '@tauri-apps/api/core';
import { isTauri } from './env';
import { getDb } from './db';

/**
 * API Key 统一存取（BEV-298 P0）。硬规则：Key 只存 macOS Keychain，禁止入库。
 *
 * 历史版本曾把 Key 明文写入 SQLite settings 表作「始终可靠」的兜底，导致 Key 随
 * 数据库文件被备份/同步而泄漏。本模块的纪律：
 * - 保存：只写 Keychain。写失败仅在 dev 构建落库兜底（未签名开发包偶发无
 *   entitlement）；生产构建直接抛错交给设置界面提示，绝不落库。
 * - 读取：优先 Keychain；读到 settings 表的历史明文行时做一次性懒迁移——先回写
 *   Keychain，确认成功后再删库中明文行；回写失败则保留旧行继续可用，下次再迁。
 */

async function readLegacyRow(settingsKey: string): Promise<string> {
  try {
    const db = await getDb();
    const rows = await db.select<{ value: string }[]>(
      'SELECT value FROM settings WHERE key = ?',
      [settingsKey],
    );
    return rows[0]?.value ?? '';
  } catch {
    return '';
  }
}

async function deleteLegacyRow(settingsKey: string): Promise<void> {
  const db = await getDb();
  await db.execute('DELETE FROM settings WHERE key = ?', [settingsKey]);
}

export async function getKeychainKey(provider: string, legacySettingsKey?: string): Promise<string> {
  if (!isTauri()) return '';

  let keychainWritable = true;
  try {
    const key = (await invoke<string>('get_api_key', { provider })) ?? '';
    if (key) {
      // Keychain 已有 → 库中若还残留历史明文行，顺手清掉（失败无害，下次再清）
      if (legacySettingsKey) void deleteLegacyRow(legacySettingsKey).catch(() => {});
      return key;
    }
  } catch (e) {
    keychainWritable = false;
    console.warn(`[apiKey] Keychain read failed (${provider}):`, e);
  }

  if (!legacySettingsKey) return '';
  const legacy = await readLegacyRow(legacySettingsKey);
  if (!legacy) return '';

  // 懒迁移：只有确认写进 Keychain 才删明文行，避免迁移半途丢 Key
  if (keychainWritable) {
    try {
      await invoke('set_api_key', { provider, key: legacy });
      await deleteLegacyRow(legacySettingsKey);
    } catch {
      /* dev 无 entitlement 等场景：保留旧行继续可用，下次读取再迁 */
    }
  }
  return legacy;
}

export async function saveKeychainKey(
  provider: string,
  key: string,
  legacySettingsKey?: string,
): Promise<void> {
  if (!isTauri()) return;

  try {
    await invoke('set_api_key', { provider, key });
  } catch (e) {
    if (import.meta.env.DEV && legacySettingsKey) {
      // dev 兜底：未签名开发包偶发无 Keychain entitlement，落库保住开发流程；
      // 生产构建不走这里——直接抛给设置界面报「保存失败」
      console.warn(`[apiKey] Keychain write failed (${provider}); dev build falls back to the database:`, e);
      const db = await getDb();
      if (key) {
        await db.execute(
          'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)',
          [legacySettingsKey, key],
        );
      } else {
        await deleteLegacyRow(legacySettingsKey);
      }
      return;
    }
    throw e;
  }

  // Keychain 写成功 → 清库中历史明文行；清空 Key（key === ''）同样清行
  if (legacySettingsKey) await deleteLegacyRow(legacySettingsKey).catch(() => {});
}
