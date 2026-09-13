/**
 * renameTopic — 主题改名（主题书架合并 · 批 2）。
 *
 * Rust 没有 rename 命令，照 renameOutputDoc 的口径「新建 + 删旧」。改名后链到旧主题的页面
 * 要跟着改，否则一改名全库的链接都悬空：
 *   · markdown 页：改正文里解析到旧主题的 `[[…]]`，保留原写法（标题 / 带目录 / 带 .md、别名、锚点），
 *     代码块与行内反引号里的是字面量，不动；
 *   · 原生主题 JSON：改 wikiLink 节点的 target 与 raw，alias、blockId 原样。
 * 链接是否指向旧主题，按索引同一套名字解析（同目录优先、跨目录按类型顺序），不是简单比字符串。
 * 每页写盘都记人工编辑，免得对账把这批改动当成 AI 写的。
 *
 * 固定列表（renameRel）与刷新树 / 索引留给调用方。
 */

import type { JSONContent } from '@tiptap/react';
import { topicTabsStorageKey } from '@/components/wiki/pageTabsStorage';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { buildNameIndex, resolveName, type WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPageType } from '@/services/wiki/wikiIndex';
import { createFile, deleteFile, readFile, writeFile } from '@/services/wiki/wikiService';
import { isValidTopicTitle, TITLE_RULE_MESSAGE } from './createTopic';

const WIKI_LINK = /\[\[([^[\]]+)\]\]/g;
const FENCE = /^[ \t]*(`{3,}|~{3,})/;

function titleOf(rel: string): string {
  return (rel.split('/').pop() ?? '').replace(/\.md$/i, '');
}

/** 换掉链接目标那一段，保留写法：带目录的换成新 rel（原来带 .md 才带），只写标题的换成新标题 */
export function rewriteLinkTarget(target: string, newRel: string): string {
  const lead = /^\s*/.exec(target)![0];
  const trail = /\s*$/.exec(target.slice(lead.length))![0];
  const core = target.trim();
  const withMd = /\.md$/i.test(core);
  const next = core.includes('/') ? newRel.replace(/\.md$/i, '') : titleOf(newRel);
  return `${lead}${next}${withMd ? '.md' : ''}${trail}`;
}

/** `[[…]]` 里面那段：目标换掉，`#锚点` 与 `|别名` 原样接回去 */
export function rewriteLinkInner(inner: string, newRel: string): string {
  const pipe = inner.indexOf('|');
  const head = pipe === -1 ? inner : inner.slice(0, pipe);
  const alias = pipe === -1 ? '' : inner.slice(pipe);
  const hash = head.indexOf('#');
  const target = hash === -1 ? head : head.slice(0, hash);
  const anchor = hash === -1 ? '' : head.slice(hash);
  return rewriteLinkTarget(target, newRel) + anchor + alias;
}

/** markdown 全文里指向目标的 `[[…]]` 换掉；围栏代码块与行内代码里的不动 */
export function rewriteMarkdownLinks(text: string, matches: (inner: string) => boolean, newRel: string): string {
  const parts = text.split(/(\r?\n)/);
  let fence: string | null = null;
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i];
    const m = FENCE.exec(line);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
      continue;
    }
    if (m) { fence = m[1]; continue; }
    parts[i] = line
      .split(/(`+[^`\n]*`+)/)
      .map((seg, j) => (j % 2 === 1 ? seg : seg.replace(WIKI_LINK, (all, inner: string) =>
        matches(inner) ? `[[${rewriteLinkInner(inner, newRel)}]]` : all)))
      .join('');
  }
  return parts.join('');
}

/** 原生文档里指向目标的 wikiLink 节点：改 target 与 raw，其余属性原样。没改动返回原对象 */
export function rewriteNativeLinks(doc: JSONContent, matches: (inner: string) => boolean, newRel: string): JSONContent {
  const visit = (node: JSONContent): JSONContent => {
    let next = node;
    if (node.type === 'wikiLink' && node.attrs) {
      const raw = typeof node.attrs.raw === 'string' ? node.attrs.raw : '';
      const target = typeof node.attrs.target === 'string' ? node.attrs.target : '';
      const inner = raw.replace(/^\[\[/, '').replace(/\]\]$/, '') || target;
      if (inner && matches(inner)) {
        next = {
          ...node,
          attrs: {
            ...node.attrs,
            target: rewriteLinkTarget(target || inner, newRel),
            raw: `[[${rewriteLinkInner(inner, newRel)}]]`,
          },
        };
      }
    }
    if (!node.content) return next;
    const content = node.content.map(visit);
    return content.some((child, i) => child !== node.content![i]) ? { ...next, content } : next;
  };
  return visit(doc);
}

/** 一页的全文改写：原生主题走节点，其余按 markdown 走 */
export function rewriteTopicLinksInText(
  text: string,
  names: WikiNameIndex,
  fromType: WikiPageType,
  oldRel: string,
  newRel: string,
): string {
  const matches = (inner: string) => resolveName(names, inner, fromType)?.rel === oldRel;
  const native = parseNativeTopic(text);
  if (native) {
    const doc = rewriteNativeLinks(native.doc, matches, newRel);
    return doc === native.doc ? text : serializeNativeTopic({ ...native, doc });
  }
  return rewriteMarkdownLinks(text, matches, newRel);
}

/** 标签布局按主题 rel 记在 localStorage：跟着搬到新 rel 下 */
function moveTopicTabs(oldRel: string, newRel: string) {
  try {
    const raw = localStorage.getItem(topicTabsStorageKey(oldRel));
    if (raw === null) return;
    localStorage.setItem(topicTabsStorageKey(newRel), raw);
    localStorage.removeItem(topicTabsStorageKey(oldRel));
  } catch {
    // 读写不了就算了：标签布局丢了只是回到默认
  }
}

/**
 * 改名并改写全库链接，返回新 rel。标题非法或与已有主题重名时抛错、不动盘。
 * 某一页的链接改写失败不回滚改名（主题本身已经换好），跳过那一页继续。
 */
export async function renameTopic(root: string, index: WikiIndex, oldRel: string, newTitle: string): Promise<string> {
  const title = newTitle.trim();
  if (!isValidTopicTitle(title)) throw new Error(TITLE_RULE_MESSAGE);
  const newRel = `${oldRel.slice(0, oldRel.lastIndexOf('/') + 1)}${title}.md`;
  if (newRel === oldRel) return oldRel;
  if (index.byRel.has(newRel) || index.byType.question.some(page => page.rel !== oldRel && page.title === title)) {
    throw new Error(`已有同名主题「${title}」`);
  }

  const content = await readFile(root, oldRel);
  await createFile(root, newRel, content);
  await markUserEdit(root, newRel, content).catch(() => { /* 归属记不上不影响改名 */ });
  await deleteFile(root, oldRel);

  const names = buildNameIndex(index);
  for (const rel of index.backlinks.get(oldRel) ?? []) {
    const from = index.byRel.get(rel);
    if (!from || rel === oldRel) continue;
    try {
      const text = await readFile(root, rel);
      const next = rewriteTopicLinksInText(text, names, from.type, oldRel, newRel);
      if (next === text) continue;
      await writeFile(root, rel, next);
      await markUserEdit(root, rel, next).catch(() => { /* 归属记不上不影响改写 */ });
    } catch (e) {
      console.warn('[renameTopic] 改写链接失败，已跳过：', rel, e);
    }
  }

  moveTopicTabs(oldRel, newRel);
  return newRel;
}
