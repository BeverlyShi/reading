/**
 * settings 表里不进设置登记表的几类行：一次性修复的「做过了」标记、API Key 的历史明文行、知识地图 v4 坐标。
 * 读写经服务的 settings.legacyGet / legacySet / legacyRemove（键白名单在服务里，core/service/legacyRows.ts）。
 */
import { KNOWLEDGE_LAYOUT_V4_KEY, LEGACY_MARKER_KEYS } from '@reading/core/service';
import { getApi } from '.';

/** 一次性修复的完成标记：前缀 + wiki 根（或无参数的整键） */
export const MARKER_KEYS = LEGACY_MARKER_KEYS;
export { KNOWLEDGE_LAYOUT_V4_KEY };

/** 读一行的原始文本；没有为 null */
export async function readLegacyRow(key: string): Promise<string | null> {
  return getApi().call('settings.legacyGet', { key });
}

export async function writeLegacyRow(key: string, value: string): Promise<void> {
  await getApi().call('settings.legacySet', { key, value });
}

export async function deleteLegacyRow(key: string): Promise<void> {
  await getApi().call('settings.legacyRemove', { key });
}

/** 记下一次性修复做完了（值 = 完成时间） */
export function markMigrationDone(key: string): Promise<void> {
  return writeLegacyRow(key, String(Date.now()));
}
