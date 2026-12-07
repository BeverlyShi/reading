/**
 * wikiService — wiki 区域的服务层（wiki 区域 · 批 1）
 *
 * wiki 根是用户自选的磁盘目录（主题 TipTap JSON / 其余 Markdown + git），所有磁盘操作都走主进程命令
 * （见 packages/core/src/wiki）；这边只做「根目录持久化 + 命令薄封装 + 两个纯函数」。
 * 根目录记在既有 settings 表（key: wiki_root），与其他偏好同一条通道。
 */

import i18n, { currentUiLanguage } from '@/i18n';
import { getApi, servedByService } from '@/services/api';
import { isTauri } from '@/services/env';
import { parseTopicDataRel } from '@reading/core/wikiModuleSpec';
import { isTreeOrderRel } from '@reading/core/topicTreeOrder';
import { isWikiLayoutV2 } from './wikiLayoutFlag';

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
  const value = await getApi().call('settings.get', { key: ROOT_KEY });
  return typeof value === 'string' && value ? value : null;
}

export async function setWikiRoot(path: string): Promise<void> {
  if (!isTauri()) return;
  await getApi().call('settings.set', { key: ROOT_KEY, value: path });
}

/**
 * 幂等播种骨架：缺的目录与固定页补上，已存在的一概不动。
 * 选目录时播一次，新建页面前也补播一次——老 wiki 根缺 questions/ 时能自愈。
 * 缺失的规范文件按当前界面语言补写（英文界面写英文版）。
 * 已迁到主题即文件夹的根明说按新布局播（只补 `待整理/` 与 .gitignore，不再长出老目录）；
 * 其余交给主进程看盘判断（有老目录 = 老布局照旧补，空根 = 新布局）。
 */
export async function seedWiki(root: string): Promise<void> {
  if (!isTauri()) return;
  const { invoke } = await import('@/platform');
  await invoke('wiki_seed', { root, lang: currentUiLanguage(), layout: isWikiLayoutV2(root) ? 'v2' : null });
}

/** 弹目录选择器 → 记住根 → 幂等播种骨架。用户取消返回 null。 */
export async function pickWikiRoot(): Promise<string | null> {
  if (!isTauri()) throw new Error(i18n.t('editor:wikiService.desktopOnly'));
  const { openDialog: open } = await import('@/platform');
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
  const { invoke } = await import('@/platform');
  return await invoke<WikiEntry[]>('wiki_list_tree', { root });
}

export async function readFile(root: string, rel: string): Promise<string> {
  if (!validateWikiRel(rel) && !parseTopicDataRel(rel) && !isTreeOrderRel(rel)) throw new Error(i18n.t('editor:wikiService.invalidPath'));
  const { invoke } = await import('@/platform');
  return await invoke<string>('wiki_read_file', { root, rel });
}

/**
 * readFile / writeFile 除 .md 外还认主题共享数据 `<主题>/.data/<名>.json`（形状见 core 的 parseTopicDataRel）
 * 与左栏顺序文件 `<主题>/.tree-order.json`（见 core 的 topicTreeOrder）。
 *
 * 写入后 Rust 侧自动提交一次 git（失败静默降级，不影响写入）。
 *
 * `commit: false` 只落盘不提交——编辑器的自动保存靠它：敲字期间频繁落盘保命，
 * 提交留到停笔／离开页面时由 commitWiki 收尾，一次编辑会话因此只留一个提交。
 */
/** 撞写：盘上这一页在调用方读到之后被别人（助手、外部编辑器）改过，这次没有写入 */
export class WikiWriteConflictError extends Error {
  constructor(readonly rel: string, message: string) {
    super(message);
    this.name = 'WikiWriteConflictError';
  }
}

/** 与 wiki_page_state.last_seen_hash、服务的 pages.read 同一算法（SHA-256 十六进制） */
async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 写一页。opts.base 给了（调用方写之前知道的盘上那一版；null = 明知覆盖）且知识库服务在：走服务的 pages.write
 * ——撞写防护在服务里（盘上已经不是 base 就抛 WikiWriteConflictError），编辑者归属与停笔提交也由服务记，返回 'service'。
 * 没给 base、或没有服务（测试、浏览器预览）：照旧经主进程命令落盘。
 */
export async function writeFile(
  root: string,
  rel: string,
  content: string,
  opts?: { commit?: boolean; base?: string | null },
): Promise<void | 'service'> {
  if (!validateWikiRel(rel) && !parseTopicDataRel(rel) && !isTreeOrderRel(rel)) throw new Error(i18n.t('editor:wikiService.invalidPath'));
  if (opts?.base !== undefined && servedByService('pages.write')) {
    try {
      await getApi().call('pages.write', {
        rel,
        content,
        baseHash: opts.base === null ? null : await sha256(opts.base),
        commit: opts.commit ?? true,
      });
    } catch (e) {
      if ((e as { code?: string } | null)?.code === 'conflict') throw new WikiWriteConflictError(rel, (e as Error).message);
      throw e;
    }
    return 'service';
  }
  const { invoke } = await import('@/platform');
  await invoke('wiki_write_file', { root, rel, content, commit: opts?.commit ?? true });
}

/**
 * 单独提交一次工作区：把 writeFile(commit:false) 攒下的改动收进一个 git 提交。
 * message 给了就用它当提交说明（批量迁移收尾用），否则是「wiki: 更新 <rel>」。
 */
export async function commitWiki(root: string, rel?: string, message?: string): Promise<void> {
  const { invoke } = await import('@/platform');
  await invoke('wiki_commit', { root, rel: rel ?? null, message: message ?? null });
}

/**
 * 正文里的本地图片：Rust 读盘 → base64 → data URL。
 * 不走 asset 协议——它的白名单是编译期静态的，覆不住用户运行时自选的 wiki 根（见 wiki.rs 文件头）。
 * 格式白名单与 10MB 上限在 Rust 侧，这里只做薄封装。
 */
export async function readImage(root: string, rel: string): Promise<string> {
  const { invoke } = await import('@/platform');
  const img = await invoke<{ mime: string; data: string }>('wiki_read_image', { root, rel });
  return `data:${img.mime};base64,${img.data}`;
}

/**
 * 建一个目录（幂等，可以多级）。createFile 要求父目录已存在，而骨架之外的目录
 * （如输出文档的 `输出/`、主题文件夹里的子文件夹）不由播种负责，新建前先补一次。
 * keep：目录里放一枚 `.gitkeep`，空着也能进 git（主题固定的 `概念与实体/` 用）。
 */
export async function ensureDir(root: string, dir: string, opts?: { keep?: boolean }): Promise<void> {
  if (!isTauri()) return;
  const { invoke } = await import('@/platform');
  await invoke('wiki_ensure_dir', { root, dir, keep: opts?.keep ?? false });
}

/**
 * 删一个文件夹：recursive 连里面的一切一起删（删除主题），否则只删空文件夹（只剩 .gitkeep 也算空）。
 * 返回删没删。不提交 git、不改按 rel 记的状态——调用方收尾（commitWiki、relocateRemoved）。
 */
export async function removeDir(root: string, dir: string, opts?: { recursive?: boolean }): Promise<boolean> {
  if (!isTauri()) return false;
  const { invoke } = await import('@/platform');
  return await invoke<boolean>('wiki_remove_dir', { root, dir, recursive: opts?.recursive ?? false });
}

/** 把主库备份一份到数据目录 `backups/`（整理成主题文件夹之前用），返回备份文件的绝对路径 */
export async function backupDatabase(): Promise<string | null> {
  if (!isTauri()) return null;
  const { invoke } = await import('@/platform');
  return await invoke<string>('db_backup', {});
}

export async function createFile(root: string, rel: string, content: string, opts?: { background?: boolean }): Promise<void> {
  if (!validateWikiRel(rel)) throw new Error(i18n.t('editor:wikiService.invalidPath'));
  const { invoke } = await import('@/platform');
  await invoke('wiki_create_file', { root, rel, content, background: !!opts?.background });
}

/** 删除页面并提交一次 git（Rust 侧 git 失败静默降级） */
export async function deleteFile(root: string, rel: string): Promise<void> {
  if (!validateWikiRel(rel)) throw new Error(i18n.t('editor:wikiService.invalidPath'));
  const { invoke } = await import('@/platform');
  await invoke('wiki_delete_file', { root, rel });
}

/** 删一个原文文件（PDF、图片等）并提交一次 git；deleteFile 只认 .md */
export async function deleteSourceFile(root: string, rel: string): Promise<void> {
  const { invoke } = await import('@/platform');
  await invoke('wiki_delete_source_file', { root, rel });
}

// ── 主题即文件夹：挪动、复制进来、.gitignore ─────────────────────────────────

/** 挪动用的 rel 形状：同 validateWikiRel，但不限 .md（文件夹、PDF 也能挪） */
function validMoveRel(rel: string): boolean {
  if (!rel || rel.trim() === '' || rel.startsWith('/') || rel.startsWith('\\') || /^[A-Za-z]:/.test(rel)) return false;
  return rel.split('/').every(s => s !== '' && s !== '.' && s !== '..' && !s.includes('\\'));
}

/**
 * 把 wiki 里的文件或文件夹挪到另一个 rel（主进程同盘 rename）：目标父目录不存在就建，目标已存在报错不覆盖。
 * 不提交 git、不改任何按 rel 记的状态——别直接调它，走 relocate（见 relocate.ts）。
 */
export async function moveEntry(root: string, from: string, to: string): Promise<void> {
  if (!validMoveRel(from) || !validMoveRel(to)) throw new Error(i18n.t('editor:wikiService.invalidPath'));
  const { invoke } = await import('@/platform');
  await invoke('wiki_move', { root, from, to });
}

/** 幂等写 / 补 wiki 根的 .gitignore（原文二进制不进 git）；返回这次有没有改动 */
export async function ensureGitignore(root: string): Promise<boolean> {
  if (!isTauri()) return false;
  const { invoke } = await import('@/platform');
  return await invoke<boolean>('wiki_ensure_gitignore', { root });
}

/** 把 wiki 外的文件复制进 wiki 的 destRel（同名自动加「 2」「 3」）；返回最终 rel 与内容 sha1 */
export async function copyIntoWiki(root: string, srcAbsPath: string, destRel: string): Promise<{ rel: string; sha1: string }> {
  if (!validMoveRel(destRel)) throw new Error(i18n.t('editor:wikiService.invalidPath'));
  const { invoke } = await import('@/platform');
  return await invoke<{ rel: string; sha1: string }>('wiki_copy_in', { root, srcAbsPath, destRel });
}

/** 一个 rel 在盘上的样子（文件监听用）；不存在 kind 为 null */
export interface WikiPathStat {
  rel: string;
  kind: 'file' | 'dir' | null;
  size: number | null;
  mtimeMs: number | null;
}

/** 一批 rel 现在在不在、是文件还是文件夹（原文二进制不在列树里，只能逐个看） */
export async function statPaths(root: string, rels: string[]): Promise<WikiPathStat[]> {
  if (!isTauri() || rels.length === 0) return rels.map(rel => ({ rel, kind: null, size: null, mtimeMs: null }));
  const { invoke } = await import('@/platform');
  return await invoke<WikiPathStat[]>('wiki_stat_paths', { root, rels });
}

/** 一个文件夹底下的全部文件（任意扩展名、任意深度，隐藏项跳过） */
export async function listFiles(root: string, dir: string): Promise<string[]> {
  if (!isTauri()) return [];
  const { invoke } = await import('@/platform');
  return await invoke<string[]>('wiki_list_files', { root, dir });
}

/** 目录里的一项（wikiListDir 的出参）：文件的 size 是字节数，文件夹的 size 是里面有几项 */
export interface WikiDirEntry {
  rel: string;
  isDir: boolean;
  size: number | null;
  mtimeMs: number | null;
}

/** 一个目录里的全部文件与文件夹（不只 .md，隐藏项跳过）；dir 为空串 = wiki 根，recursive 连子文件夹一起平铺 */
export async function listDir(root: string, dir: string, recursive = false): Promise<WikiDirEntry[]> {
  if (!isTauri()) return [];
  const { invoke } = await import('@/platform');
  return await invoke<WikiDirEntry[]>('wiki_list_dir', { root, dir, recursive });
}

/**
 * 开始 / 换着 / 停止监听 wiki 根（null = 停）；变化经 `wiki:changed` 事件推回来。
 * 返回这个根是否真的监听上了（根不可读时主进程不抛错，只是没在听）
 */
export async function watchWikiRoot(root: string | null): Promise<boolean> {
  if (!isTauri()) return false;
  const { invoke } = await import('@/platform');
  return (await invoke<boolean | null>('wiki_watch', { root })) === true;
}
