/**
 * pageView — 页面视图要的派生计算（问题导向知识库 · 批 2b）
 *
 * 索引只管「每页是什么 + 链到谁 + 被谁链」，屏上要的东西（矛盾对象、
 * 相关概念、正文里的可跳转链接）都是从索引现算的。这里全是纯函数，UI 只负责画。
 *
 * 链接解析口径与 wikiIndex 建索引时一致：按名字找页，同目录优先，其次按
 * questions → excerpts → concepts → entities → 输出 取第一个。
 */

import { currentUiLanguage } from '@/i18n';
import { bookIdFromTarget, bookPositionFromTarget } from './bookReference';
import { feedItemIdFromTarget } from '@/services/digest/feedReference';
import { wikiLinkRegExp } from '@reading/core/wikiMarkup';
import { listBlockTexts, stripBlockIdLine } from './blockIds';
import { normalizeLinkRel, normalizeLinkTarget } from './links';
import { PAGE_TYPE_ORDER, type LegacyAwarePageType, type WikiIndex, type WikiPage, type WikiPageType } from './wikiIndex';

/** 正文预处理后，应用内链接与悬空链接各自的 href 前缀（渲染期靠它认出来） */
export const WIKI_LINK_SCHEME = 'wiki:';
export const WIKI_DANGLING_SCHEME = 'wiki-dangling:';

const WIKI_LINK = wikiLinkRegExp();
/** `[[页面#^块id]]` 里的块锚点：带它的链接是出处角标，不是普通页面链接 */
const BLOCK_REF = /#\^([a-z0-9]{4,12})[ \t]*$/;
const PROTOCOL = /^[A-Za-z][A-Za-z0-9+.-]*:/;

// ── 名字 → 页面 ────────────────────────────────────────────────────────────

/** 类型参数只在迁移时放宽（并进了待迁移的旧内容总结，见 withLegacySourcePages），界面一律用默认 */
export type WikiNameIndex<T extends LegacyAwarePageType = WikiPageType> = Map<string, WikiPage<T>[]>;

const REL_KEY_PREFIX = '\u0000rel:';

/** 规范化名字 → 候选页（按类型顺序排好），一次算好给整页的链接复用 */
export function buildNameIndex<T extends LegacyAwarePageType = WikiPageType>(index: WikiIndex<T>): WikiNameIndex<T> {
  const names: WikiNameIndex<T> = new Map();
  for (const page of index.byRel.values()) {
    const relKey = normalizeLinkRel(page.rel);
    if (relKey) names.set(REL_KEY_PREFIX + relKey, [page]);
    const key = normalizeLinkTarget(page.title);
    const bucket = names.get(key);
    if (bucket) bucket.push(page);
    else names.set(key, [page]);
  }
  for (const bucket of names.values()) {
    bucket.sort((a, b) => {
      const ta = PAGE_TYPE_ORDER.indexOf(a.type);
      const tb = PAGE_TYPE_ORDER.indexOf(b.type);
      return ta !== tb ? ta - tb : a.rel.localeCompare(b.rel);
    });
  }
  return names;
}

/** 按名字取页；fromType 给的话同目录优先。找不到返回 null（= 悬空） */
export function resolveName<T extends LegacyAwarePageType = WikiPageType>(
  names: WikiNameIndex<T>,
  name: string,
  fromType?: LegacyAwarePageType,
): WikiPage<T> | null {
  const rel = normalizeLinkRel(name);
  if (rel) {
    const exact = names.get(REL_KEY_PREFIX + rel) ?? (!rel.toLowerCase().endsWith('.md')
      ? names.get(REL_KEY_PREFIX + `${rel}.md`)
      : undefined);
    if (exact?.[0]) return exact[0];
  }
  const bucket = names.get(normalizeLinkTarget(name));
  if (!bucket || bucket.length === 0) return null;
  return bucket.find(p => p.type === fromType) ?? bucket[0];
}

/**
 * 按 rel 取页；没有就是 null（页面被删/改名了）。引用块的出处存的是 rel 而不是页面名——
 * 同名页不必再择优，直接就是那一页。名字索引里已经有全部页面，不为它再建一张表。
 */
export function resolveRel(names: WikiNameIndex, rel: string): WikiPage | null {
  for (const bucket of names.values()) {
    const hit = bucket.find(p => p.rel === rel);
    if (hit) return hit;
  }
  return null;
}

// ── 单页的关系派生 ─────────────────────────────────────────────────────────

function dedupePages(pages: Array<WikiPage | null>, self: string): WikiPage[] {
  const out: WikiPage[] = [];
  const seen = new Set<string>();
  for (const p of pages) {
    if (!p || p.rel === self || seen.has(p.rel)) continue;
    seen.add(p.rel);
    out.push(p);
  }
  return out;
}

/**
 * 与本页存在未裁决冲突的页面：本页 conflicts_with 指出去的，
 * 加上入链里反过来声明与本页冲突的（冲突是双向的，只写一边也要能看见）。
 */
export function conflictPages(page: WikiPage, index: WikiIndex, names: WikiNameIndex): WikiPage[] {
  const out: Array<WikiPage | null> = page.relations.conflictsWith.map(n => resolveName(names, n, page.type));
  for (const rel of index.backlinks.get(page.rel) ?? []) {
    const from = index.byRel.get(rel);
    if (!from) continue;
    const hits = from.relations.conflictsWith.some(n => resolveName(names, n, from.type)?.rel === page.rel);
    if (hits) out.push(from);
  }
  return dedupePages(out, page.rel).sort((a, b) => a.title.localeCompare(b.title, 'zh'));
}

/** 相关概念：relations.related + 出链 + 入链里所有概念页的去重集合 */
export function relatedConceptPages(page: WikiPage, index: WikiIndex, names: WikiNameIndex): WikiPage[] {
  const candidates: Array<WikiPage | null> = [
    ...page.relations.related.map(n => resolveName(names, n, page.type)),
    ...page.outLinks.map(rel => index.byRel.get(rel) ?? null),
    ...(index.backlinks.get(page.rel) ?? []).map(rel => index.byRel.get(rel) ?? null),
  ];
  return dedupePages(candidates.filter(p => p?.type === 'concept'), page.rel)
    .sort((a, b) => a.title.localeCompare(b.title, 'zh'));
}

/** merged_from 的每一条：能解析到页面的给页面（做成跳转），解析不到只留名字 */
export function mergedFromEntries(page: WikiPage, names: WikiNameIndex): Array<{ name: string; page: WikiPage | null }> {
  return page.mergedFrom.map(name => ({ name, page: resolveName(names, name, page.type) }));
}

// ── 展示零件 ──────────────────────────────────────────────────────────────

/** 月日跟随界面语言：zh「8月30日」/ en「Aug 30」 */
function monthDayText(d: Date): string {
  const locale = currentUiLanguage() === 'en' ? 'en' : 'zh-CN';
  return new Intl.DateTimeFormat(locale, { month: locale === 'en' ? 'short' : 'long', day: 'numeric' }).format(d);
}

/** `2026-08-30` → `8月30日`；解析不出日期返回 null（那就整条不显示） */
export function formatMonthDay(value: string | null): string | null {
  if (!value) return null;
  const m = /^\s*\d{4}[-/](\d{1,2})[-/](\d{1,2})/.exec(value);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (!month || month > 12 || !day || day > 31) return null;
  // 闰年里取日期：2 月 29 日也认；日子超出当月（4 月 31 日）不报
  const d = new Date(2000, month - 1, day);
  if (d.getMonth() !== month - 1) return null;
  return monthDayText(d);
}

/** 毫秒时间戳 → `8月30日`；空值或非法时间返回 null（那就退回创建日） */
export function formatMonthDayFromMs(ms: number | null | undefined): string | null {
  if (!ms || !Number.isFinite(ms) || ms <= 0) return null;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  return monthDayText(d);
}

// ── 正文链接 ──────────────────────────────────────────────────────────────

/**
 * 渲染前把 `[[名]]` 换成带内部 scheme 的 markdown 链接，交给 react-markdown 的
 * 链接渲染去拦。代码块与行内反引号里的一律不动（那是字面量）。
 *
 * 两件与出处角标（段落引用 · 形态二）有关的事：块末的 ` ^id` 从显示里剥掉（读者不该看见
 * 脱字符尾巴），`[[页面#^块id]]` 的标签换成全篇顺序的角标序号，块 id 挂在 href 上带给渲染层。
 *
 * 书链接的 `?pos=…` 原样留在 href 里（摘录页的段尾角标靠它跳回原文位置）；不带别名的书链接
 * 就是那种角标，标签留空交给渲染层画图标——带别名的照旧是一段普通链接文字。
 */
export function preprocessWikiLinks(body: string, names: WikiNameIndex, fromType?: WikiPageType): string {
  let fence: string | null = null;
  let citations = 0;
  let feedCitations = 0;
  const listBlocks = listBlockTexts(body);
  return body.split(/\r?\n/).map(rawLine => {
    const m = /^[ \t]*(`{3,}|~{3,})/.exec(rawLine);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null;
      return rawLine;
    }
    if (m) { fence = m[1]; return rawLine; }
    const line = stripBlockIdLine(rawLine, listBlocks);
    // 奇数段是行内代码，原样留着
    return line.split(/(`+[^`\n]*`+)/).map((seg, i) => (
      i % 2 === 1 ? seg : seg.replace(WIKI_LINK, (_all, raw: string) => {
        const pipe = raw.indexOf('|');
        const head = pipe === -1 ? raw : raw.slice(0, pipe);
        const anchor = BLOCK_REF.exec(head);
        // 名字里可能带方括号（`[AINews] …`），转义掉才不会把外面那层 markdown 链接拆坏
        const label = ((pipe === -1 ? raw : raw.slice(pipe + 1)).trim() || raw.trim()).replace(/[[\]]/g, '\\$&');
        const hit = resolveName(names, raw, fromType);
        const suffix = anchor ? '#^' + anchor[1] : '';
        const bookTarget = head.trim();
        // 订阅条目角标（信息速递）：单独按顺序编号，与页面出处角标各数各的
        const feedItemId = pipe === -1 ? feedItemIdFromTarget(bookTarget) : null;
        if (feedItemId) {
          feedCitations += 1;
          return `[${feedCitations}](${WIKI_LINK_SCHEME}${encodeURIComponent(bookTarget)})`;
        }
        const bookId = bookIdFromTarget(bookTarget);
        const href = bookId ? WIKI_LINK_SCHEME + encodeURIComponent(bookTarget) : hit
          ? WIKI_LINK_SCHEME + encodeURIComponent(hit.rel) + suffix
          : WIKI_DANGLING_SCHEME + encodeURIComponent(normalizeLinkTarget(raw)) + suffix;
        // 不带别名的书链接 = 摘录页的段尾角标：标签留空，渲染层据此画成一个小图标
        if (bookId && pipe === -1) return `[](${href})`;
        if (!anchor) return `[${label}](${href})`;
        citations += 1;
        return `[${citations}](${href})`;
      })
    )).join('');
  }).join('\n');
}

export type WikiHref =
  /** position 有值 = 摘录页段尾角标上挂的原文位置 */
  | { kind: 'book'; bookId: string; position?: string; blockId?: undefined }
  /** 订阅条目角标 `[[feed:<id>]]`（信息速递） */
  | { kind: 'feed'; itemId: string; blockId?: undefined }
  /** blockId 有值 = 出处角标，指向那一页的某一段 */
  | { kind: 'page'; rel: string; blockId?: string }
  | { kind: 'dangling'; blockId?: string }
  | { kind: 'external' };

/** 拆内部 scheme 后面的 `值#^块id`：rel/名字里的 `#` 已被 encodeURIComponent 编码，切得干净 */
function splitBlockRef(value: string): { value: string; blockId?: string } {
  const at = value.indexOf('#^');
  if (at === -1) return { value };
  return { value: value.slice(0, at), blockId: value.slice(at + 2) };
}

/**
 * 渲染期认链接：内部 scheme 直接还原成 rel，相对路径的 .md 现场解析，
 * 其余（http(s)、mailto、锚点、绝对路径）当外链维持现状。
 */
export function classifyHref(href: string | undefined, names: WikiNameIndex, fromType?: WikiPageType): WikiHref {
  const raw = (href ?? '').trim();
  if (!raw) return { kind: 'external' };
  const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
  if (raw.startsWith(WIKI_LINK_SCHEME)) {
    const { value, blockId } = splitBlockRef(raw.slice(WIKI_LINK_SCHEME.length));
    const target = decode(value);
    const feedItemId = feedItemIdFromTarget(target);
    if (feedItemId) return { kind: 'feed', itemId: feedItemId };
    const bookId = bookIdFromTarget(target);
    if (bookId) {
      const position = bookPositionFromTarget(target);
      return position ? { kind: 'book', bookId, position } : { kind: 'book', bookId };
    }
    return { kind: 'page', rel: decode(value), blockId };
  }
  if (raw.startsWith(WIKI_DANGLING_SCHEME)) {
    return { kind: 'dangling', blockId: splitBlockRef(raw.slice(WIKI_DANGLING_SCHEME.length)).blockId };
  }
  if (raw.startsWith('#') || raw.startsWith('/') || PROTOCOL.test(raw)) return { kind: 'external' };
  const path = raw.split('#')[0];
  if (!/\.md$/i.test(path)) return { kind: 'external' };
  const hit = resolveName(names, path, fromType);
  return hit ? { kind: 'page', rel: hit.rel } : { kind: 'dangling' };
}

// ── 正文图片 ──────────────────────────────────────────────────────────────

export type WikiImageSrc =
  | { kind: 'external' }
  | { kind: 'local'; rel: string }
  | { kind: 'invalid' };

/**
 * 正文图片的 src 归类：带协议的（http(s)、data 等）原样交给 <img>；其余按当前页所在目录
 * 解析成 wiki 根下的 rel（`/` 开头视为根相对），交给 Rust 读盘转 data URL。
 * 归一化后仍跑出根外（`../` 过多）的一律判非法，不去试。
 */
export function classifyImageSrc(src: string | undefined, pageRel: string): WikiImageSrc {
  const raw = (src ?? '').trim();
  if (!raw) return { kind: 'invalid' };
  if (PROTOCOL.test(raw) || raw.startsWith('//')) return { kind: 'external' };

  const dir = raw.startsWith('/') ? [] : pageRel.split('/').slice(0, -1);
  const segs = [...dir, ...raw.replace(/^\//, '').split('/')];
  const out: string[] = [];
  for (const seg of segs) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) return { kind: 'invalid' };
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return out.length > 0 ? { kind: 'local', rel: out.join('/') } : { kind: 'invalid' };
}
