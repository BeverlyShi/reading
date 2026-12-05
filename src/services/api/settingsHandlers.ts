/**
 * settings.* 的进程内实现（过渡期，任务 16a）。
 *
 * 界面里只有这里（和 legacySettingsRows.ts）还写 settings 表的 SQL；各服务一律经 getApi().call('settings.*')。
 * 任务 6 的服务进程就绪后，由 packages/core/src/service 的正式实现替换本文件，调用方不动。
 *
 * 存储格式与历史数据、与主进程 / MCP 直接读库的代码保持一致：
 * - 字符串值原样存（wiki_root、ui_language、agent_model 这些老行本来就是裸文本，主进程按裸文本读 wiki_root）；
 * - 其余值存 JSON 文本（数字 `16`、布尔 `true`、数组 / 对象）——老代码存的 `String(n)`、`'true'` 恰好也是合法 JSON。
 * 读：先按 JSON 解析并校验登记的 schema，不合再按裸文本校验；都不合当「没设过」返回 null。
 */
import { settingSchema, validateArgs, type ChangeBus, type HandlerContext, type PartialHandlers } from '@reading/core/api';
import { getDb } from '@/services/db';

/** 值合不合这个键登记的 schema（借 settings.set 的参数校验，界面不直接依赖 typebox） */
function fitsSchema(key: string, value: unknown): boolean {
  try {
    validateArgs('settings.set', { key, value });
    return true;
  } catch {
    return false;
  }
}

/** settings 表里的文本 → 值；不合登记的 schema（或没登记）返回 null */
export function decodeSettingValue(key: string, text: string | null | undefined): unknown {
  if (text === null || text === undefined) return null;
  if (!settingSchema(key)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined; // 不是 JSON：按裸文本再试
  }
  if (parsed !== undefined && fitsSchema(key, parsed)) return parsed;
  return fitsSchema(key, text) ? text : null;
}

/** 值 → settings 表里的文本 */
export function encodeSettingValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

const UPSERT_SQL = 'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value';

export function createSettingsHandlers(bus: ChangeBus): PartialHandlers {
  const publish = (ctx: HandlerContext, change: Parameters<ChangeBus['publish']>[2][number]) =>
    bus.publish(ctx.origin, ctx.requestId, [change]);

  return {
    'settings.get': async ({ key }) => {
      const db = await getDb();
      const rows = await db.select<Array<{ value: string | null }>>('SELECT value FROM settings WHERE key = ?', [key]);
      return decodeSettingValue(key, rows[0]?.value);
    },
    'settings.getMany': async ({ keys }) => {
      const out: Record<string, unknown> = Object.fromEntries(keys.map(k => [k, null]));
      const unique = [...new Set(keys)];
      if (unique.length === 0) return out;
      const db = await getDb();
      const rows = await db.select<Array<{ key: string; value: string | null }>>(
        `SELECT key, value FROM settings WHERE key IN (${unique.map(() => '?').join(', ')})`,
        unique,
      );
      for (const row of rows) out[row.key] = decodeSettingValue(row.key, row.value);
      return out;
    },
    'settings.set': async ({ key, value }, ctx) => {
      const db = await getDb();
      await db.execute(UPSERT_SQL, [key, encodeSettingValue(value)]);
      publish(ctx, { entity: 'setting', op: 'upsert', key, value });
      return null;
    },
    'settings.remove': async ({ key }, ctx) => {
      const db = await getDb();
      await db.execute('DELETE FROM settings WHERE key = ?', [key]);
      publish(ctx, { entity: 'setting', op: 'remove', key });
      return null;
    },
  };
}
