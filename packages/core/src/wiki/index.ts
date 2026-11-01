/**
 * wiki — wiki 目录的磁盘端（原 src-tauri/src/wiki.rs，逐条搬来）。
 *
 * 用户自选一个磁盘目录当 wiki 根（Markdown / 原生主题文档 + git），这里负责播种、列树、读写与
 * 自动提交。调用方只拿 rel 路径说话，绝对路径的拼装与校验全在这里。Electron 主进程和助手共用。
 *
 * git 是尽力而为的历史层：没装 git、目录不让 init、用户没配身份，一律静默降级成「只写文件不留
 * 历史」——保存内容永远不能因为 git 失败而失败。
 */

import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tr } from '../uiLang.js';
import { SEED_CLAUDE, SEED_CLAUDE_EN } from './seed.js';

/** 树里的一行：目录或逻辑 .md 页面；主题 JSON 同样映射为 .md，保持链接身份稳定 */
export interface WikiEntry {
  relPath: string;
  name: string;
  isDir: boolean;
  mtimeMs: number | null;
}

export interface WikiImageData {
  mime: string;
  data: string;
}

const SEED_DIRS = ['questions', 'sources', 'excerpts', 'concepts', 'entities'];

/** 列树深度上限：兜住误选到家目录时的失控递归 */
const MAX_DEPTH = 8;

/** 正文图片大小上限 */
const IMAGE_MAX_BYTES = 10 * 1024 * 1024;

// ── 路径安全 ──────────────────────────────────────────────────────────────

/** rel 的形状校验：非空、非绝对路径、每一段都是普通名字（..、.、盘符一概拒绝） */
export function checkRelShape(rel: string): void {
  if (!rel.trim()) throw new Error(tr('wiki 路径为空', 'Wiki path is empty'));
  if (path.isAbsolute(rel) || rel.startsWith('/') || rel.startsWith('\\') || /^[a-zA-Z]:/.test(rel)) {
    throw new Error(tr('wiki 路径不能是绝对路径', "Wiki path can't be absolute"));
  }
  for (const seg of rel.split(/[\\/]/)) {
    if (!seg || seg === '.' || seg === '..') throw new Error(tr('wiki 路径非法', 'Invalid wiki path'));
  }
}

async function canonicalRoot(root: string): Promise<string> {
  if (!root.trim()) throw new Error(tr('wiki 根目录未配置', "Wiki root folder isn't set"));
  try {
    return await fs.realpath(root);
  } catch (e) {
    throw new Error(tr(`读取 wiki 根目录失败: ${errText(e)}`, `Failed to read wiki root folder: ${errText(e)}`));
  }
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function within(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function present(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw new Error(tr(`读取文档状态失败: ${errText(e)}`, `Failed to read document status: ${errText(e)}`));
  }
}

/**
 * rel → 绝对路径，并保证落点确实在 root 之下（父目录 realpath 后比对，挡住软链外逃）。
 * requireMd 为真时只放行 .md。目标文件可以不存在，但父目录必须存在。
 */
export async function safeJoin(root: string, rel: string, requireMd: boolean): Promise<string> {
  checkRelShape(rel);
  if (requireMd && !rel.toLowerCase().endsWith('.md')) {
    throw new Error(tr('wiki 只支持 .md 文件', 'Wiki only supports .md files'));
  }
  const rootC = await canonicalRoot(root);
  const target = path.join(rootC, rel);
  let parentC: string;
  try {
    parentC = await fs.realpath(path.dirname(target));
  } catch (e) {
    throw new Error(tr(`目录不存在: ${errText(e)}`, `Folder not found: ${errText(e)}`));
  }
  if (!within(parentC, rootC)) throw new Error(tr('wiki 路径越界', 'Wiki path is outside the wiki folder'));
  const resolved = path.join(parentC, path.basename(target));
  if (await present(resolved)) {
    let selfC: string;
    try {
      selfC = await fs.realpath(resolved);
    } catch (e) {
      throw new Error(tr(`读取失败: ${errText(e)}`, `Failed to read: ${errText(e)}`));
    }
    if (!within(selfC, rootC)) throw new Error(tr('wiki 路径越界', 'Wiki path is outside the wiki folder'));
  }
  return resolved;
}

/** 只有主题有原生文件；对外仍以 .md 路径标识页面 */
function topicNativeRel(rel: string): string | null {
  if (!rel.startsWith('questions/') || !rel.toLowerCase().endsWith('.md')) return null;
  return `${rel.slice(0, -3)}.tiptap.json`;
}

async function topicNativePath(root: string, rel: string): Promise<string | null> {
  const native = topicNativeRel(rel);
  return native ? safeJoin(root, native, false) : null;
}

function validateTopicDocument(content: string): void {
  let value: any;
  try {
    value = JSON.parse(content);
  } catch (e) {
    throw new Error(tr(`主题原生文档 JSON 损坏: ${errText(e)}`, `Topic document JSON is corrupted: ${errText(e)}`));
  }
  if (
    value?.format !== 'reading-topic' ||
    value?.version !== 1 ||
    typeof value?.head !== 'string' ||
    value?.doc?.type !== 'doc' ||
    !Array.isArray(value?.doc?.content)
  ) {
    throw new Error(tr('主题原生文档格式无效', 'Invalid topic document format'));
  }
}

function isTopicDocument(content: string): boolean {
  try {
    return JSON.parse(content)?.format === 'reading-topic';
  } catch {
    return false;
  }
}

/** 临时文件与目标同目录，rename 只在整篇写完后替换，避免读到半份 JSON */
async function writeTopicDocument(target: string, content: string): Promise<void> {
  const temp = path.join(path.dirname(target), `.topic-write-${process.pid}-${randomUUID()}.tmp`);
  try {
    const handle = await fs.open(temp, 'wx');
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temp, target);
  } catch (e) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw new Error(tr(`保存主题原生文档失败: ${errText(e)}`, `Failed to save topic document: ${errText(e)}`));
  }
}

// ── git（尽力而为，失败只打日志）────────────────────────────────────────────

/**
 * 去掉外面带进来的 GIT_* 环境变量（GIT_DIR、GIT_INDEX_FILE…）：在 git 钩子里（比如 pre-push 跑测试）它们指着
 * 外层仓库，不去掉的话 wiki 的 init / add / commit 会改到那个仓库上（曾把仓库配置改成 core.bare=true）。
 */
export function gitEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
}

function runGit(root: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd: root, env: gitEnv() }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim() || `git ${args.join(' ')} failed`));
      else resolve(stdout.trim());
    });
  });
}

/** 同一个根的提交排队：两次写入几乎同时触发时，git 的 index.lock 会让后一次失败 */
const commitQueues = new Map<string, Promise<void>>();

/**
 * 提交一次当前工作区。无 .git 先 init；用户没配身份时用 -c 兜底。
 * 全程静默降级：没有可提交内容（空提交）也走这一条，不是错误。
 */
export function gitCommit(root: string, message: string): Promise<void> {
  const prev = commitQueues.get(root) ?? Promise.resolve();
  const next = prev.then(async () => {
    try {
      if (!(await present(path.join(root, '.git')))) await runGit(root, ['init']);
      await runGit(root, ['add', '-A']);
      await runGit(root, ['-c', 'user.name=wiki', '-c', 'user.email=wiki@local', 'commit', '-m', message]);
    } catch (e) {
      console.warn(`[wiki] git commit skipped: ${errText(e)}`);
    }
  });
  commitQueues.set(root, next);
  return next;
}

// ── 命令 ──────────────────────────────────────────────────────────────────

/** 幂等播种骨架：缺什么补什么，已存在的文件一个字节都不动。末尾提交一次 */
export async function wikiSeed(root: string, lang?: string | null): Promise<void> {
  const rootC = await canonicalRoot(root);
  const claude = path.join(rootC, 'CLAUDE.md');
  if (!(await present(claude))) {
    try {
      await fs.writeFile(claude, lang === 'en' ? SEED_CLAUDE_EN : SEED_CLAUDE);
    } catch (e) {
      throw new Error(tr(`写入 CLAUDE.md 失败: ${errText(e)}`, `Failed to write CLAUDE.md: ${errText(e)}`));
    }
  }
  for (const dir of SEED_DIRS) {
    const p = path.join(rootC, dir);
    try {
      await fs.mkdir(p, { recursive: true });
      // 空目录进不了 git，各放一枚 .gitkeep（列树时跳过）
      const keep = path.join(p, '.gitkeep');
      if (!(await present(keep))) await fs.writeFile(keep, '');
    } catch (e) {
      throw new Error(tr(`创建 ${dir} 失败: ${errText(e)}`, `Failed to create ${dir}: ${errText(e)}`));
    }
  }
  await gitCommit(rootC, 'wiki: 初始化知识库骨架'); // i18n-exception: git 提交信息是数据
}

/** 递归列出页面，主题 JSON 映射为 .md 并遮蔽同名迁移备份。隐藏项跳过；单个子目录读失败不打断整棵树 */
export async function wikiListTree(root: string): Promise<WikiEntry[]> {
  const rootC = await canonicalRoot(root);
  const out: WikiEntry[] = [];
  await walk(rootC, '', 0, out);
  return out;
}

async function mtime(p: string): Promise<number | null> {
  try {
    return Math.floor((await fs.stat(p)).mtimeMs);
  } catch {
    return null;
  }
}

async function walk(dir: string, prefix: string, depth: number, out: WikiEntry[]): Promise<void> {
  if (depth >= MAX_DEPTH) return;
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const name = entry.name;
    if (name.startsWith('.')) continue;
    const relPath = prefix ? `${prefix}/${name}` : name;
    const full = path.join(dir, name);
    if (entry.isDirectory()) {
      out.push({ relPath, name, isDir: true, mtimeMs: null });
      await walk(full, relPath, depth + 1, out);
    } else if (relPath.startsWith('questions/') && name.endsWith('.tiptap.json')) {
      out.push({
        relPath: `${relPath.slice(0, -'.tiptap.json'.length)}.md`,
        name: `${name.slice(0, -'.tiptap.json'.length)}.md`,
        isDir: false,
        mtimeMs: await mtime(full),
      });
    } else if (name.toLowerCase().endsWith('.md')) {
      if (topicNativeRel(relPath) && (await present(full.replace(/\.md$/i, '.tiptap.json')).catch(() => false))) continue;
      out.push({ relPath, name, isDir: false, mtimeMs: await mtime(full) });
    }
  }
}

export async function wikiReadFile(root: string, rel: string): Promise<string> {
  const p = await safeJoin(root, rel, true);
  const native = await topicNativePath(root, rel);
  try {
    if (native && (await present(native))) {
      const content = await fs.readFile(native, 'utf8');
      validateTopicDocument(content);
      return content;
    }
    return await fs.readFile(p, 'utf8');
  } catch (e) {
    if (e instanceof Error && /主题原生文档|Topic document|Invalid topic/.test(e.message)) throw e;
    throw new Error(tr(`读取 ${rel} 失败: ${errText(e)}`, `Failed to read ${rel}: ${errText(e)}`));
  }
}

/**
 * 写入，默认顺手提交一次。commit: false 只落盘不提交（编辑器自动保存用，提交由停笔后单独
 * 调 wikiCommit 触发）。
 */
export async function wikiWriteFile(root: string, rel: string, content: string, commit?: boolean | null): Promise<void> {
  const p = await safeJoin(root, rel, true);
  const native = await topicNativePath(root, rel);
  if (isTopicDocument(content)) {
    if (!native) throw new Error(tr('原生文档仅支持学习主题', 'Native documents are only supported for topics'));
    validateTopicDocument(content);
    await writeTopicDocument(native, content);
  } else {
    if (native && (await present(native))) {
      throw new Error(tr('主题已使用原生文档，不能写入 Markdown', "This topic uses a native document; Markdown can't be written to it"));
    }
    try {
      await fs.writeFile(p, content);
    } catch (e) {
      throw new Error(tr(`写入 ${rel} 失败: ${errText(e)}`, `Failed to write ${rel}: ${errText(e)}`));
    }
  }
  if (commit ?? true) await gitCommit(await canonicalRoot(root), `wiki: 更新 ${rel}`); // i18n-exception: git 提交信息
}

/** 单独提交一次工作区（git add -A 全量）。没有待提交内容时是空转 */
export async function wikiCommit(root: string, rel?: string | null, message?: string | null): Promise<void> {
  const rootC = await canonicalRoot(root);
  // i18n-exception: git 提交信息是数据
  const msg = message?.trim() ? message.trim() : rel ? `wiki: 更新 ${rel}` : 'wiki: 更新';
  await gitCommit(rootC, msg);
}

/** 建一个根下的一级子目录（幂等） */
export async function wikiEnsureDir(root: string, dir: string): Promise<void> {
  checkRelShape(dir);
  if (dir.includes('/') || dir.includes('\\')) {
    throw new Error(tr('只支持根下的一级目录', 'Only top-level folders under the root are supported'));
  }
  const rootC = await canonicalRoot(root);
  try {
    await fs.mkdir(path.join(rootC, dir), { recursive: true });
  } catch (e) {
    throw new Error(tr(`创建 ${dir} 失败: ${errText(e)}`, `Failed to create ${dir}: ${errText(e)}`));
  }
}

/** 新建页面：父目录须已存在，重名直接报错，不覆盖既有内容 */
export async function wikiCreateFile(root: string, rel: string, content: string): Promise<void> {
  const p = await safeJoin(root, rel, true);
  const native = await topicNativePath(root, rel);
  if ((await present(p)) || (native && (await present(native)))) {
    throw new Error(tr(`${rel} 已存在`, `${rel} already exists`));
  }
  if (isTopicDocument(content)) {
    if (!native) throw new Error(tr('原生文档仅支持学习主题', 'Native documents are only supported for topics'));
    validateTopicDocument(content);
    await writeTopicDocument(native, content);
  } else {
    try {
      await fs.writeFile(p, content, { flag: 'wx' });
    } catch (e) {
      throw new Error(tr(`新建 ${rel} 失败: ${errText(e)}`, `Failed to create ${rel}: ${errText(e)}`));
    }
  }
  await gitCommit(await canonicalRoot(root), `wiki: 新建 ${rel}`); // i18n-exception: git 提交信息
}

/** 删除逻辑页面与同名迁移备份；先删备份，失败时仍可读取原生文档 */
export async function wikiDeleteFile(root: string, rel: string): Promise<void> {
  const p = await safeJoin(root, rel, true);
  const native = await topicNativePath(root, rel);
  const hasLegacy = await present(p);
  const hasNative = native ? await present(native) : false;
  if (!hasLegacy && !hasNative) throw new Error(tr(`${rel} 不存在`, `${rel} doesn't exist`));
  try {
    if (hasLegacy) await fs.rm(p);
    if (hasNative && native) await fs.rm(native);
  } catch (e) {
    throw new Error(tr(`删除 ${rel} 失败: ${errText(e)}`, `Failed to delete ${rel}: ${errText(e)}`));
  }
  await gitCommit(await canonicalRoot(root), `wiki: 删除 ${rel}`); // i18n-exception: git 提交信息
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
};

/** 正文里的本地图片：读盘 → base64，界面拼成 data URL */
export async function wikiReadImage(root: string, rel: string): Promise<WikiImageData> {
  const ext = path.extname(rel).slice(1).toLowerCase();
  const mime = IMAGE_MIME[ext];
  if (!mime) throw new Error(tr(`不支持的图片格式: ${rel}`, `Unsupported image format: ${rel}`));
  const p = await safeJoin(root, rel, false);
  let stat;
  try {
    stat = await fs.stat(p);
  } catch (e) {
    throw new Error(tr(`读取 ${rel} 失败: ${errText(e)}`, `Failed to read ${rel}: ${errText(e)}`));
  }
  if (!stat.isFile()) throw new Error(tr(`${rel} 不是文件`, `${rel} is not a file`));
  if (stat.size > IMAGE_MAX_BYTES) throw new Error(tr(`图片超过 10MB: ${rel}`, `Image exceeds 10 MB: ${rel}`));
  const bytes = await fs.readFile(p);
  return { mime, data: bytes.toString('base64') };
}

// ── 我的组件（.reading/components/）────────────────────────────────────────

export {
  COMPONENTS_DIR,
  COMPONENTS_TRASH_DIR,
  deleteComponent,
  listComponents,
  restoreComponent,
  saveComponent,
  type SaveComponentInput,
  type StoredComponent,
} from './components.js';
