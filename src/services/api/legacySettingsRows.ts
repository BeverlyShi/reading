/**
 * settings 表里不进契约的几类行（过渡期，任务 16a）。任务 10 的内容迁移器接手后删除本文件。
 *
 * 契约（packages/core/src/api/settings.ts）只登记客户端能读写的设置。下面这些按契约不对客户端开放，
 * 但今天还由界面里的一次性迁移代码读写，先集中在这一个文件里，界面其余地方不再出现 settings 表的 SQL：
 *   - 一次性数据修复的「做过了」标记（值是完成时间戳）；
 *   - API Key 的历史明文行（只用于懒迁移进钥匙串，以及 dev 构建钥匙串不可写时的兜底）；
 *   - 知识地图 v4 坐标（只剩升级换算到 v5 时读一次，页面挪动时跟着改写）。
 * 键不在白名单里直接抛错，防止这里变成绕过契约的后门。
 */
import { getDb } from '@/services/db';

/** 一次性修复的完成标记：前缀 + wiki 根（或无参数的整键） */
export const MARKER_KEYS = {
  wikiLayoutV2: 'wiki_layout_v2_done:',
  bookTextsBackfilled: 'book_texts_backfilled:',
  knowledgeFoldersRetired: 'wiki_knowledge_folders_retired:',
  topicIntroUpgraded: 'topic_intro_status_upgraded:',
  youtubeArticleRepair: 'youtube_article_to_transcript_done',
} as const;

/** API Key 的历史明文行 */
const LEGACY_API_KEY_ROWS = new Set(['tavily_api_key', 'bocha_api_key', 'deepseek_api_key', 'siliconflow_proxy_token']);

/** 知识地图 v4（旧版坐标） */
export const KNOWLEDGE_LAYOUT_V4_KEY = 'wiki_graph_layout_v4';

function assertLegacyKey(key: string): void {
  if (key === KNOWLEDGE_LAYOUT_V4_KEY || LEGACY_API_KEY_ROWS.has(key)) return;
  for (const prefix of Object.values(MARKER_KEYS)) {
    if (prefix.endsWith(':') ? key.startsWith(prefix) && key.length > prefix.length : key === prefix) return;
  }
  throw new Error(`legacySettingsRows: key ${key} is not allowed here (client settings go through getApi().call('settings.*'))`);
}

/** 读一行的原始文本；没有为 null */
export async function readLegacyRow(key: string): Promise<string | null> {
  assertLegacyKey(key);
  const db = await getDb();
  const rows = await db.select<Array<{ value: string | null }>>('SELECT value FROM settings WHERE key = ?', [key]);
  return rows.length > 0 ? (rows[0].value ?? '') : null;
}

export async function writeLegacyRow(key: string, value: string): Promise<void> {
  assertLegacyKey(key);
  const db = await getDb();
  await db.execute(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value],
  );
}

export async function deleteLegacyRow(key: string): Promise<void> {
  assertLegacyKey(key);
  const db = await getDb();
  await db.execute('DELETE FROM settings WHERE key = ?', [key]);
}

/** 记下一次性修复做完了（值 = 完成时间） */
export function markMigrationDone(key: string): Promise<void> {
  return writeLegacyRow(key, String(Date.now()));
}
