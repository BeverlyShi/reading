/**
 * tools/fileCheck.ts — 文件工具写完 wiki 里一个 .md 之后跑的检查（Agent 系统重构第 1 批）。
 *
 * 内置助手不再用 edit_page，直接用 write / edit 写页面文件；文件照样写进去，这里把 edit_page 写入时那套检查
 * 搬到写完之后：问题和改法回给模型，让它自己再改。分三种文件：
 *  - 速递 digests/<日期>.md：digestRules 的全部规则；通过就把规范化后的全文交回调用方写回（见 checkDigestFile）；
 *  - 组件 .reading/components/<id>.md：模块代码块的结构、属性与编译检查；
 *  - 页面（其余不在隐藏目录里的 .md）：checkPageMarkdown。
 * 隐藏目录（`.` 开头的段）里别的文件、非 .md 文件不查。
 */

import { DIGEST_DIR, isDigestDate } from './digest.js';
import { checkPageMarkdown } from './editPage.js';
import type { McpToolDeps, McpUiLanguage } from './types.js';
import { checkDigestFile } from './writeFeedDigest.js';

/** 「我的组件」目录（同 wiki/components.ts 的 COMPONENTS_DIR；那个文件用 node:fs，工具层在浏览器里也跑，不引它） */
const COMPONENTS_DIR = '.reading/components';

export interface WikiFileCheck {
  /** 问题与改法，空 = 没问题 */
  problems: string[];
  /** 不算问题的提醒（如用户改过这一天的速递） */
  notes: string[];
  /** 要写回的规范化全文（只有速递通过检查时有） */
  rewrite?: string;
}

/** 这个 wiki 相对路径是哪一类文件：page / digest / component；不查的返回 null */
export function wikiFileKind(rel: string): 'page' | 'digest' | 'component' | null {
  const norm = rel.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!/\.md$/i.test(norm)) return null;
  const segs = norm.split('/');
  if (segs.length === 2 && segs[0] === DIGEST_DIR && isDigestDate(segs[1].replace(/\.md$/i, ''))) return 'digest';
  if (norm.startsWith(`${COMPONENTS_DIR}/`) && segs.length === 3) return 'component';
  if (segs.some(seg => seg.startsWith('.'))) return null;
  return 'page';
}

/** 一个 wiki 文件写完后的检查；before = 改前的全文（新文件为 null） */
export async function checkWikiFile(
  rel: string,
  content: string,
  before: string | null,
  deps: McpToolDeps,
  langArg?: McpUiLanguage,
): Promise<WikiFileCheck> {
  const kind = wikiFileKind(rel);
  if (!kind) return { problems: [], notes: [] };
  const lang = langArg ?? await deps.uiLanguage();
  if (kind === 'digest') {
    const date = rel.replace(/\\/g, '/').split('/').pop()!.replace(/\.md$/i, '');
    return checkDigestFile(date, content, before, deps);
  }
  if (kind === 'component') return { problems: await checkPageMarkdown(content, {}, lang), notes: [] };
  const title = rel.replace(/\\/g, '/').split('/').pop()!.replace(/\.md$/i, '');
  const pages = deps.listWikiPages ? await deps.listWikiPages().catch(() => null) : null;
  return { problems: await checkPageMarkdown(content, { title, before, pages }, lang), notes: [] };
}
