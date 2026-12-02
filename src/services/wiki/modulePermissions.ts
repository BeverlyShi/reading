/**
 * modulePermissions — 模块权限的授权记录（学习路线 · 批 0）。
 *
 * 模块第一次用某类权限（files / data / assistant）要问用户。授权记在 app 的 settings 表，不进页面文件：
 * 一行一个模块，键 `module_grant:<页面 rel>#<模块 id>`（没有 id 的模块用 `title:<标题>` 兜底），值是已允许的权限 JSON 数组。
 * 「不允许」只记在内存里：本次会话同一模块同一权限不再问、直接拒绝，重启 app 后会再问一次。
 * 主题授权：用户在确认框里勾了「这个主题里的其他模块也允许」，再按「主题 + 这一类权限」记一行，
 * 键 `module_topic_grant:<主题目录>`，值同样是已允许的权限 JSON 数组；之后同主题的模块用这一类权限直接放行。
 * 页面或主题改名后键对不上，会重新问一次（不迁移授权）。
 * 非桌面环境（浏览器预览、测试）只记内存。
 */
import { getDb } from '@/services/db';
import { isTauri } from '@/services/env';
import { normalizeModulePermissions, type ModulePermission } from '@reading/core/wikiModuleSpec';

export const MODULE_GRANT_KEY_PREFIX = 'module_grant:';
export const MODULE_TOPIC_GRANT_KEY_PREFIX = 'module_topic_grant:';

/** 一个模块的授权键：页面 rel + 模块 id（没有 id 用标题兜底） */
export function moduleGrantKey(page: string, id: string | null, title: string): string {
  return `${page}#${id ?? `title:${title}`}`;
}

/** settings 键 → 已允许的权限（读过盘的才在这里）；模块授权与主题授权共用，靠键前缀区分 */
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

async function loadFromDb(settingsKey: string): Promise<Set<ModulePermission>> {
  if (!isTauri()) return new Set();
  try {
    const db = await getDb();
    const rows = await db.select<Array<{ value: string }>>('SELECT value FROM settings WHERE key = ?', [settingsKey]);
    return new Set(normalizeModulePermissions(rows[0] ? JSON.parse(rows[0].value) : []));
  } catch (e) {
    console.warn('[modulePermissions] load failed:', e);
    return new Set();
  }
}

async function loadGrants(settingsKey: string): Promise<ReadonlySet<ModulePermission>> {
  const cached = granted.get(settingsKey);
  if (cached) return cached;
  let pending = loading.get(settingsKey);
  if (!pending) {
    pending = loadFromDb(settingsKey).then(set => {
      const current = granted.get(settingsKey) ?? set;
      granted.set(settingsKey, current);
      loading.delete(settingsKey);
      return current;
    });
    loading.set(settingsKey, pending);
  }
  return pending;
}

/** 改一行授权（落 settings 表；写盘失败只记内存，本次会话照样生效）。空集合删掉这一行 */
async function saveGrants(settingsKey: string, update: (set: Set<ModulePermission>) => void): Promise<void> {
  const set = new Set(await loadGrants(settingsKey));
  update(set);
  granted.set(settingsKey, set);
  if (!isTauri()) return;
  try {
    const db = await getDb();
    if (set.size === 0) {
      await db.execute('DELETE FROM settings WHERE key = ?', [settingsKey]);
    } else {
      await db.execute(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        [settingsKey, JSON.stringify(normalizeModulePermissions([...set]))],
      );
    }
  } catch (e) {
    console.warn('[modulePermissions] save failed:', e);
  }
}

/** 这个模块已允许的权限（第一次读盘，之后走缓存） */
export function loadModuleGrants(key: string): Promise<ReadonlySet<ModulePermission>> {
  return loadGrants(`${MODULE_GRANT_KEY_PREFIX}${key}`);
}

/** 同步问：已经允许了吗（只看缓存；没读过盘的当没允许） */
export function hasModuleGrant(key: string, permission: ModulePermission): boolean {
  return granted.get(`${MODULE_GRANT_KEY_PREFIX}${key}`)?.has(permission) ?? false;
}

/** 记下允许 */
export async function grantModulePermission(key: string, permission: ModulePermission): Promise<void> {
  denied.delete(`${key}\n${permission}`);
  await saveGrants(`${MODULE_GRANT_KEY_PREFIX}${key}`, set => { set.add(permission); });
}

/** 撤回这个模块的一类权限：下次用到时重新问 */
export async function revokeModulePermission(key: string, permission: ModulePermission): Promise<void> {
  await saveGrants(`${MODULE_GRANT_KEY_PREFIX}${key}`, set => { set.delete(permission); });
}

/** 这个主题整体允许了的权限（键用主题目录） */
export function loadTopicGrants(topic: string): Promise<ReadonlySet<ModulePermission>> {
  return loadGrants(`${MODULE_TOPIC_GRANT_KEY_PREFIX}${topic}`);
}

export function hasTopicGrant(topic: string, permission: ModulePermission): boolean {
  return granted.get(`${MODULE_TOPIC_GRANT_KEY_PREFIX}${topic}`)?.has(permission) ?? false;
}

/** 这个主题里的模块用这一类权限都放行 */
export async function grantTopicPermission(topic: string, permission: ModulePermission): Promise<void> {
  await saveGrants(`${MODULE_TOPIC_GRANT_KEY_PREFIX}${topic}`, set => { set.add(permission); });
}

/** 撤回整个主题的这一类权限：本主题里只靠主题授权的模块下次都会重新问 */
export async function revokeTopicPermission(topic: string, permission: ModulePermission): Promise<void> {
  await saveGrants(`${MODULE_TOPIC_GRANT_KEY_PREFIX}${topic}`, set => { set.delete(permission); });
}

/**
 * 一类权限现在的来源，检查顺序同调用时：自带学习组件 → 本模块授权 → 主题授权 → 没有。
 * builtin 是调用方算好传进来的（isPlanOnlyModule）。
 */
export type ModulePermissionStatus = 'builtin' | 'module' | 'topic' | 'none';

export async function modulePermissionStatus(
  key: string, topic: string | null, permission: ModulePermission, builtin: boolean,
): Promise<ModulePermissionStatus> {
  if (builtin) return 'builtin';
  if ((await loadModuleGrants(key)).has(permission)) return 'module';
  if (topic && (await loadTopicGrants(topic)).has(permission)) return 'topic';
  return 'none';
}

/** 本次会话拒绝：之后同一模块同一权限不再问 */
export function denyModulePermissionForSession(key: string, permission: ModulePermission): void {
  denied.add(`${key}\n${permission}`);
}

export function isModulePermissionDeniedForSession(key: string, permission: ModulePermission): boolean {
  return denied.has(`${key}\n${permission}`);
}
