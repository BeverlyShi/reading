/**
 * modulePermissions — 模块权限的授权记录（学习路线 · 批 0）。
 *
 * 模块第一次用某类权限（files / data / assistant）要问用户。授权记在 app 的 settings 表，不进页面文件：
 * 一行一个模块，键 `module_grant:<页面 rel>#<模块 id>`（没有 id 的模块用 `title:<标题>` 兜底），值是已允许的权限 JSON 数组。
 * 「不允许」只记在内存里：本次会话同一模块同一权限不再问、直接拒绝，重启 app 后会再问一次。
 * 页面或主题改名后键对不上，会重新问一次（不迁移授权）。
 * 非桌面环境（浏览器预览、测试）只记内存。
 */
import { getDb } from '@/services/db';
import { isTauri } from '@/services/env';
import { normalizeModulePermissions, type ModulePermission } from '@reading/core/wikiModuleSpec';

export const MODULE_GRANT_KEY_PREFIX = 'module_grant:';

/** 一个模块的授权键：页面 rel + 模块 id（没有 id 用标题兜底） */
export function moduleGrantKey(page: string, id: string | null, title: string): string {
  return `${page}#${id ?? `title:${title}`}`;
}

/** 授权键 → 已允许的权限（读过盘的才在这里） */
const granted = new Map<string, Set<ModulePermission>>();
const loading = new Map<string, Promise<Set<ModulePermission>>>();
/** 本次会话被拒绝过的「授权键 + 权限」 */
const denied = new Set<string>();

/** 仅测试用 */
export function __resetModulePermissions(): void {
  granted.clear();
  loading.clear();
  denied.clear();
}

async function loadFromDb(key: string): Promise<Set<ModulePermission>> {
  if (!isTauri()) return new Set();
  try {
    const db = await getDb();
    const rows = await db.select<Array<{ value: string }>>('SELECT value FROM settings WHERE key = ?', [`${MODULE_GRANT_KEY_PREFIX}${key}`]);
    return new Set(normalizeModulePermissions(rows[0] ? JSON.parse(rows[0].value) : []));
  } catch (e) {
    console.warn('[modulePermissions] load failed:', e);
    return new Set();
  }
}

/** 这个模块已允许的权限（第一次读盘，之后走缓存） */
export async function loadModuleGrants(key: string): Promise<ReadonlySet<ModulePermission>> {
  const cached = granted.get(key);
  if (cached) return cached;
  let pending = loading.get(key);
  if (!pending) {
    pending = loadFromDb(key).then(set => {
      const current = granted.get(key) ?? set;
      granted.set(key, current);
      loading.delete(key);
      return current;
    });
    loading.set(key, pending);
  }
  return pending;
}

/** 同步问：已经允许了吗（只看缓存；没读过盘的当没允许） */
export function hasModuleGrant(key: string, permission: ModulePermission): boolean {
  return granted.get(key)?.has(permission) ?? false;
}

/** 记下允许（落 settings 表；写盘失败只记内存，本次会话照样放行） */
export async function grantModulePermission(key: string, permission: ModulePermission): Promise<void> {
  const set = new Set(await loadModuleGrants(key));
  set.add(permission);
  granted.set(key, set);
  denied.delete(`${key}\n${permission}`);
  if (!isTauri()) return;
  try {
    const db = await getDb();
    await db.execute(
      'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      [`${MODULE_GRANT_KEY_PREFIX}${key}`, JSON.stringify(normalizeModulePermissions([...set]))],
    );
  } catch (e) {
    console.warn('[modulePermissions] save failed:', e);
  }
}

/** 本次会话拒绝：之后同一模块同一权限不再问 */
export function denyModulePermissionForSession(key: string, permission: ModulePermission): void {
  denied.add(`${key}\n${permission}`);
}

export function isModulePermissionDeniedForSession(key: string, permission: ModulePermission): boolean {
  return denied.has(`${key}\n${permission}`);
}
