/**
 * 旧输出文档的兼容服务：保留 `输出/` 下既有 markdown 的读取、改名与路径校验。
 * 文档继续参与 wiki 索引和链接解析，独立输出清单与新建流程已退役。
 */

import { OUTPUT_DIR, type WikiIndex } from '@/services/wiki/wikiIndex';
import {
  createFile,
  deleteFile,
  readFile,
} from '@/services/wiki/wikiService';
import i18n from '@/i18n';

/** 输出文档所在目录（相对 wiki 根）；定义在 wikiIndex（页面类型也认它），这里原样转出 */
export { OUTPUT_DIR };

/** 文件名不能带的字符（与新建问题页同一份口径） */
export const ILLEGAL_TITLE_CHARS = /[/\\:*?"<>|]/;

// ── 纯函数（可单测）────────────────────────────────────────────────────────

export function outputRel(title: string): string {
  return `${OUTPUT_DIR}/${title}.md`;
}

export function outputTitle(rel: string): string {
  return (rel.split('/').pop() ?? '').replace(/\.md$/i, '');
}

/**
 * rel 是不是输出文档：老布局是 `输出/` 下直接挂着的 .md（不认子目录）；
 * 主题即文件夹布局下总结散在主题文件夹里，给了索引就按索引里的类型认（`output`）。
 */
export function isOutputRel(rel: string, index?: Pick<WikiIndex, 'byRel'>): boolean {
  const prefix = `${OUTPUT_DIR}/`;
  if (rel.startsWith(prefix)) return !rel.slice(prefix.length).includes('/') && rel.toLowerCase().endsWith('.md');
  return !!index && index.byRel.get(rel)?.type === 'output';
}

/** 标题合法性：非空、不含非法字符、不以 . 开头。合法返回 null，否则返回给用户看的原因 */
export function validateOutputTitle(title: string): string | null {
  const t = title.trim();
  if (!t) return i18n.t('topics:errors.titleEmpty');
  if (ILLEGAL_TITLE_CHARS.test(t)) return i18n.t('topics:errors.titleIllegalChars');
  if (t.startsWith('.')) return i18n.t('topics:errors.titleLeadingDot');
  return null;
}

// ── 磁盘操作（薄封装 wikiService）──────────────────────────────────────────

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
