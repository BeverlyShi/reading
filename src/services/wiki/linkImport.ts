/**
 * linkImport — 正文里的外部网址链接一键收进本主题（2026-12-02，照原型「链接一键导入」）
 *
 * 这里只放纯逻辑，编辑器、书库、写盘都不碰：
 *   · normalizeLinkUrl：比网址用的口径——去 #锚点、去末尾 /、http 与 https 当同一个、去 utm_ 参数（同订阅的 normalizeLink）；
 *   · findBookByUrl / linkCardState：资料库里有没有这个网址、属于哪个主题，悬停卡据此出按钮；
 *   · findLinkRuns / replaceLinkRuns / revertLinkRuns：编辑器里把同一网址的 link mark 换成指向资料的 `[[book:<id>|文字]]`，
 *     以及撤销时换回来（都是一个事务，⌘Z 能撤）；
 *   · replaceLinksInJson / revertLinksInJson：页面没开着时，对 markdownToDoc 出来的 JSON 做同一件事。
 */

import type { JSONContent } from '@tiptap/react';
import type { Mark, Node as PMNode } from '@tiptap/pm/model';
import type { EditorState, Transaction } from '@tiptap/pm/state';
import { wikiLinkText } from '@reading/core/wikiMarkup';
import { getYouTubeVideoId } from '@/services/youtube';
import { buildBookTopicIndex } from './topicBookIndex';
import type { LegacyAwarePageType, WikiPage } from './wikiIndex';
import { pageTitleOfRel } from './wikiLayout';

/** 只有会离开 app 的 http(s) 网址才能导入；mailto、站内 scheme 不算 */
export function isImportableHref(href: string | null | undefined): href is string {
  return !!href && /^https?:\/\//i.test(href.trim());
}

/** 比网址的口径：同一篇文章不该因为锚点、末尾斜杠、http/https、分享渠道参数算成两条 */
export function normalizeLinkUrl(url: string): string {
  const raw = url.trim();
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return raw;
    u.protocol = 'https:';
    for (const key of [...u.searchParams.keys()]) {
      if (/^utm_/i.test(key)) u.searchParams.delete(key);
    }
    u.hash = '';
    u.pathname = u.pathname.replace(/\/+$/, '');
    return u.toString().replace(/\/$/, '');
  } catch {
    return raw.replace(/#.*$/, '').replace(/\/+$/, '').replace(/^http:/i, 'https:');
  }
}

/** 资料库里来源网址与它相同的那份资料；YouTube 按视频 ID 认（同导入的查重口径） */
export function findBookByUrl<B extends { sourceUrl?: string }>(books: readonly B[], url: string): B | undefined {
  const key = normalizeLinkUrl(url);
  const videoId = getYouTubeVideoId(url);
  return books.find(book => !!book.sourceUrl && (
    normalizeLinkUrl(book.sourceUrl) === key || (!!videoId && getYouTubeVideoId(book.sourceUrl) === videoId)
  ));
}

export type LinkCardState<B> =
  /** 资料库里没有：出「导入到本主题」 */
  | { kind: 'new' }
  /**
   * 已收录：出「链接到已收录的这篇」。ownerTitle = 属于别的主题时那个主题的名字（出那行灰字）；
   * 已在本主题或还没归进主题时为 null。
   */
  | { kind: 'collected'; book: B; ownerTitle: string | null; sameTopic: boolean };

export function linkCardState<B extends { id: string; sourceUrl?: string }>({ url, books, index, topicRel }: {
  url: string;
  books: readonly B[];
  index: { byRel: Map<string, Pick<WikiPage, 'title'>>; byType: { question: WikiPage<LegacyAwarePageType>[] } };
  /** 当前页所在的主题（主题页 rel）；推不出来为 undefined */
  topicRel: string | undefined;
}): LinkCardState<B> {
  const book = findBookByUrl(books, url);
  if (!book) return { kind: 'new' };
  const owners = buildBookTopicIndex(index).get(book.id) ?? [];
  const sameTopic = !!topicRel && owners.includes(topicRel);
  const other = sameTopic ? undefined : owners[0];
  const ownerTitle = other ? index.byRel.get(other)?.title ?? pageTitleOfRel(other) : null;
  return { kind: 'collected', book, ownerTitle, sameTopic };
}

// ── 指向资料的链接 ──────────────────────────────────────────────────────────

const ALIAS_OK = new RegExp(`^${wikiLinkText('|')}$`);

/** 链接文字当别名：不许换行、竖线，方括号只许成对单层（见 wikiMarkup），不合规的才动 */
export function safeAlias(text: string, fallback: string): string {
  let alias = text.replace(/\s+/g, ' ').trim() || fallback.replace(/\s+/g, ' ').trim();
  if (!ALIAS_OK.test(alias)) alias = alias.replace(/\|/g, '｜').replace(/\[/g, '(').replace(/\]/g, ')');
  return alias;
}

/** 指向资料的 `[[book:<id>|文字]]` 节点属性，与 `[[` 菜单插的原文链接同形（referenceAttrs） */
export function bookLinkAttrs(bookId: string, alias: string) {
  return { raw: `[[book:${bookId}|${alias}]]`, target: `book:${bookId}`, alias, bookId, blockId: null };
}

// ── 编辑器里（ProseMirror 事务） ──────────────────────────────────────────────

/** 一段连续的、href 相同的 link mark 文字 */
export interface LinkRun {
  from: number;
  to: number;
  text: string;
  mark: Mark;
}

function linkMarkOf(node: PMNode): Mark | undefined {
  return node.isText ? node.marks.find(mark => mark.type.name === 'link') : undefined;
}

/** 文档里所有网址（规范化后）等于 key 的链接，按文档顺序；相邻的同一链接（中间夹加粗）并成一段 */
export function findLinkRuns(doc: PMNode, key: string): LinkRun[] {
  const runs: LinkRun[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let current: LinkRun | null = null;
    node.forEach((child, offset) => {
      const mark = linkMarkOf(child);
      const href = mark ? String(mark.attrs.href ?? '') : '';
      const start = pos + 1 + offset;
      if (mark && current && String(current.mark.attrs.href) === href && current.to === start) {
        current.to = start + child.nodeSize;
        current.text += child.text ?? '';
        return;
      }
      current = null;
      if (mark && isImportableHref(href) && normalizeLinkUrl(href) === key) {
        current = { from: start, to: start + child.nodeSize, text: child.text ?? '', mark };
        runs.push(current);
      }
    });
    return false;
  });
  return runs;
}

/** 换掉之后的一处：pos 是新节点的位置，mark / text 留着撤销时换回原样 */
export interface ReplacedLink {
  pos: number;
  mark: Mark;
  text: string;
}

/** 把同一网址的链接全部换成指向这份资料的链接；一处都没有返回 null */
export function replaceLinkRuns(
  state: EditorState,
  key: string,
  book: { id: string; title: string },
): { tr: Transaction; replaced: ReplacedLink[] } | null {
  const runs = findLinkRuns(state.doc, key);
  const type = state.schema.nodes.wikiLink;
  if (runs.length === 0 || !type) return null;
  const tr = state.tr;
  // 从后往前换，前面的位置不受影响
  for (const run of [...runs].reverse()) {
    tr.replaceWith(run.from, run.to, type.create(bookLinkAttrs(book.id, safeAlias(run.text, book.title))));
  }
  const replaced = runs.map(run => ({ pos: tr.mapping.map(run.from, -1), mark: run.mark, text: run.text }));
  return { tr, replaced };
}

/** 撤销：还指着这份资料的那几处换回原来的网址链接（用户已经删掉 / 改掉的跳过）；一处都换不了返回 null */
export function revertLinkRuns(state: EditorState, items: readonly ReplacedLink[], bookId: string): Transaction | null {
  const tr = state.tr;
  let changed = false;
  for (const item of [...items].sort((a, b) => b.pos - a.pos)) {
    const node = state.doc.nodeAt(item.pos);
    if (node?.type.name !== 'wikiLink' || node.attrs.target !== `book:${bookId}`) continue;
    tr.replaceWith(item.pos, item.pos + 1, state.schema.text(item.text || String(node.attrs.alias ?? ''), [item.mark]));
    changed = true;
  }
  return changed ? tr : null;
}

// ── 没开着的页面（JSON） ─────────────────────────────────────────────────────

/** JSON 里换掉的一处：raw 是新链接的原文，href / marks 撤销时换回 */
export interface ReplacedJsonLink {
  raw: string;
  text: string;
  link: NonNullable<JSONContent['marks']>[number];
}

function jsonLinkMark(node: JSONContent) {
  return node.type === 'text' ? node.marks?.find(mark => mark.type === 'link') : undefined;
}

/** JSON 版 replaceLinkRuns：返回新文档与换掉的那几处（文档不改动原对象） */
export function replaceLinksInJson(
  doc: JSONContent,
  key: string,
  book: { id: string; title: string },
): { doc: JSONContent; replaced: ReplacedJsonLink[] } {
  const replaced: ReplacedJsonLink[] = [];
  const visit = (node: JSONContent): JSONContent => {
    if (!node.content) return node;
    const out: JSONContent[] = [];
    let run: { href: string; text: string; link: ReplacedJsonLink['link'] } | null = null;
    const flush = () => {
      if (!run) return;
      const attrs = bookLinkAttrs(book.id, safeAlias(run.text, book.title));
      out.push({ type: 'wikiLink', attrs });
      replaced.push({ raw: attrs.raw, text: run.text, link: run.link });
      run = null;
    };
    for (const child of node.content) {
      const link = jsonLinkMark(child);
      const href = link ? String(link.attrs?.href ?? '') : '';
      if (link && run && run.href === href) {
        run.text += child.text ?? '';
        continue;
      }
      flush();
      if (link && isImportableHref(href) && normalizeLinkUrl(href) === key) {
        run = { href, text: child.text ?? '', link };
        continue;
      }
      out.push(visit(child));
    }
    flush();
    return { ...node, content: out };
  };
  return { doc: visit(doc), replaced };
}

/** JSON 版撤销：原文对得上、还指着这份资料的链接换回网址链接，每一处只换一次 */
export function revertLinksInJson(doc: JSONContent, items: readonly ReplacedJsonLink[]): { doc: JSONContent; count: number } {
  const left = [...items];
  let count = 0;
  const visit = (node: JSONContent): JSONContent => {
    if (!node.content) return node;
    return {
      ...node,
      content: node.content.map(child => {
        if (child.type === 'wikiLink') {
          const at = left.findIndex(item => item.raw === child.attrs?.raw);
          if (at === -1) return child;
          const [item] = left.splice(at, 1);
          count += 1;
          return { type: 'text', text: item.text || String(child.attrs?.alias ?? ''), marks: [item.link] };
        }
        return visit(child);
      }),
    };
  };
  return { doc: visit(doc), count };
}
