/**
 * links — wiki 正文里的页面互链提取（问题导向知识库 · 批 2a）
 *
 * 规范只让 agent 写 `[[文件名]]`（不带目录不带扩展名），但外部编辑器/历史内容里也有
 * 相对路径的 markdown 链接 `[文字](../concepts/xxx.md)`，两种都认。
 * 代码块（``` 围栏与行内反引号）里的一律不算——那是被引用的字面量，不是链接。
 *
 * 引用块 `:::excerpt{src=…}` 的出处同样算一条链接（引用页面 = 链到那一页，引原文 = 链到 `book:<id>`）：
 * 总结与它引的原文 / 概念之间的关系就靠它，地图上才连得上线。
 * 照片模块（`reading-photos` 围栏）同理：嵌进来就算引用了那个照片集，记作 `book:<照片集 id>`。
 *
 * 产出是「规范化的目标名」（去目录、去扩展名、去锚点），落到哪一页由 wikiIndex 解析。
 */

import { WIKI_LINK_INNER } from '@reading/core/wikiMarkup';
import { findPhotoFences, parsePhotoFence } from '@reading/core/wikiPhotoFence';

/** 两种写法合一条扫，保证结果是正文里的出现顺序：`[[名]]` 与 `[文字](路径 "标题")` */
const ANY_LINK = new RegExp(String.raw`\[\[(${WIKI_LINK_INNER})\]\]|\[[^\]]*\]\(([^)\s]+)(?:[ \t]+"[^"]*")?\)`, 'g');
/** 引用块的围栏行：`:::excerpt{src=… block=…}`，取花括号里的属性 */
const EXCERPT_FENCE = /^[ \t]*:{3,}excerpt[ \t]*(\{[^}\n]*\})/gm;
/** 围栏属性里的 src：值可带引号（路径里有空格时） */
const EXCERPT_SRC = /(?:^|[\s{])src=(?:"([^"]*)"|'([^']*)'|([^\s}]+))/;
/** 协议头（http:、mailto: 等）——外链不是页面互链 */
const PROTOCOL = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/**
 * 剥掉代码：``` / ~~~ 围栏（未闭合就一路吃到文末）与行内反引号。
 * 剥掉的部分留空行/空串，行号与上下文不重要，只保证里面的链接不被提取。
 */
export function stripCode(body: string): string {
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of body.split(/\r?\n/)) {
    const m = /^[ \t]*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
      out.push('');
      continue;
    }
    if (m) { fence = m[1]; out.push(''); continue; }
    out.push(line);
  }
  return out.join('\n').replace(/`+[^`\n]*`+/g, '');
}

/** 目标名规范化：去 `[[]]`、去锚点与显示文字、去目录、去 .md */
export function normalizeLinkTarget(raw: string): string {
  let s = raw.trim();
  s = s.replace(/^\[\[/, '').replace(/\]\]$/, '');
  const pipe = s.indexOf('|');
  if (pipe !== -1) s = s.slice(0, pipe);
  const hash = s.indexOf('#');
  if (hash !== -1) s = s.slice(0, hash);
  s = s.trim();
  try { s = decodeURIComponent(s); } catch { /* 非法转义就用原样 */ }
  const seg = s.split('/').pop() ?? '';
  return seg.replace(/\.md$/i, '').trim();
}

/** 完整 wiki rel：保留目录，供需要精确定位同名页面的链接使用。 */
export function normalizeLinkRel(raw: string): string | null {
  let s = raw.trim();
  s = s.replace(/^\[\[/, '').replace(/\]\]$/, '');
  const pipe = s.indexOf('|');
  if (pipe !== -1) s = s.slice(0, pipe);
  const hash = s.indexOf('#');
  if (hash !== -1) s = s.slice(0, hash);
  s = s.trim();
  try { s = decodeURIComponent(s); } catch { /* 非法转义就按原样校验 */ }
  if (!s || s.startsWith('/') || s.includes('\\')) return null;
  const parts = s.split('/');
  if (parts.length < 2 || parts.some(part => !part || part === '.' || part === '..')) return null;
  return parts.join('/');
}

/**
 * 提取正文里的页面互链，按出现顺序去重。
 * markdown 链接只认相对路径的 .md（http/mailto、绝对路径、纯锚点都跳过）。
 */
export function extractLinks(body: string): string[] {
  const text = stripCode(body);
  const found: string[] = [];
  const seen = new Set<string>();
  const push = (name: string) => {
    if (!name || seen.has(name)) return;
    seen.add(name);
    found.push(name);
  };

  for (const m of text.matchAll(ANY_LINK)) {
    if (m[1] !== undefined) { push(normalizeLinkRel(m[1]) ?? normalizeLinkTarget(m[1])); continue; }
    const url = m[2].trim();
    if (!url || url.startsWith('#') || url.startsWith('/') || PROTOCOL.test(url)) continue;
    const path = url.split('#')[0];
    if (!/\.md$/i.test(path)) continue;
    push(normalizeLinkRel(path) ?? normalizeLinkTarget(path));
  }

  for (const m of text.matchAll(EXCERPT_FENCE)) {
    const src = EXCERPT_SRC.exec(m[1]);
    const value = (src?.[1] ?? src?.[2] ?? src?.[3] ?? '').trim();
    if (!value) continue;
    if (value.startsWith('book:')) {
      const id = value.slice(5).split('?')[0];
      if (id) push(`book:${id}`);
      continue;
    }
    push(normalizeLinkRel(value) ?? normalizeLinkTarget(value));
  }

  for (const fence of findPhotoFences(body)) {
    const album = parsePhotoFence(fence.raw)?.album;
    if (album) push(`book:${album}`);
  }

  return found;
}
