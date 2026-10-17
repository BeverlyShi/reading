/**
 * wikiService — wiki 区域的服务层（wiki 区域 · 批 1）
 *
 * wiki 根是用户自选的磁盘目录（主题 TipTap JSON / 其余 Markdown + git），所有磁盘操作都走 Rust 命令
 * （见 src-tauri/src/wiki.rs）；这边只做「根目录持久化 + 命令薄封装 + 两个纯函数」。
 * 根目录记在既有 settings 表（key: wiki_root），与其他偏好同一条通道。
 */

import i18n, { currentUiLanguage } from '@/i18n';
import { getDb } from '@/services/db';
import { isTauri } from '@/services/env';

export interface WikiEntry {
  relPath: string;
  name: string;
  isDir: boolean;
  /** 文件修改时间（毫秒）；目录与取不到时间戳的文件为空 */
  mtimeMs?: number | null;
}

const ROOT_KEY = 'wiki_root';

/** 骨架里的固定页：排序时置顶（CLAUDE.md 是规范层，排在目录之后、其余文件之前） */
export const WIKI_PINNED_FILES = ['CLAUDE.md'];

// ── 纯函数（可单测）────────────────────────────────────────────────────────

/**
 * rel 合法性：非空、非绝对路径、不含 `..`/`.` 段、只允许 .md。
 * 与 Rust 侧 check_rel_shape 同一份口径——这里挡在前面只为早给提示，真正的守卫在 Rust。
 */
export function validateWikiRel(rel: string): boolean {
  if (!rel || rel.trim() === '') return false;
  if (rel.startsWith('/') || rel.startsWith('\\')) return false;
  if (/^[A-Za-z]:/.test(rel)) return false;
  if (!rel.toLowerCase().endsWith('.md')) return false;
  const segs = rel.split('/');
  return segs.every(s => s !== '' && s !== '.' && s !== '..' && !s.includes('\\'));
}

/**
 * 树排序：目录在前，其次固定页按 WIKI_PINNED_FILES 的顺序，其余按名称（中文按 zh 排）。
 * 目录之间、普通文件之间都按名称排。
 */
export function sortWikiTree(entries: WikiEntry[]): WikiEntry[] {
  const rank = (e: WikiEntry) => {
    if (e.isDir) return 0;
    const i = WIKI_PINNED_FILES.indexOf(e.name);
    return i === -1 ? 2 : 1;
  };
  return entries.slice().sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 1) return WIKI_PINNED_FILES.indexOf(a.name) - WIKI_PINNED_FILES.indexOf(b.name);
    return a.name.localeCompare(b.name, 'zh');
  });
}

// ── 根目录（settings 表）──────────────────────────────────────────────────

export async function getWikiRoot(): Promise<string | null> {
  if (!isTauri()) return null;
  const db = await getDb();
  const rows = await db.select<Array<{ value: string }>>(
    'SELECT value FROM settings WHERE key = ?',
    [ROOT_KEY],
  );
  return rows[0]?.value || null;
}

export async function setWikiRoot(path: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [ROOT_KEY, path],
  );
}

/**
 * 幂等播种骨架：缺的目录与固定页补上，已存在的一概不动。
 * 选目录时播一次，新建页面前也补播一次——老 wiki 根缺 questions/ 时能自愈。
 * 缺失的规范文件按当前界面语言补写（英文界面写英文版）。
 */
export async function seedWiki(root: string): Promise<void> {
  if (!isTauri()) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('wiki_seed', { root, lang: currentUiLanguage() });
}

/** 弹目录选择器 → 记住根 → 幂等播种骨架。用户取消返回 null。 */
export async function pickWikiRoot(): Promise<string | null> {
  if (!isTauri()) throw new Error(i18n.t('editor:wikiService.desktopOnly'));
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ directory: true, multiple: false });
  if (!picked) return null;
  const root = Array.isArray(picked) ? picked[0] : picked;
  if (!root) return null;
  await setWikiRoot(root);
  await seedWiki(root);
  return root;
}

// ── 磁盘操作（Rust 命令薄封装）─────────────────────────────────────────────

export async function listTree(root: string): Promise<WikiEntry[]> {
  if (!isTauri()) return [];
  const { invoke } = await import('@tauri-apps/api/core');
  return await invoke<WikiEntry[]>('wiki_list_tree', { root });
}

export async function readFile(root: string, rel: string): Promise<string> {
  if (!validateWikiRel(rel)) throw new Error(i18n.t('editor:wikiService.invalidPath'));
  const { invoke } = await import('@tauri-apps/api/core');
  return await invoke<string>('wiki_read_file', { root, rel });
}

/**
 * 写入后 Rust 侧自动提交一次 git（失败静默降级，不影响写入）。
 *
 * `commit: false` 只落盘不提交——编辑器的自动保存靠它：敲字期间频繁落盘保命，
 * 提交留到停笔／离开页面时由 commitWiki 收尾，一次编辑会话因此只留一个提交。
 */
export async function writeFile(
  root: string,
  rel: string,
  content: string,
  opts?: { commit?: boolean },
): Promise<void> {
  if (!validateWikiRel(rel)) throw new Error(i18n.t('editor:wikiService.invalidPath'));
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('wiki_write_file', { root, rel, content, commit: opts?.commit ?? true });
}

/**
 * 单独提交一次工作区：把 writeFile(commit:false) 攒下的改动收进一个 git 提交。
 * message 给了就用它当提交说明（批量迁移收尾用），否则是「wiki: 更新 <rel>」。
 */
export async function commitWiki(root: string, rel?: string, message?: string): Promise<void> {
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('wiki_commit', { root, rel: rel ?? null, message: message ?? null });
}

/**
 * 正文里的本地图片：Rust 读盘 → base64 → data URL。
 * 不走 asset 协议——它的白名单是编译期静态的，覆不住用户运行时自选的 wiki 根（见 wiki.rs 文件头）。
 * 格式白名单与 10MB 上限在 Rust 侧，这里只做薄封装。
 */
export async function readImage(root: string, rel: string): Promise<string> {
  const { invoke } = await import('@tauri-apps/api/core');
  const img = await invoke<{ mime: string; data: string }>('wiki_read_image', { root, rel });
  return `data:${img.mime};base64,${img.data}`;
}

/**
 * 建一个根下的一级子目录（幂等）。createFile 要求父目录已存在，而骨架之外的目录
 * （如输出文档的 `输出/`）不由播种负责，新建前先补一次。
 */
export async function ensureDir(root: string, dir: string): Promise<void> {
  if (!isTauri()) return;
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('wiki_ensure_dir', { root, dir });
}

export async function createFile(root: string, rel: string, content: string): Promise<void> {
  if (!validateWikiRel(rel)) throw new Error(i18n.t('editor:wikiService.invalidPath'));
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('wiki_create_file', { root, rel, content });
}

/** 删除页面并提交一次 git（Rust 侧 git 失败静默降级） */
export async function deleteFile(root: string, rel: string): Promise<void> {
  if (!validateWikiRel(rel)) throw new Error(i18n.t('editor:wikiService.invalidPath'));
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('wiki_delete_file', { root, rel });
}
