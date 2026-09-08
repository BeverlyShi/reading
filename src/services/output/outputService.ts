/**
 * outputService — 输出文档的服务层（输出 tab · 批 1）
 *
 * 输出文档就是 wiki 根下 `输出/` 里的 markdown 文件：与 wiki 同构（真实文件 + git），
 * 未来 AI/MCP 直接读写同一份磁盘内容，不必再多一套存储。磁盘操作全部复用 wikiService
 * 的那几个 Rust 命令，这边只做「路径口径 + 重名序号 + 排序」三件纯逻辑加一层薄封装。
 *
 * `输出/` 不在 wiki 骨架的四个目录里，但它是索引认的第五类页面（type 为 output，见
 * wikiIndex 的 pageTypeOf）：能被 `[[ ]]` 双向链接、进关系图，只是不进资料/问题两个 tab 的
 * 清单、也不走审查。别把它挪进 questions/sources/concepts/entities——重名裁决排在它们之后
 * 这件事就是靠目录名分开的。
 */

import { OUTPUT_DIR } from '@/services/wiki/wikiIndex';
import {
  createFile,
  deleteFile,
  ensureDir,
  readFile,
  type WikiEntry,
} from '@/services/wiki/wikiService';

/** 输出文档所在目录（相对 wiki 根）；定义在 wikiIndex（页面类型也认它），这里原样转出 */
export { OUTPUT_DIR };

/** 新建时的默认标题；重名时后面补序号（未命名 2、未命名 3…） */
export const DEFAULT_TITLE = '未命名';

/** 文件名不能带的字符（与新建问题页同一份口径） */
export const ILLEGAL_TITLE_CHARS = /[/\\:*?"<>|]/;

export interface OutputDoc {
  /** 相对 wiki 根的路径，如 `输出/未命名.md` */
  rel: string;
  /** 文件名去 .md——标题即文件名 */
  title: string;
  /** 文件修改时间（毫秒）；取不到就是 null，排序时垫底 */
  mtimeMs: number | null;
}

// ── 纯函数（可单测）────────────────────────────────────────────────────────

export function outputRel(title: string): string {
  return `${OUTPUT_DIR}/${title}.md`;
}

export function outputTitle(rel: string): string {
  return (rel.split('/').pop() ?? '').replace(/\.md$/i, '');
}

/** rel 是不是输出文档：`输出/` 下直接挂着的 .md（不认子目录） */
export function isOutputRel(rel: string): boolean {
  const prefix = `${OUTPUT_DIR}/`;
  return rel.startsWith(prefix)
    && !rel.slice(prefix.length).includes('/')
    && rel.toLowerCase().endsWith('.md');
}

/** 标题合法性：非空、不含非法字符、不以 . 开头。合法返回 null，否则返回给用户看的原因 */
export function validateOutputTitle(title: string): string | null {
  const t = title.trim();
  if (!t) return '标题不能为空';
  if (ILLEGAL_TITLE_CHARS.test(t)) return '标题不能包含 / \\ : * ? " < > |';
  if (t.startsWith('.')) return '标题不能以 . 开头';
  return null;
}

/**
 * 从 wiki 文件树里挑出输出文档，按修改时间倒序（最近改的排前面）。
 * 没有时间戳的排到最后，同一时间按标题排，保证顺序稳定。
 */
export function listOutputDocs(tree: WikiEntry[]): OutputDoc[] {
  return tree
    .filter(e => !e.isDir && isOutputRel(e.relPath))
    .map(e => ({ rel: e.relPath, title: outputTitle(e.relPath), mtimeMs: e.mtimeMs ?? null }))
    .sort((a, b) => {
      const ta = a.mtimeMs ?? -1;
      const tb = b.mtimeMs ?? -1;
      if (ta !== tb) return tb - ta;
      return a.title.localeCompare(b.title, 'zh');
    });
}

/**
 * 新文档的默认名：「未命名」被占了就往后找「未命名 2」「未命名 3」…
 * 序号从 2 开始（第一篇不带序号），中间空出来的号照样能被填回去。
 */
export function nextUntitledTitle(existingTitles: string[]): string {
  const taken = new Set(existingTitles);
  if (!taken.has(DEFAULT_TITLE)) return DEFAULT_TITLE;
  for (let i = 2; ; i++) {
    const candidate = `${DEFAULT_TITLE} ${i}`;
    if (!taken.has(candidate)) return candidate;
  }
}

// ── 磁盘操作（薄封装 wikiService）──────────────────────────────────────────

/** 新建一篇空文档，返回它的 rel。目录不在就先建（幂等） */
export async function createOutputDoc(root: string, title: string, content = ''): Promise<string> {
  const rel = outputRel(title);
  await ensureDir(root, OUTPUT_DIR);
  await createFile(root, rel, content);
  return rel;
}

export async function readOutputDoc(root: string, rel: string): Promise<string> {
  return await readFile(root, rel);
}

/**
 * 改名 = 新名字建一份 + 删旧文件（Rust 侧没有 rename 命令，createFile 遇重名会报错，
 * 正好当成重名冲突的守卫）。返回新的 rel。
 */
export async function renameOutputDoc(root: string, rel: string, title: string): Promise<string> {
  const next = outputRel(title);
  if (next === rel) return rel;
  const content = await readFile(root, rel);
  await createFile(root, next, content);
  await deleteFile(root, rel);
  return next;
}

export async function deleteOutputDoc(root: string, rel: string): Promise<void> {
  await deleteFile(root, rel);
}
