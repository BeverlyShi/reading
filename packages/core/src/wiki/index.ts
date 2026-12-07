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
import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants, createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tr } from '../uiLang.js';
import { freshClaudeMd } from './claudeMd.js';
import { SEED_CLAUDE_LEGACY, SEED_CLAUDE_LEGACY_EN } from './seed.js';
import { noteSelfWrite } from './watch.js';
import { parseTopicDataRel } from '../wikiModuleSpec.js';
import { isTreeOrderRel } from '../topicTreeOrder.js';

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

/** 老布局的骨架目录：只给还在老布局上的根补播（自愈缺掉的 questions/ 等） */
const LEGACY_SEED_DIRS = ['questions', 'sources', 'excerpts', 'concepts', 'entities'];

/** 主题即文件夹：未归类的原文与页面落在根下这个文件夹，新根只播它 */
// i18n-exception: wiki 里的文件夹名（落盘数据）
export const INBOX_DIR = '待整理';

/** 新布局的骨架目录 */
const SEED_DIRS = [INBOX_DIR];

/**
 * 播种用哪套骨架：'v2' = 主题即文件夹，'legacy' = 老目录。
 * 不指定时看盘：根下已有任何一个老骨架目录（或 `输出/`）就按老布局补，否则是新根、按新布局播。
 */
export type WikiSeedLayout = 'v2' | 'legacy';

async function detectSeedLayout(rootC: string): Promise<WikiSeedLayout> {
  for (const dir of [...LEGACY_SEED_DIRS, '输出']) { // i18n-exception: wiki 里的文件夹名（落盘数据）
    if (await present(path.join(rootC, dir))) return 'legacy';
  }
  return 'v2';
}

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

/** 主题即文件夹：主题本身是文件夹里的这个逻辑页（磁盘上是 TOPIC_NATIVE_FILE） */
// i18n-exception: wiki 里的文件名（落盘数据）
export const TOPIC_FILE = '主题.md';
// i18n-exception: wiki 里的文件名（落盘数据）
const TOPIC_NATIVE_FILE = '主题.tiptap.json';
/** 老目录：只有 questions/ 下是主题，其余老目录里叫「主题.md」的只是普通页面 */
// i18n-exception: wiki 里的文件夹名（落盘数据）
const LEGACY_PAGE_DIRS = ['sources', 'excerpts', 'concepts', 'entities', '输出'];

/**
 * 只有主题有原生文件；对外仍以 .md 路径标识页面。两种主题：
 *   · 老布局 `questions/<题>.md` → `questions/<题>.tiptap.json`；
 *   · 新布局（主题即文件夹）文件夹里的 `主题.md` → 同目录 `主题.tiptap.json`（根目录与老目录里的不算）。
 */
export function topicNativeRel(rel: string): string | null {
  if (!rel.toLowerCase().endsWith('.md')) return null;
  if (rel.startsWith('questions/')) return `${rel.slice(0, -3)}.tiptap.json`;
  const segs = rel.split('/');
  if (segs.length < 2 || segs[segs.length - 1] !== TOPIC_FILE || LEGACY_PAGE_DIRS.includes(segs[0])) return null;
  return [...segs.slice(0, -1), TOPIC_NATIVE_FILE].join('/');
}

async function topicNativePath(root: string, rel: string): Promise<string | null> {
  const native = topicNativeRel(rel);
  return native ? safeJoin(root, native, false) : null;
}

/** 写一页之前登记自写（文件监听据此丢掉 app 自己的事件，见 watch.ts）：逻辑 .md 与主题的原生 JSON 都登记 */
function noteSelfWrites(p: string, native: string | null): void {
  noteSelfWrite(p);
  if (native) noteSelfWrite(native);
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

/**
 * 原子写：写同目录的隐藏临时文件（`.` 开头，文件监听、列树、索引都不看，见 watch.ts 的 isIgnoredWikiRel）、
 * fsync、再改名盖过去。写到一半出错（磁盘满、进程被杀）原文件一个字节都不动，读的人只会看到旧版或新版整篇。
 * 出错时删掉临时文件、原样抛出（调用方包成自己的文案）。
 */
export async function atomicWriteFile(target: string, content: string, tempPrefix = '.page-write'): Promise<void> {
  const temp = path.join(path.dirname(target), `${tempPrefix}-${process.pid}-${randomUUID()}.tmp`);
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
    throw e;
  }
}

/** 主题原生文档同样原子写，避免读到半份 JSON */
async function writeTopicDocument(target: string, content: string): Promise<void> {
  try {
    await atomicWriteFile(target, content, '.topic-write');
  } catch (e) {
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
    // 先补 .gitignore：原文二进制不能被这次 add -A 收进历史；补不上不拦提交
    await ensureGitignoreAt(root).catch(() => {});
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

/** 等所有根上排着 / 正在跑的 git 提交都结束（等的期间又排进来的也等）。关服务前、测试收尾用 */
export async function gitCommitsIdle(): Promise<void> {
  for (;;) {
    const pending = [...commitQueues.values()];
    await Promise.allSettled(pending);
    const now = [...commitQueues.values()];
    if (now.length === pending.length && now.every((p, i) => p === pending[i])) return;
  }
}

// ── 命令 ──────────────────────────────────────────────────────────────────

/**
 * 幂等播种骨架：缺什么补什么，已存在的文件一个字节都不动。末尾提交一次。
 * layout 见 WikiSeedLayout：老布局的根照旧补老目录与老版规范，新根只建 `待整理/` 与 `.gitignore`。
 */
export async function wikiSeed(root: string, lang?: string | null, layout?: WikiSeedLayout | null): Promise<void> {
  const rootC = await canonicalRoot(root);
  const legacy = (layout ?? (await detectSeedLayout(rootC))) === 'legacy';
  const claude = path.join(rootC, 'CLAUDE.md');
  if (!(await present(claude))) {
    noteSelfWrite(claude);
    try {
      // 新布局：分区的新格式（维护区是规范真源，见 claudeMd.ts）；老布局照旧写老版（迁新布局时要逐字比对）
      const text = legacy ? (lang === 'en' ? SEED_CLAUDE_LEGACY_EN : SEED_CLAUDE_LEGACY) : freshClaudeMd(lang === 'en' ? 'en' : 'zh');
      await fs.writeFile(claude, text);
    } catch (e) {
      throw new Error(tr(`写入 CLAUDE.md 失败: ${errText(e)}`, `Failed to write CLAUDE.md: ${errText(e)}`));
    }
  }
  if (!legacy) await ensureGitignoreAt(rootC).catch(() => {});
  for (const dir of legacy ? LEGACY_SEED_DIRS : SEED_DIRS) {
    const p = path.join(rootC, dir);
    noteSelfWrite(p);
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
    } else if (name.endsWith('.tiptap.json') && topicNativeRel(`${relPath.slice(0, -'.tiptap.json'.length)}.md`) === relPath) {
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
  // .md 之外能按文本读写的只有两种：主题共享数据（`<主题>/.data/<名>.json`）与左栏顺序文件（`<主题>/.tree-order.json`）
  const data = !!parseTopicDataRel(rel) || isTreeOrderRel(rel);
  const p = await safeJoin(root, rel, !data);
  const native = data ? null : await topicNativePath(root, rel);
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
  const data = !!parseTopicDataRel(rel) || isTreeOrderRel(rel);
  const p = await safeJoin(root, rel, !data);
  const native = data ? null : await topicNativePath(root, rel);
  noteSelfWrites(p, native);
  if (!data && isTopicDocument(content)) {
    if (!native) throw new Error(tr('原生文档仅支持学习主题', 'Native documents are only supported for topics'));
    validateTopicDocument(content);
    await writeTopicDocument(native, content);
  } else {
    if (native && (await present(native))) {
      throw new Error(tr('主题已使用原生文档，不能写入 Markdown', "This topic uses a native document; Markdown can't be written to it"));
    }
    try {
      await atomicWriteFile(p, content);
    } catch (e) {
      throw new Error(tr(`写入 ${rel} 失败: ${errText(e)}`, `Failed to write ${rel}: ${errText(e)}`));
    }
  }
  if (commit ?? true) await gitCommit(await canonicalRoot(root), `wiki: 更新 ${rel}`); // i18n-exception: git 提交信息
}

/**
 * 改写之前打一个回滚点（任务 A2，内容迁移器每轮开始前调）：把工作区现状提交一次，再在 HEAD 上打轻量标签。
 * 标签名已被占（上次那轮没跑完、这次重跑）且指的就是当前 HEAD 时直接沿用；指的是别的提交就加 `-2`、`-3`……，
 * 最早那个回滚点不覆盖。返回打上（或沿用）的标签名。
 *
 * 与 gitCommit 不同：这里任何一步失败都抛错——没有回滚点就不该去改写用户的文件。
 */
export async function wikiSnapshotTag(root: string, tag: string, message: string): Promise<string> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag)) throw new Error(`标签名不合法：${tag}`);
  const rootC = await canonicalRoot(root);
  const prev = commitQueues.get(rootC) ?? Promise.resolve();
  const next = prev.then(async () => {
    await ensureGitignoreAt(rootC).catch(() => {});
    if (!(await present(path.join(rootC, '.git')))) await runGit(rootC, ['init']);
    await runGit(rootC, ['add', '-A']);
    const dirty = await runGit(rootC, ['status', '--porcelain']);
    const hasHead = await runGit(rootC, ['rev-parse', '--verify', '-q', 'HEAD']).then(() => true, () => false);
    if (dirty || !hasHead) {
      await runGit(rootC, ['-c', 'user.name=wiki', '-c', 'user.email=wiki@local', 'commit', '--allow-empty', '-m', message]);
    }
    const head = await runGit(rootC, ['rev-parse', 'HEAD']);
    for (let n = 1; ; n++) {
      const name = n === 1 ? tag : `${tag}-${n}`;
      const at = await runGit(rootC, ['rev-parse', '--verify', '-q', `refs/tags/${name}^{commit}`]).catch(() => null);
      if (at === head) return name;
      if (at === null) {
        await runGit(rootC, ['tag', name, head]);
        return name;
      }
    }
  });
  // 后面排队的提交不因这里失败而断
  commitQueues.set(rootC, next.then(() => {}, () => {}));
  return next;
}

/**
 * 把工作区现状提交一次（有改动才提交），返回提交后的 HEAD（架构 v2 · W3 助手每轮检查点的基线与收尾）。
 * 没有仓库先 init；任何一步失败返回 null（没有基线就不给撤销，不拦助手干活）。和其他提交排同一条队
 */
export async function wikiCommitHead(root: string, message: string): Promise<string | null> {
  const rootC = await canonicalRoot(root);
  const prev = commitQueues.get(rootC) ?? Promise.resolve();
  const next = prev.then(async () => {
    try {
      await ensureGitignoreAt(rootC).catch(() => {});
      if (!(await present(path.join(rootC, '.git')))) await runGit(rootC, ['init']);
      await runGit(rootC, ['add', '-A']);
      const dirty = await runGit(rootC, ['status', '--porcelain']);
      const hasHead = await runGit(rootC, ['rev-parse', '--verify', '-q', 'HEAD']).then(() => true, () => false);
      if (dirty || !hasHead) {
        await runGit(rootC, ['-c', 'user.name=wiki', '-c', 'user.email=wiki@local', 'commit', '--allow-empty', '-m', message]);
      }
      return await runGit(rootC, ['rev-parse', 'HEAD']);
    } catch (e) {
      console.warn(`[wiki] git checkpoint skipped: ${errText(e)}`);
      return null;
    }
  });
  commitQueues.set(rootC, next.then(() => {}, () => {}));
  return next;
}

/** 某个提交里一个文件的原样字节；那时不在（或不在历史里）返回 null */
export async function wikiGitShow(root: string, rev: string, rel: string): Promise<Buffer | null> {
  checkRelShape(rel);
  const rootC = await canonicalRoot(root);
  return new Promise(resolve => {
    execFile('git', ['cat-file', 'blob', `${rev}:${rel}`], { cwd: rootC, env: gitEnv(), encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 }, (err, stdout) => {
      resolve(err ? null : (stdout as Buffer));
    });
  });
}

/** 某个提交里 rel（文件或文件夹）下的全部文件 rel；不在返回空 */
export async function wikiGitListFiles(root: string, rev: string, rel: string): Promise<string[]> {
  checkRelShape(rel);
  const rootC = await canonicalRoot(root);
  const out = await runGit(rootC, ['ls-tree', '-r', '--name-only', '-z', rev, '--', rel]).catch(() => '');
  return out.split('\0').filter(Boolean);
}

/** rel 是不是被 .gitignore 排除（原文二进制不进历史：删了从 git 找不回） */
export async function wikiGitIgnored(root: string, rel: string): Promise<boolean> {
  checkRelShape(rel);
  const rootC = await canonicalRoot(root);
  return runGit(rootC, ['check-ignore', '-q', '--', rel]).then(() => true, () => false);
}

/** 单独提交一次工作区（git add -A 全量）。没有待提交内容时是空转 */
export async function wikiCommit(root: string, rel?: string | null, message?: string | null): Promise<void> {
  const rootC = await canonicalRoot(root);
  // i18n-exception: git 提交信息是数据
  const msg = message?.trim() ? message.trim() : rel ? `wiki: 更新 ${rel}` : 'wiki: 更新';
  await gitCommit(rootC, msg);
}

/**
 * 建一个目录（幂等，可以多级：主题即文件夹要建主题文件夹、资料子文件夹）。逐段校验不出根（同 wikiMove）。
 * keep 为真时目录里放一枚 `.gitkeep`：空目录进不了 git，换台机器 clone 回来这个文件夹就没了（列树跳过隐藏文件）。
 */
export async function wikiEnsureDir(root: string, dir: string, keep?: boolean | null): Promise<void> {
  checkRelShape(dir);
  const rootC = await canonicalRoot(root);
  // 自写登记（动手前后各一次）：app 建的文件夹不能被监听当成外部新建的主题（会多补一行 DB 记录）。
  // 只登记文件夹本身、不登记前缀：之后别人往里放的文件照常处理
  const dirAbs = path.join(rootC, ...dir.split('/'));
  noteSelfWrite(dirAbs);
  // ensureParentDir 建的是「rel 的父目录」：拼一个占位的末段，dir 本身就被逐段建出来
  await ensureParentDir(rootC, `${dir}/.keep`);
  noteSelfWrite(dirAbs);
  if (keep) {
    const file = await safeJoin(root, `${dir}/.gitkeep`, false);
    noteSelfWrite(file);
    if (!(await present(file))) {
      try {
        await fs.writeFile(file, '');
      } catch (e) {
        throw new Error(tr(`创建 ${dir} 失败: ${errText(e)}`, `Failed to create ${dir}: ${errText(e)}`));
      }
    }
  }
}

/**
 * 删一个文件夹。recursive 为真时连里面的一切（页面、原文二进制、子文件夹）一起删（删除主题用）；
 * 为假时只删空文件夹（只剩 `.gitkeep` 也算空，迁移收尾清老目录用），不空就不动、返回 false。
 * 不提交 git：调用方收尾统一提交。根本身、软链、普通文件一律拒绝。
 */
export async function wikiRemoveDir(root: string, dir: string, recursive?: boolean | null): Promise<boolean> {
  checkRelShape(dir);
  const target = await safeJoin(root, dir, false);
  let stat;
  try {
    stat = await fs.lstat(target);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw new Error(tr(`读取 ${dir} 失败: ${errText(e)}`, `Failed to read ${dir}: ${errText(e)}`));
  }
  if (!stat.isDirectory()) throw new Error(tr(`${dir} 不是文件夹`, `${dir} is not a folder`));
  if (!recursive) {
    const names = await fs.readdir(target);
    if (names.some(name => name !== '.gitkeep' && name !== '.DS_Store')) return false;
  }
  noteSelfWrite(target, { prefix: true });
  try {
    await fs.rm(target, { recursive: true, force: true });
  } catch (e) {
    throw new Error(tr(`删除 ${dir} 失败: ${errText(e)}`, `Failed to delete ${dir}: ${errText(e)}`));
  }
  return true;
}

/** 新建页面：父目录须已存在，重名直接报错，不覆盖既有内容 */
/** opts.background：git 提交在后台排队、不等它（新建页面要立刻打开，提交慢时不让界面干等） */
export async function wikiCreateFile(root: string, rel: string, content: string, opts: { background?: boolean } = {}): Promise<void> {
  const p = await safeJoin(root, rel, true);
  const native = await topicNativePath(root, rel);
  if ((await present(p)) || (native && (await present(native)))) {
    throw new Error(tr(`${rel} 已存在`, `${rel} already exists`));
  }
  noteSelfWrites(p, native);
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
  const commit = gitCommit(await canonicalRoot(root), `wiki: 新建 ${rel}`); // i18n-exception: git 提交信息
  if (!opts.background) await commit;
}

/** 删除逻辑页面与同名迁移备份；先删备份，失败时仍可读取原生文档 */
export async function wikiDeleteFile(root: string, rel: string): Promise<void> {
  const p = await safeJoin(root, rel, true);
  const native = await topicNativePath(root, rel);
  const hasLegacy = await present(p);
  const hasNative = native ? await present(native) : false;
  if (!hasLegacy && !hasNative) throw new Error(tr(`${rel} 不存在`, `${rel} doesn't exist`));
  noteSelfWrites(p, native);
  try {
    if (hasLegacy) await fs.rm(p);
    if (hasNative && native) await fs.rm(native);
  } catch (e) {
    throw new Error(tr(`删除 ${rel} 失败: ${errText(e)}`, `Failed to delete ${rel}: ${errText(e)}`));
  }
  await gitCommit(await canonicalRoot(root), `wiki: 删除 ${rel}`); // i18n-exception: git 提交信息
}

/** 删一个原文文件（PDF、图片等任何格式）：wikiDeleteFile 只认 .md。提交 git；文件夹不归它删 */
export async function wikiDeleteSourceFile(root: string, rel: string): Promise<void> {
  const p = await safeJoin(root, rel, false);
  noteSelfWrite(p);
  try {
    await fs.rm(p);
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

// ── 挪动、复制进来、.gitignore（主题即文件夹）──────────────────────────────

/**
 * 逐段补齐 rel 的父目录：已存在的段 realpath 后必须仍在根下且是目录（挡住软链外逃），不存在的才建。
 * rel 的形状已由调用方校验过（不含 ..）。
 */
async function ensureParentDir(rootC: string, rel: string): Promise<void> {
  let cur = rootC;
  for (const seg of rel.split(/[\\/]/).slice(0, -1)) {
    cur = path.join(cur, seg);
    if (await present(cur)) {
      const real = await fs.realpath(cur);
      if (!within(real, rootC)) throw new Error(tr('wiki 路径越界', 'Wiki path is outside the wiki folder'));
      if (!(await fs.stat(real)).isDirectory()) throw new Error(tr(`${seg} 不是文件夹`, `${seg} is not a folder`));
    } else {
      noteSelfWrite(cur);
      try {
        await fs.mkdir(cur);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') {
          throw new Error(tr(`创建 ${seg} 失败: ${errText(e)}`, `Failed to create ${seg}: ${errText(e)}`));
        }
      }
    }
  }
}

/** 两个路径是不是同一个文件（不分大小写的盘上只改大小写时，目标「已存在」的其实就是自己） */
async function sameFile(a: string, b: string): Promise<boolean> {
  try {
    const [sa, sb] = await Promise.all([fs.stat(a), fs.stat(b)]);
    return sa.dev === sb.dev && sa.ino === sb.ino;
  } catch {
    return false;
  }
}

/** 一次 rename：目标已存在就报错，绝不覆盖 */
async function moveOne(rootC: string, root: string, fromRel: string, toRel: string): Promise<void> {
  const src = await safeJoin(root, fromRel, false);
  if (!(await present(src))) throw new Error(tr(`${fromRel} 不存在`, `${fromRel} doesn't exist`));
  await ensureParentDir(rootC, toRel);
  const dst = await safeJoin(root, toRel, false);
  if ((await present(dst)) && !(await sameFile(src, dst))) {
    throw new Error(tr(`${toRel} 已存在`, `${toRel} already exists`));
  }
  noteSelfWrite(src, { prefix: true });
  noteSelfWrite(dst, { prefix: true });
  try {
    await fs.rename(src, dst);
  } catch (e) {
    throw new Error(tr(`移动 ${fromRel} 失败: ${errText(e)}`, `Failed to move ${fromRel}: ${errText(e)}`));
  }
}

/**
 * 把 wiki 里的一个文件或文件夹挪到另一个 rel（同盘 rename）。目标父目录不存在就建；目标已存在报错、不覆盖。
 * 主题原生文件：挪 `X/主题.md`（或老布局 `questions/<题>.md`）这个逻辑 rel 时实际挪的是原生 JSON，
 * 同名 Markdown 备份在的话一并挪走（留在原地会在列树时冒成一个老主题）。
 * 不提交 git：一次挪动往往牵连多处改写，由调用方（relocate）收尾统一提交。
 */
export async function wikiMove(root: string, from: string, to: string): Promise<void> {
  checkRelShape(from);
  checkRelShape(to);
  if (from === to) return;
  const norm = (rel: string) => rel.split(/[\\/]/).join('/');
  if (norm(to).startsWith(`${norm(from)}/`)) {
    throw new Error(tr('不能把文件夹挪进它自己里面', "Can't move a folder into itself"));
  }
  const rootC = await canonicalRoot(root);
  const nativeFrom = topicNativeRel(from);
  if (nativeFrom && (await present(await safeJoin(root, nativeFrom, false)))) {
    const nativeTo = topicNativeRel(to);
    if (!nativeTo) throw new Error(tr('主题只能挪到主题的位置', 'A topic can only be moved to a topic location'));
    await moveOne(rootC, root, nativeFrom, nativeTo);
    // 备份是次要的：原生文件已挪好，备份挪不动（目标已有同名文件等）就留在原地，不回滚
    if (await present(await safeJoin(root, from, false))) {
      await moveOne(rootC, root, from, to).catch(e => console.warn(`[wiki] topic backup not moved: ${errText(e)}`));
    }
    return;
  }
  await moveOne(rootC, root, from, to);
}

/** `.gitignore` 里由 app 维护的部分：原文二进制（PDF / EPUB / 音视频 / 图片）不进 git */
const GITIGNORE_EXTS = ['pdf', 'epub', 'mobi', 'm4a', 'mp3', 'wav', 'mp4', 'mov', 'webm', 'jpg', 'jpeg', 'png', 'heic', 'gif', 'webp'];
// i18n-exception: 写进用户 wiki 的 .gitignore 注释（落盘数据）
const GITIGNORE_COMMENT = '# 以下由深读 app 维护：原文二进制（PDF、EPUB、音视频、图片）不进 git。扩展名写成 [Pp][Dd][Ff] 形式，大小写都排除（不依赖 core.ignorecase）';

/** `pdf` → `*.[Pp][Dd][Ff]`：git 的忽略规则默认分大小写，逐字母写成字符类才能连 `.PDF` 一起排掉 */
function caseInsensitiveGlob(ext: string): string {
  return `*.${[...ext].map(ch => (/[a-z]/.test(ch) ? `[${ch.toUpperCase()}${ch}]` : ch)).join('')}`;
}

export const GITIGNORE_PATTERNS = GITIGNORE_EXTS.map(caseInsensitiveGlob);

/** 图片只在主题文件夹与 `待整理/` 里算原文（照片集）；wiki 根 `assets/` 下的正文插图照常进 git */
const GITIGNORE_IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic'];
// i18n-exception: 写进用户 wiki 的 .gitignore 注释（落盘数据）
const GITIGNORE_ASSETS_COMMENT = '# 以下由深读 app 维护：根下 assets/ 里的正文插图照常进 git';

/** 反向规则：必须排在上面那批忽略规则之后才生效（git 按行序，后写的赢） */
export const GITIGNORE_ASSET_PATTERNS = GITIGNORE_IMAGE_EXTS.map(ext => `!/assets/**/${caseInsensitiveGlob(ext)}`);

// i18n-exception: 写进用户 wiki 的 .gitignore 注释（落盘数据）
const GITIGNORE_TEXTS_COMMENT = '# 以下由深读 app 维护：PDF、EPUB、转写稿的文字版是从原文生成的，不进 git';

/** 文字版目录（见 bookTexts.ts）：派生数据，不进版本历史 */
export const GITIGNORE_TEXTS_PATTERNS = ['.reading/texts/'];

// i18n-exception: 写进用户 wiki 的 .gitignore 注释（落盘数据）
const GITIGNORE_TEMP_COMMENT = '# 以下由深读 app 维护：原子写的临时文件，写完即改名，不进 git';

/** 原子写的临时文件（`.page-write-*.tmp`、`.topic-write-*.tmp`）：停笔提交的 git add -A 撞上写到一半的也不收 */
export const GITIGNORE_TEMP_PATTERNS = ['.*.tmp'];

/** 一段由 app 维护的规则：已有的行不重复写，缺的连同注释（注释也缺时）追加 */
function missingSection(have: Set<string>, comment: string, patterns: string[]): string[] {
  const missing = patterns.filter(line => !have.has(line));
  if (missing.length === 0) return [];
  return [...(have.has(comment) ? [] : [comment]), ...missing];
}

async function ensureGitignoreAt(rootC: string): Promise<boolean> {
  const file = path.join(rootC, '.gitignore');
  let existing = '';
  try {
    existing = await fs.readFile(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const have = new Set(existing.split(/\r?\n/).map(line => line.trim()));
  // 老版本只写了第一段：再调一次只在末尾补上 assets 的反向规则，顺序天然在忽略规则之后
  const lines = [
    ...missingSection(have, GITIGNORE_COMMENT, GITIGNORE_PATTERNS),
    ...missingSection(have, GITIGNORE_ASSETS_COMMENT, GITIGNORE_ASSET_PATTERNS),
    ...missingSection(have, GITIGNORE_TEXTS_COMMENT, GITIGNORE_TEXTS_PATTERNS),
    ...missingSection(have, GITIGNORE_TEMP_COMMENT, GITIGNORE_TEMP_PATTERNS),
  ];
  if (lines.length === 0) return false;
  const lead = existing === '' ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
  await fs.writeFile(file, `${existing}${lead}${lines.join('\n')}\n`);
  return true;
}

/**
 * 幂等写 / 补 wiki 根的 `.gitignore`：用户已有的内容原样保留，只在末尾追加缺的规则（带一行注释说明由 app 维护）。
 * 返回这次有没有改动。
 */
export async function wikiEnsureGitignore(root: string): Promise<boolean> {
  const rootC = await canonicalRoot(root);
  try {
    return await ensureGitignoreAt(rootC);
  } catch (e) {
    throw new Error(tr(`写入 .gitignore 失败: ${errText(e)}`, `Failed to write .gitignore: ${errText(e)}`));
  }
}

async function sha1Of(file: string): Promise<string> {
  const hash = createHash('sha1');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

/** 同名时往后试几个序号：再多就是盘上出了怪事 */
const COPY_NAME_TRIES = 1000;

/**
 * 把 wiki 外的一个文件复制进 wiki 的 destRel（导入本地原文用；原件不动）。目标父目录不存在就建；
 * 同名不覆盖，依次改成「名字 2.扩展名」「名字 3.扩展名」……返回最终落定的 rel 与文件内容的 sha1。
 */
export async function wikiCopyIn(root: string, srcAbsPath: string, destRel: string): Promise<{ rel: string; sha1: string }> {
  checkRelShape(destRel);
  if (!path.isAbsolute(srcAbsPath)) throw new Error(tr('源文件必须是绝对路径', 'Source file must be an absolute path'));
  let stat;
  try {
    stat = await fs.stat(srcAbsPath);
  } catch (e) {
    throw new Error(tr(`读取源文件失败: ${errText(e)}`, `Failed to read source file: ${errText(e)}`));
  }
  if (!stat.isFile()) throw new Error(tr('源路径不是文件', 'Source path is not a file'));
  const rootC = await canonicalRoot(root);
  await ensureParentDir(rootC, destRel);
  const segs = destRel.split(/[\\/]/);
  const file = segs.pop()!;
  const ext = path.extname(file);
  const base = ext ? file.slice(0, -ext.length) : file;
  for (let n = 1; n <= COPY_NAME_TRIES; n++) {
    const rel = [...segs, n === 1 ? file : `${base} ${n}${ext}`].join('/');
    const dst = await safeJoin(root, rel, false);
    noteSelfWrite(dst);
    try {
      await fs.copyFile(srcAbsPath, dst, fsConstants.COPYFILE_EXCL);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw new Error(tr(`复制 ${file} 失败: ${errText(e)}`, `Failed to copy ${file}: ${errText(e)}`));
    }
    // 大文件复制得久：复制完从现在起再算一次，别让开头那次登记先过期
    noteSelfWrite(dst);
    return { rel, sha1: await sha1Of(dst) };
  }
  throw new Error(tr(`${file} 的同名文件太多`, `Too many files named ${file}`));
}

/** 一个 rel 在盘上的样子（文件监听认新增 / 删除 / 挪动用）；不存在 kind 为 null */
export interface WikiPathStat {
  rel: string;
  kind: 'file' | 'dir' | null;
  size: number | null;
  mtimeMs: number | null;
}

/**
 * 一批 rel 现在在不在、是文件还是文件夹（原文二进制不在 wikiListTree 里，只能逐个看）。
 * 不跟软链（软链按文件算），形状不对的 rel 当不存在。
 */
export async function wikiStatPaths(root: string, rels: string[]): Promise<WikiPathStat[]> {
  const rootC = await canonicalRoot(root);
  return Promise.all(rels.map(async (rel): Promise<WikiPathStat> => {
    try {
      checkRelShape(rel);
      const stat = await fs.lstat(path.join(rootC, rel));
      return {
        rel,
        kind: stat.isDirectory() ? 'dir' : 'file',
        size: stat.isDirectory() ? null : stat.size,
        mtimeMs: Math.floor(stat.mtimeMs),
      };
    } catch {
      return { rel, kind: null, size: null, mtimeMs: null };
    }
  }));
}

/**
 * 一个文件夹底下的全部文件（任意扩展名、任意深度，隐藏项跳过），rel 正斜杠。
 * 文件监听用：整个文件夹从 wiki 外挪进来时只报文件夹本身，里面有哪些原文得自己看。
 */
export async function wikiListFiles(root: string, dir: string): Promise<string[]> {
  checkRelShape(dir);
  const base = await safeJoin(root, dir, false);
  const out: string[] = [];
  const visit = async (abs: string, prefix: string, depth: number): Promise<void> => {
    if (depth >= MAX_DEPTH) return;
    let entries;
    try {
      entries = await fs.readdir(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const rel = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) await visit(path.join(abs, entry.name), rel, depth + 1);
      else if (entry.isFile()) out.push(rel);
    }
  };
  await visit(base, dir.split(/[\\/]/).join('/'), 0);
  return out;
}

/**
 * 目录里的一项（wikiListDir 的出参）：rel 相对 wiki 根、正斜杠。
 * 文件的 size 是字节数；文件夹的 size 是它里面有几项（跳过的隐藏项、锁文件不算）。
 */
export interface WikiDirEntry {
  rel: string;
  isDir: boolean;
  size: number | null;
  mtimeMs: number | null;
}

/** 列目录时跳过的：点开头的隐藏项（含 .git、.DS_Store）与 Office 的 `~$` 锁文件 */
function skippedName(name: string): boolean {
  return name.startsWith('.') || name.startsWith('~$');
}

/**
 * 一个目录里的全部文件与文件夹（任意扩展名，不只 .md）。dirRel 为空串 = wiki 根。
 * 主题的原生文件照列树的口径报成 `主题.md`；recursive 为真时子文件夹里的也平铺列出（深度上限同列树）。
 * 目录不存在、不是文件夹、或越出 wiki 根都抛错。不跟软链（软链按文件算）。
 */
export async function wikiListDir(
  root: string,
  dirRel: string,
  opts: { recursive?: boolean | null } = {},
): Promise<WikiDirEntry[]> {
  const rel = dirRel.split(/[\\/]/).filter(Boolean).join('/');
  const base = rel ? await safeJoin(root, rel, false) : await canonicalRoot(root);
  let baseStat;
  try {
    baseStat = await fs.stat(base);
  } catch (e) {
    throw new Error(tr(`目录不存在: ${errText(e)}`, `Folder not found: ${errText(e)}`));
  }
  if (!baseStat.isDirectory()) throw new Error(tr(`不是文件夹: ${rel}`, `Not a folder: ${rel}`));

  const out: WikiDirEntry[] = [];
  const visit = async (abs: string, prefix: string, depth: number): Promise<number> => {
    let entries;
    try {
      entries = await fs.readdir(abs, { withFileTypes: true });
    } catch {
      return 0;
    }
    const names = new Set(entries.map(entry => entry.name));
    let count = 0;
    for (const entry of entries) {
      const name = entry.name;
      if (skippedName(name)) continue;
      const childRel = prefix ? `${prefix}/${name}` : name;
      const full = path.join(abs, name);
      let stat;
      try {
        stat = await fs.lstat(full);
      } catch {
        continue;
      }
      if (stat.isDirectory()) {
        count += 1;
        const at = out.length;
        out.push({ rel: childRel, isDir: true, size: null, mtimeMs: Math.floor(stat.mtimeMs) });
        const inner = opts.recursive && depth + 1 < MAX_DEPTH
          ? await visit(full, childRel, depth + 1)
          : await countVisible(full);
        out[at].size = inner;
        continue;
      }
      const nativeAsMd = name.endsWith('.tiptap.json')
        ? `${childRel.slice(0, -'.tiptap.json'.length)}.md`
        : null;
      if (nativeAsMd && topicNativeRel(nativeAsMd) === childRel) {
        count += 1;
        out.push({ rel: nativeAsMd, isDir: false, size: stat.size, mtimeMs: Math.floor(stat.mtimeMs) });
        continue;
      }
      // 主题原生文件旁边的同名 .md 是迁移备份，同列树一样遮掉
      if (topicNativeRel(childRel) && names.has(name.replace(/\.md$/i, '.tiptap.json'))) continue;
      count += 1;
      out.push({ rel: childRel, isDir: false, size: stat.size, mtimeMs: Math.floor(stat.mtimeMs) });
    }
    return count;
  };
  await visit(base, rel, 0);
  return out;
}

/** 一个文件夹里有几项（同 wikiListDir 的跳过规则） */
async function countVisible(abs: string): Promise<number> {
  try {
    return (await fs.readdir(abs)).filter(name => !skippedName(name)).length;
  } catch {
    return 0;
  }
}

/** 文件监听要的根：realpath 过的（自写登记表按它记路径） */
export async function wikiCanonicalRoot(root: string): Promise<string> {
  return canonicalRoot(root);
}

// ── 文件监听（watch.ts）────────────────────────────────────────────────────

export {
  isIgnoredWikiRel,
  isSelfWrite,
  noteSelfWrite,
  SELF_WRITE_TTL_MS,
  serviceWriteRels,
  startWikiWatch,
  WATCH_DEBOUNCE_MS,
  type WikiWatchHandle,
  type WikiWatchOptions,
} from './watch.js';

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

// ── 文字版（.reading/texts/）───────────────────────────────────────────────

export {
  BOOK_TEXTS_DIR,
  bookTextPath,
  bookTextRel,
  hasBookText,
  listBookTextIds,
  refreshBookText,
  removeBookText,
  writeBookText,
  type BookTextRefreshResult,
} from './bookTexts.js';
