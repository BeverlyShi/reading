/**
 * renameTopic — 主题改名（主题书架合并 · 批 2）。
 *
 * Rust 没有 rename 命令，照 renameOutputDoc 的口径「新建 + 删旧」。改名后链到旧主题的页面
 * 要跟着改，否则一改名全库的链接都悬空：
 *   · markdown 页：改正文里解析到旧主题的 `[[…]]`，保留原写法（标题 / 带目录 / 带 .md、别名、锚点）；
 *     `[文字](questions/旧.md)` 这种 markdown 链接换掉文件名那一段，保留目录、锚点、URL 编码与尖括号写法。
 *     代码块与行内反引号里的是字面量，不动；
 *   · 页头 relations 各字段里指向旧主题的值：写标题换新标题，写路径换新路径，引号与行尾注释原样；
 *   · 原生主题 JSON：页头同上；改 wikiLink 节点的 target 与 raw（alias、blockId 原样），以及 link 标记的 href。
 *   · 引用块出处 `:::excerpt{src=<旧 rel> block=…}`（markdown 围栏行 / 原生的 excerpt 容器节点）：src 换成新 rel，其余属性原样。
 * 链接是否指向旧主题，按索引同一套名字解析（同目录优先、跨目录按类型顺序），不是简单比字符串。
 * 每页写盘都记人工编辑，免得对账把这批改动当成 AI 写的。根目录的 `待办.md`、`主题介绍.md` 不在索引里，单独改一遍。
 *
 * 按 rel 记的状态（固定、标签布局、最近、地图坐标、编辑者标位…）收尾时统一经 relocate.rekeyRelState 改键；
 * 刷新树 / 索引留给调用方。
 */

import type { JSONContent } from '@tiptap/react';
import { WIKI_LINK_INNER } from '@reading/core/wikiMarkup';
import { parseNativeTopic, serializeNativeTopic } from '@/services/wiki/nativeTopic';
import { markUserEdit, noteAppRewrite } from '@/services/wiki/pageAttribution';
import { rekeyRelState, relocate, type RelMove } from '@/services/wiki/relocate';
import { buildNameIndex, resolveName, type WikiNameIndex } from '@/services/wiki/pageView';
import type { LegacyAwarePageType, WikiIndex } from '@/services/wiki/wikiIndex';
import { applyRelMoves, fileBaseOfRel, isFolderTopicRel, pageTitleOfRel, topicRelOf } from '@/services/wiki/wikiLayout';
import { commitWiki, createFile, deleteFile, readFile, writeFile } from '@/services/wiki/wikiService';
import { TODO_FILE_REL } from '@/services/todos/todoFile';
import { useTodoStore } from '@/stores/todoStore';
import { isValidTopicTitle, titleRuleMessage } from './createTopic';
import { rewriteTopicIntro, TOPIC_INTRO_REL } from './topicIntro';
import { pagesNamingTopic } from './topicStats';
import i18n from '@/i18n';

const FENCE = /^[ \t]*(`{3,}|~{3,})/;

/** 页面标题（新布局的主题页是文件夹名，见 wikiLayout.pageTitleOfRel） */
const titleOf = pageTitleOfRel;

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

/** 一行里的两种链接合一条扫：`[[…]]` 与 `[文字](路径 "标题")`（路径可以是 `<带 空格>` 或 URL 编码） */
const ANY_LINK = new RegExp(String.raw`\[\[(${WIKI_LINK_INNER})\]\]|(\[[^\]\n]*\]\(\s*)(<[^>\n]*>|[^)\n]*?)((?:\s+"[^"\n]*")?\s*\))`, 'g');
/** 协议头（http:、mailto: 等）——外链不是页面互链 */
const PROTOCOL = /^[A-Za-z][A-Za-z0-9+.-]*:/;

function safeDecode(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

function dirPathOf(rel: string): string {
  return rel.slice(0, rel.lastIndexOf('/') + 1);
}

/**
 * 跨目录搬家（内容总结迁成总结：`sources/` → `输出/`）时，地址里写着旧目录的那一段换成新目录；
 * 同目录改名、地址只写了文件名（相对本页目录，认不出来）都原样返回。原来目录段是 URL 编码的，新目录也编码。
 */
function moveHrefDir(dir: string, oldRel: string | undefined, newRel: string): string {
  if (!oldRel || !dir) return dir;
  const from = dirPathOf(oldRel);
  const to = dirPathOf(newRel);
  if (from === to) return dir;
  const decoded = safeDecode(dir);
  if (decoded !== from && !decoded.endsWith(`/${from}`)) return dir;
  const nextDir = decoded !== dir ? to.split('/').map(seg => encodeURIComponent(seg)).join('/') : to;
  return `${decoded.slice(0, decoded.length - from.length)}${nextDir}`;
}

/**
 * markdown 链接的地址里指向目标就换掉文件名那一段，否则返回 null。
 * 口径照 extractLinks：只认相对路径的 .md，外链、绝对路径、纯锚点不算。
 * 原来是 URL 编码的，新文件名也编码（原来中文没编码、只编了空格的，只编空格）。
 * 给了 oldRel 且新旧不在同一目录：地址里的旧目录段一并换掉（见 moveHrefDir）。
 */
export function rewriteMarkdownHref(href: string, matches: (target: string) => boolean, newRel: string, oldRel?: string): string | null {
  const bracket = href.startsWith('<') && href.endsWith('>');
  const url = bracket ? href.slice(1, -1) : href;
  if (!url.trim() || url.startsWith('#') || url.startsWith('/') || PROTOCOL.test(url)) return null;
  const hash = url.indexOf('#');
  const path = hash === -1 ? url : url.slice(0, hash);
  const anchor = hash === -1 ? '' : url.slice(hash);
  if (!/\.md$/i.test(path.trim())) return null;
  if (!matches(safeDecode(path.trim()))) return null;
  const slash = path.lastIndexOf('/');
  const file = path.slice(slash + 1);
  // 地址写的是文件，换的是文件名（新布局主题页的文件名是「主题」，不是标题）
  const title = fileBaseOfRel(newRel);
  let nextName = title;
  if (safeDecode(file) !== file) {
    nextName = /[^\x00-\x7F]/.test(file) ? title.replace(/ /g, '%20') : encodeURIComponent(title);
  }
  const ext = /\.md\s*$/i.exec(file)![0];
  const next = `${moveHrefDir(path.slice(0, slash + 1), oldRel, newRel)}${nextName}${ext}${anchor}`;
  return bracket ? `<${next}>` : next;
}

/** 一段（非代码）文字里指向目标的 `[[…]]` 与 markdown 链接换掉 */
function rewriteInlineLinks(seg: string, matches: (inner: string) => boolean, newRel: string, oldRel?: string): string {
  return seg.replace(ANY_LINK, (all, inner: string | undefined, open: string, href: string, close: string) => {
    if (inner !== undefined) return matches(inner) ? `[[${rewriteLinkInner(inner, newRel)}]]` : all;
    const next = rewriteMarkdownHref(href, matches, newRel, oldRel);
    return next === null ? all : `${open}${next}${close}`;
  });
}

/** markdown 全文里指向目标的 `[[…]]` 与 `[文字](路径.md)` 换掉；围栏代码块与行内代码里的不动 */
export function rewriteMarkdownLinks(text: string, matches: (inner: string) => boolean, newRel: string, oldRel?: string): string {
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
      .map((seg, j) => (j % 2 === 1 ? seg : rewriteInlineLinks(seg, matches, newRel, oldRel)))
      .join('');
  }
  return parts.join('');
}

const RELATION_DISK_KEYS = new Set(['parent', 'children', 'related', 'depends_on', 'conflicts_with']);

const WRAPPED_LINK = new RegExp(String.raw`^\[\[(${WIKI_LINK_INNER})\]\]$`);

/** relations 里的一个值（已去引号）：`[[…]]` 按链接改，其余按链接目标改；不指向目标返回 null */
function rewriteRelationValue(value: string, matches: (inner: string) => boolean, newRel: string): string | null {
  const wrapped = WRAPPED_LINK.exec(value);
  if (wrapped) return matches(wrapped[1]) ? `[[${rewriteLinkInner(wrapped[1], newRel)}]]` : null;
  return value && matches(value) ? rewriteLinkInner(value, newRel) : null;
}

/** YAML 标量（可带引号与行尾注释）：只换值本身，前后空白、引号、注释原样 */
function rewriteYamlScalar(raw: string, matches: (inner: string) => boolean, newRel: string): string {
  const lead = /^\s*/.exec(raw)![0];
  const rest = raw.slice(lead.length);
  const quote = rest[0];
  if (quote === '"' || quote === "'") {
    const close = rest.indexOf(quote, 1);
    if (close === -1) return raw;
    const inside = rest.slice(1, close);
    const core = inside.trim();
    const next = rewriteRelationValue(core, matches, newRel);
    if (next === null) return raw;
    return `${lead}${quote}${inside.replace(core, next)}${rest.slice(close)}`;
  }
  const comment = /(^|[ \t])#/.exec(rest);
  const body = comment ? rest.slice(0, comment.index) : rest;
  const core = body.trimEnd();
  const next = rewriteRelationValue(core, matches, newRel);
  if (next === null) return raw;
  return `${lead}${next}${rest.slice(core.length)}`;
}

/** 键后面的行内值：`[a, b]` 逐项改，其余当标量 */
function rewriteYamlInline(raw: string, matches: (inner: string) => boolean, newRel: string): string {
  const m = /^(\s*\[)(.*)(\]\s*(?:#.*)?)$/.exec(raw);
  if (m && !/^\s*\[\[/.test(raw)) {
    return m[1] + m[2].split(',').map(item => rewriteYamlScalar(item, matches, newRel)).join(',') + m[3];
  }
  return rewriteYamlScalar(raw, matches, newRel);
}

/**
 * 页头里指向目标的名字换掉：顶格的 `topic:`（总结 / 概念 / 实体属于哪个主题），以及迁移前老页头
 * relations 各字段里的值（迁移跑完之前改名也不能把它们留成旧名）。只动值本身，页头其余内容逐字节保留。
 * 顶层判定口径照 frontmatter 解析器：顶格的 `relations:` 下面缩进的子键才算。
 */
export function rewriteFrontmatterRefs(text: string, matches: (inner: string) => boolean, newRel: string): string {
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const parts = (bom ? text.slice(1) : text).split(/(\r?\n)/);
  if (parts[0]?.trim() !== '---') return text;
  let inRelations = false;
  let current: string | null = null;
  for (let i = 2; i < parts.length; i += 2) {
    const line = parts[i];
    if (/^(---|\.\.\.)[ \t]*$/.test(line.trim()) && !/^[ \t]/.test(line)) break;
    if (line.trim() === '' || /^[ \t]*#/.test(line)) continue;
    const indented = /^[ \t]/.test(line);
    const listItem = /^[ \t]*-([ \t]|$)/.test(line);
    if (!indented && !listItem) {
      const top = /^([A-Za-z_][A-Za-z0-9_-]*)([ \t]*:)(.*)$/.exec(line);
      inRelations = top?.[1] === 'relations';
      current = null;
      if (top?.[1] === 'topic' && top[3].trim() !== '') parts[i] = top[1] + top[2] + rewriteYamlScalar(top[3], matches, newRel);
      continue;
    }
    if (!inRelations) continue;
    const child = /^([ \t]+)([A-Za-z_][A-Za-z0-9_-]*)([ \t]*:)(.*)$/.exec(line);
    if (child && !listItem) {
      current = RELATION_DISK_KEYS.has(child[2]) ? child[2] : null;
      if (current && child[4].trim() !== '') {
        parts[i] = child[1] + child[2] + child[3] + rewriteYamlInline(child[4], matches, newRel);
      }
      continue;
    }
    if (listItem && current) {
      const item = /^([ \t]*-)(.*)$/.exec(line)!;
      parts[i] = item[1] + rewriteYamlScalar(item[2], matches, newRel);
    }
  }
  return bom + parts.join('');
}

/** 原生文档里指向目标的 wikiLink 节点改 target 与 raw，link 标记改 href，其余属性原样。没改动返回原对象 */
export function rewriteNativeLinks(doc: JSONContent, matches: (inner: string) => boolean, newRel: string, oldRel?: string): JSONContent {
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
    if (node.marks?.some(mark => mark.type === 'link' && typeof mark.attrs?.href === 'string')) {
      let changed = false;
      const marks = node.marks.map(mark => {
        if (mark.type !== 'link' || typeof mark.attrs?.href !== 'string') return mark;
        const href = rewriteMarkdownHref(mark.attrs.href, matches, newRel, oldRel);
        if (href === null) return mark;
        changed = true;
        return { ...mark, attrs: { ...mark.attrs, href } };
      });
      if (changed) next = { ...next, marks };
    }
    if (!node.content) return next;
    const content = node.content.map(visit);
    return content.some((child, i) => child !== node.content![i]) ? { ...next, content } : next;
  };
  return visit(doc);
}

// ── 引用块出处 ───────────────────────────────────────────────────────────────

/** 引用块围栏：`:::excerpt{…}`，取花括号里的属性 */
const EXCERPT_LINE = /^([ \t]*:{3,}excerpt[ \t]*)(\{[^}\n]*\})/;
/** 围栏属性里的 src（与 links.ts 的 EXCERPT_SRC 同一写法） */
const EXCERPT_SRC = /(^|[\s{])src=(?:"([^"]*)"|'([^']*)'|([^\s}]+))/;

/** 引用块属性里 src 指向目标就换成新 rel（有空白等字符时加引号，同 formatBlockAttrs），其余属性原样；引原书的不动 */
export function rewriteExcerptAttrs(attrsRaw: string, matches: (target: string) => boolean, newRel: string): string {
  const m = EXCERPT_SRC.exec(attrsRaw);
  if (!m) return attrsRaw;
  const value = (m[2] ?? m[3] ?? m[4] ?? '').trim();
  if (!value || value.startsWith('book:') || !matches(value)) return attrsRaw;
  const next = /[\s"'{}]/.test(newRel) ? `"${newRel.replace(/"/g, '')}"` : newRel;
  return `${attrsRaw.slice(0, m.index)}${m[1]}src=${next}${attrsRaw.slice(m.index + m[0].length)}`;
}

/** 原生文档里出处指向目标的引用块（excerpt 容器节点的 attrsRaw）换成新 rel。没改动返回原对象 */
export function rewriteNativeExcerpts(doc: JSONContent, matches: (target: string) => boolean, newRel: string): JSONContent {
  const visit = (node: JSONContent): JSONContent => {
    let next = node;
    if (node.type === 'wikiContainer' && node.attrs?.name === 'excerpt' && typeof node.attrs.attrsRaw === 'string') {
      const attrsRaw = rewriteExcerptAttrs(node.attrs.attrsRaw, matches, newRel);
      if (attrsRaw !== node.attrs.attrsRaw) next = { ...node, attrs: { ...node.attrs, attrsRaw } };
    }
    if (!node.content) return next;
    const content = node.content.map(visit);
    return content.some((child, i) => child !== node.content![i]) ? { ...next, content } : next;
  };
  return visit(doc);
}

/** markdown 全文里出处指向目标的引用块围栏行换成新 rel；代码块里的不动 */
export function rewriteMarkdownExcerpts(text: string, matches: (target: string) => boolean, newRel: string): string {
  const parts = text.split(/(\r?\n)/);
  let fence: string | null = null;
  for (let i = 0; i < parts.length; i += 2) {
    const line = parts[i];
    const code = FENCE.exec(line);
    if (fence) {
      if (code && code[1][0] === fence[0] && code[1].length >= fence.length) fence = null;
      continue;
    }
    if (code) { fence = code[1]; continue; }
    const m = EXCERPT_LINE.exec(line);
    if (!m) continue;
    const attrs = rewriteExcerptAttrs(m[2], matches, newRel);
    if (attrs !== m[2]) parts[i] = m[1] + attrs + line.slice(m[0].length);
  }
  return parts.join('');
}

// ── 一页全文 ────────────────────────────────────────────────────────────────

/**
 * 一页的全文改写：页头 topic（与老页头 relations）、正文链接、引用块出处都换到新页；原生主题正文走节点，其余按 markdown 走。
 * 改名（主题 / 文档）与迁移（内容总结迁成总结）共用这一个入口，引用块不会被哪条路径漏掉。
 * 名字索引与 fromType 在迁移时放宽到含遗留内容总结（见 withLegacySourcePages），其余一律是界面五类。
 */
export function rewriteTopicLinksInText(
  text: string,
  names: WikiNameIndex<LegacyAwarePageType>,
  fromType: LegacyAwarePageType,
  oldRel: string,
  newRel: string,
  fromRel?: string,
): string {
  // fromRel = 这一页自己：链接按「本主题优先」解析，与索引同一口径（老布局下没有区别）
  const matches = (inner: string) => resolveName(names, inner, fromType, fromRel)?.rel === oldRel;
  const native = parseNativeTopic(text);
  if (native) {
    const doc = rewriteNativeExcerpts(rewriteNativeLinks(native.doc, matches, newRel, oldRel), matches, newRel);
    const head = rewriteFrontmatterRefs(native.head, matches, newRel);
    return doc === native.doc && head === native.head ? text : serializeNativeTopic({ ...native, head, doc });
  }
  const linked = rewriteMarkdownLinks(rewriteFrontmatterRefs(text, matches, newRel), matches, newRel, oldRel);
  return rewriteMarkdownExcerpts(linked, matches, newRel);
}

/**
 * 一页（或一个主题）改了名字之后，把指着它的 `[[旧名]]` 改成新名：反链页，是主题的另加页头 topic 写着它的
 * （归属不是链接，反链里没有）。名字按改名之前的索引解析；引用方自己也被挪了的（moves），读写落在新位置、
 * 解析仍按它原来的位置（本主题优先）。写盘不逐页提交（调用方收尾统一提交），某一页失败跳过。
 * attribution：'user' = app 内改名（记人工编辑）；'app' = 跟上外部改名（只推指纹，不算谁编辑、不出审查批注）。
 * 返回实际改写了的页（落盘的 rel）和新正文。
 */
export async function rewriteRenamedReferrers(
  root: string,
  index: WikiIndex,
  oldRel: string,
  newRel: string,
  opts: { names?: WikiNameIndex<LegacyAwarePageType>; moves?: ReadonlyArray<RelMove>; attribution: 'user' | 'app' },
): Promise<Array<{ rel: string; text: string }>> {
  const names = opts.names ?? buildNameIndex(index);
  const moves = opts.moves ?? [];
  const old = index.byRel.get(oldRel);
  const targets = new Set([
    ...(index.backlinks.get(oldRel) ?? []),
    ...(old?.type === 'question' ? pagesNamingTopic(index, old.title).map(page => page.rel) : []),
  ]);
  const done: Array<{ rel: string; text: string }> = [];
  for (const rel of targets) {
    const from = index.byRel.get(rel);
    if (!from || rel === oldRel) continue;
    const actual = applyRelMoves(rel, moves) ?? rel;
    try {
      const text = await readFile(root, actual);
      const rewrite = (input: string) => rewriteTopicLinksInText(input, names, from.type, oldRel, newRel, rel);
      const next = rewrite(text);
      if (next === text) continue;
      await writeFile(root, actual, next, { commit: false });
      done.push({ rel: actual, text: next });
      if (opts.attribution === 'user') {
        await markUserEdit(root, actual, next).catch(() => { /* 归属记不上不影响改写 */ });
      } else {
        await noteAppRewrite(root, actual, { before: text, after: next }, rewrite)
          .catch(e => console.warn('[renameTopic] failed to sync fingerprint, skipped:', actual, e));
      }
    } catch (e) {
      console.warn('[renameTopic] failed to rewrite links, skipped:', actual, e);
    }
  }
  return done;
}

/**
 * 主题改名后根目录那两份不进索引的文件跟着改：`待办.md`（走待办自己的写盘队列，不和待办操作抢着读改写，
 * 改完待办列表顺手就是新链接；与待办解析同一口径：按主题优先解析）与「主题介绍.md」（那一行写的是 [[主题名]]，
 * 状态括号与简介原样）。失败只记日志。
 */
export async function rewriteRootTopicLinks(
  root: string,
  names: WikiNameIndex<LegacyAwarePageType>,
  oldRel: string,
  newRel: string,
): Promise<void> {
  try {
    await useTodoStore.getState().rewriteText(root, text => rewriteTopicLinksInText(text, names, 'question', oldRel, newRel));
  } catch (e) {
    console.warn('[renameTopic] failed to rewrite to-do links, skipped:', TODO_FILE_REL, e);
  }
  try {
    await rewriteTopicIntro(root, text => rewriteTopicLinksInText(text, names, 'question', oldRel, newRel));
  } catch (e) {
    console.warn('[renameTopic] failed to rewrite topic intro links, skipped:', TOPIC_INTRO_REL, e);
  }
}

/**
 * 改名并改写全库链接，返回新 rel。标题非法或与已有主题重名时抛错、不动盘。
 * 某一页的链接改写失败不回滚改名（主题本身已经换好），跳过那一页继续。
 */
export async function renameTopic(root: string, index: WikiIndex, oldRel: string, newTitle: string): Promise<string> {
  const title = newTitle.trim();
  if (!isValidTopicTitle(title)) throw new Error(titleRuleMessage());
  if (isFolderTopicRel(oldRel)) return renameFolderTopic(root, index, oldRel, title);
  const newRel = `${oldRel.slice(0, oldRel.lastIndexOf('/') + 1)}${title}.md`;
  if (newRel === oldRel) return oldRel;
  if (index.byRel.has(newRel) || index.byType.question.some(page => page.rel !== oldRel && page.title === title)) {
    throw new Error(i18n.t('topics:errors.topicNameTaken', { title }));
  }

  const content = await readFile(root, oldRel);
  await createFile(root, newRel, content);
  await markUserEdit(root, newRel, content).catch(() => { /* 归属记不上不影响改名 */ });
  await deleteFile(root, oldRel);

  const names = buildNameIndex(index);
  // 要改写的页：正文链到它的（反链），加上页头 topic 写着它的（归属不是链接，反链里没有）
  const oldTitle = index.byRel.get(oldRel)?.title;
  const targets = new Set([
    ...(index.backlinks.get(oldRel) ?? []),
    ...(oldTitle ? pagesNamingTopic(index, oldTitle).map(page => page.rel) : []),
  ]);
  for (const rel of targets) {
    const from = index.byRel.get(rel);
    if (!from || rel === oldRel) continue;
    try {
      const text = await readFile(root, rel);
      const next = rewriteTopicLinksInText(text, names, from.type, oldRel, newRel, rel);
      if (next === text) continue;
      await writeFile(root, rel, next);
      await markUserEdit(root, rel, next).catch(() => { /* 归属记不上不影响改写 */ });
    } catch (e) {
      console.warn('[renameTopic] failed to rewrite links, skipped:', rel, e);
    }
  }

  await rewriteRootTopicLinks(root, names, oldRel, newRel);

  // 按 rel 记的状态跟到新 rel（标签布局、固定、最近、地图、编辑者标位）；开着的界面由调用方自己跳到新页
  await rekeyRelState(root, [{ from: oldRel, to: newRel }], { notifyOpenViews: false });
  return newRel;
}

/**
 * 新布局（主题即文件夹）的改名：整个主题文件夹经 relocate 挪成新名字（里面的总结、原文、摘录一起走，
 * 按 rel 记的状态、正文里写死路径的引用、原文的 rel_path 都由 relocate 改），再把全库按名字指向旧主题的 `[[旧名]]` 改成新名
 * （与老布局同一套改写函数）。主题文件本身叫 `主题.md` 不变，变的是文件夹名。
 */
async function renameFolderTopic(root: string, index: WikiIndex, oldRel: string, title: string): Promise<string> {
  const oldDir = oldRel.split('/')[0];
  const newRel = topicRelOf(title);
  if (newRel === oldRel) return oldRel;
  if (!isFolderTopicRel(newRel)) throw new Error(i18n.t('topics:errors.topicNameTaken', { title }));
  const caseOnly = oldDir.toLowerCase() === title.toLowerCase();
  if (!caseOnly && (index.byRel.has(newRel) || index.byType.question.some(page => page.rel !== oldRel && page.title.toLowerCase() === title.toLowerCase()))) {
    throw new Error(i18n.t('topics:errors.topicNameTaken', { title }));
  }

  const moves = [{ from: oldDir, to: title }];
  // i18n-exception: git 提交信息是数据
  await relocate(root, moves, { index, notifyOpenViews: false, commit: false, message: `wiki: 主题改名 ${oldDir} → ${title}` });

  const names = buildNameIndex(index);
  await rewriteRenamedReferrers(root, index, oldRel, newRel, { names, moves, attribution: 'user' });
  await rewriteRootTopicLinks(root, names, oldRel, newRel);
  // i18n-exception: git 提交信息是数据
  await commitWiki(root, undefined, `wiki: 主题改名 ${oldDir} → ${title}`).catch(() => {});
  return newRel;
}
