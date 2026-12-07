/**
 * settings 领域：契约 settings.* 的正式实现（服务进程用；过渡期界面的进程内适配器也可以直接用这一份）。
 *
 * settings 表是 `key TEXT, value TEXT`，历史上各服务各自存取：字符串原样存（wiki_root、ui_language、
 * library_group_mode），数字存 String(n)（面板宽、字号、转写位置），布尔存 'true' / 'false'，数组对象存 JSON。
 * 这里统一编解码，老数据不用迁移：
 *   - 写：字符串原样存，其余一律 JSON.stringify（数字 → '16'、布尔 → 'true'，与老写法同形）。
 *   - 读：先 JSON.parse 后按 schema 校验，不合再把原文当字符串校验；都不过按「没设过」给 null。
 *     （与任务 16a 界面侧的过渡实现同一口径。）
 * 键与值的校验只认契约的 SETTINGS / SETTING_FAMILIES 登记表（参数校验在协议层 validateArgs 做完）。
 */
import { Value } from 'typebox/value';

import type { ChangeBus, HandlerContext, PartialHandlers } from '../api/client.js';
import { settingSchema } from '../api/settings.js';
import type { SqlExecutor } from '../db/types.js';

/** 表里的原文 → 值；不合登记的 schema（或键没登记）为 null */
export function decodeSetting(key: string, raw: string | null | undefined): unknown {
  if (raw == null) return null;
  const schema = settingSchema(key);
  if (!schema) return null;
  // 先按 JSON：数字、布尔、数组对象，以及值 schema 不限类型的（reader_placement 等存的是 JSON 对象）
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = undefined;
  }
  if (parsed !== undefined && Value.Check(schema, parsed)) return parsed;
  // 再按裸文本：字符串类的值原样存
  return Value.Check(schema, raw) ? raw : null;
}

/** 值 → 表里的原文 */
export function encodeSetting(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** settings 表的仓储：只做存取与编解码，不发变更 */
export function settingsRepo(db: SqlExecutor) {
  return {
    async getRaw(keys: string[]): Promise<Map<string, string>> {
      const out = new Map<string, string>();
      if (keys.length === 0) return out;
      // SQLite 默认最多 999 个绑定参数，按 500 一批
      for (let i = 0; i < keys.length; i += 500) {
        const part = keys.slice(i, i + 500);
        const rows = await db.select<Array<{ key: string; value: string }>>(
          `SELECT key, value FROM settings WHERE key IN (${part.map(() => '?').join(', ')})`,
          part,
        );
        for (const r of rows) out.set(r.key, r.value);
      }
      return out;
    },
    async get(key: string): Promise<unknown> {
      const rows = await db.select<Array<{ value: string | null }>>('SELECT value FROM settings WHERE key = ?', [key]);
      return decodeSetting(key, rows[0]?.value);
    },
    async getMany(keys: string[]): Promise<Record<string, unknown>> {
      const raw = await this.getRaw(keys);
      const out: Record<string, unknown> = {};
      for (const k of keys) out[k] = decodeSetting(k, raw.get(k));
      return out;
    },
    async set(key: string, value: unknown): Promise<void> {
      await db.execute(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        [key, encodeSetting(value)],
      );
    },
    async remove(key: string): Promise<boolean> {
      const r = await db.execute('DELETE FROM settings WHERE key = ?', [key]);
      // 个别执行器不报影响行数：当作删掉了（多发一条 remove 变更无害）
      return r?.rowsAffected === undefined ? true : r.rowsAffected > 0;
    },
  };
}

export type SettingsRepo = ReturnType<typeof settingsRepo>;

/** settings.* 的处理函数：写入后发 setting 变更（同一请求一个批次，带发起方与请求 id） */
export function createSettingsHandlers(db: SqlExecutor, bus: ChangeBus): PartialHandlers {
  const repo = settingsRepo(db);
  const publish = (ctx: HandlerContext, change: Parameters<ChangeBus['publish']>[2][number]) =>
    bus.publish(ctx.origin, ctx.requestId, [change]);
  return {
    'settings.get': async ({ key }) => repo.get(key),
    'settings.getMany': async ({ keys }) => repo.getMany(keys),
    'settings.set': async ({ key, value }, ctx) => {
      await repo.set(key, value);
      publish(ctx, { entity: 'setting', op: 'upsert', key, value });
      return null;
    },
    'settings.remove': async ({ key }, ctx) => {
      // 本来就没设过：不发变更（客户端看到的值没变）
      if (await repo.remove(key)) publish(ctx, { entity: 'setting', op: 'remove', key });
      return null;
    },
  };
}
