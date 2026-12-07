/**
 * settings 表里不进设置登记表的几类行（原界面 legacySettingsRows 的 SQL，架构 v2 任务 B5 搬进服务）。
 *
 * 这些行按契约不是「客户端设置」，但界面里的一次性修复与懒迁移还要读写，开三件窄操作 settings.legacyGet / legacySet /
 * legacyRemove（只给界面），键不在白名单里直接拒绝，防止这里变成绕过设置登记表的后门：
 *   - 一次性数据修复的「做过了」标记（值是完成时间戳）；
 *   - API Key 的历史明文行（只用于懒迁移进钥匙串，以及 dev 构建钥匙串不可写时的兜底）；
 *   - 知识地图 v4 坐标（只剩升级换算到 v5 时读一次，页面挪动时跟着改写）。
 */
import type { PartialHandlers } from '../api/client.js';
import { ApiError } from '../api/protocol.js';
import type { SqlExecutor } from '../db/types.js';

/** 一次性修复的完成标记：前缀 + wiki 根（以冒号结尾的），或整键 */
export const LEGACY_MARKER_KEYS = {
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

export function isLegacyRowKey(key: string): boolean {
  if (key === KNOWLEDGE_LAYOUT_V4_KEY || LEGACY_API_KEY_ROWS.has(key)) return true;
  for (const prefix of Object.values(LEGACY_MARKER_KEYS)) {
    if (prefix.endsWith(':') ? key.startsWith(prefix) && key.length > prefix.length : key === prefix) return true;
  }
  return false;
}

function assertLegacyKey(key: string): void {
  if (!isLegacyRowKey(key)) {
    throw new ApiError('invalid_args', `settings.legacy*：键 ${key} 不在白名单里（客户端设置走 settings.get / set）`);
  }
}

export function createLegacyRowHandlers(db: SqlExecutor): PartialHandlers {
  return {
    'settings.legacyGet': async ({ key }) => {
      assertLegacyKey(key);
      const rows = await db.select<Array<{ value: string | null }>>('SELECT value FROM settings WHERE key = ?', [key]);
      return rows.length > 0 ? (rows[0].value ?? '') : null;
    },
    'settings.legacySet': async ({ key, value }) => {
      assertLegacyKey(key);
      await db.execute(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        [key, value],
      );
      return null;
    },
    'settings.legacyRemove': async ({ key }) => {
      assertLegacyKey(key);
      await db.execute('DELETE FROM settings WHERE key = ?', [key]);
      return null;
    },
  };
}
