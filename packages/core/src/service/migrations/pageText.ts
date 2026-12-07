/**
 * 内容迁移用的页面文本工具（纯函数，Node 与界面都能跑）。
 *
 * 从界面的 src/services/wiki/frontmatter.ts、links.ts、bookReference.ts 与 topics/pageFiles.ts 里搬来迁移要用的那几样，
 * 逐字节同口径（src 侧有对照测试 src/services/topics/__tests__/contentMigrationParity.test.ts 守着）：
 *   · 页头切分 + 受限 YAML（只读出迁移关心的字段：type、book_id、book_ids、topic、relations）；
 *   · 定点回写：dropFrontmatterKey、setPageTopic（不重新序列化页头，注释、空行、字段顺序、行尾符都保留）；
 *   · 正文互链提取（判断「正文已经引到哪些书」）、书引用行的写法。
 * 原生主题文件（`主题.tiptap.json`）只碰它 envelope 里的 head，正文 doc 不转 Markdown（服务里没有编辑器的 schema）。
 *
 * 任务 9 / 14 把索引与页面写入搬进服务时，这些可以上移到 core/wiki 共用，界面那份改成引这里。
 */
import { WIKI_LINK_INNER } from '../../wikiMarkup.js';
import { findPhotoFences, parsePhotoFence } from '../../wikiPhotoFence.js';
import { parseNativeTopic, serializeNativeTopic } from './nativeTopic.js';

/** 受限子集里一个键的取值：标量 / 列表 / 一层嵌套 map */
export type YamlValue = string | string[] | Record<string, string | string[]>;

const TOP_KEY = /^([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:(.*)$/;
const CHILD_KEY = /^[ \t]+([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:(.*)$/;
const LIST_ITEM = /^[ \t]*-([ \t].*)?$/;
const FENCE = /^(---|\.\.\.)[ \t]*$/;

/** 老页头 relations 下的五种关系（磁盘上的键名）；需求四已退役，只给迁移读 */
export const LEGACY_RELATION_KEYS = ['parent', 'children', 'related', 'depends_on', 'conflicts_with'] as const;
export type LegacyRelationKey = (typeof LEGACY_RELATION_KEYS)[number];

// ── 词法零件 ──────────────────────────────────────────────────────────────

function indentOf(line: string): number {
  return line.length - line.replace(/^[ \t]+/, '').length;
}

/** 去掉行尾注释：引号内的 `#` 不算，值紧贴 `#` 时（如 `a#b`）也不算 */
function stripComment(raw: string): string {
  const lead = raw.length - raw.trimStart().length;
  const quote = raw[lead];
  if (quote === '"' || quote === "'") {
    const close = raw.indexOf(quote, lead + 1);
    return close === -1 ? raw : raw.slice(0, close + 1);
  }
  const m = /(^|[ \t])#/.exec(raw);
  return m ? raw.slice(0, m.index) : raw;
}

function unquote(raw: string): string {
  const s = raw.trim();
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

/** 行内取值：`[]` / `[a, b]` 当列表，其余当标量 */
function parseInline(raw: string): string | string[] {
  const s = raw.trim();
  if (s.startsWith('[') && s.endsWith(']')) {
    return s.slice(1, -1).split(',').map(unquote).filter(Boolean);
  }
  return unquote(s);
}

/** 块状取值：全是 `- item` 就是列表，否则按一层嵌套 map 读 */
function parseBlock(lines: string[]): string | string[] | Record<string, string | string[]> {
  const rows = lines.filter((l) => l.trim() !== '' && !/^[ \t]*#/.test(l));
  if (rows.length === 0) return '';
  if (rows.every((l) => LIST_ITEM.test(l))) {
    return rows.map((l) => unquote(l.trim().replace(/^-[ \t]*/, ''))).filter(Boolean);
  }
  const map: Record<string, string | string[]> = {};
  let current: string | null = null;
  for (const line of rows) {
    const km = CHILD_KEY.exec(line);
    if (km) {
      const key = km[1];
      const inline = stripComment(km[2]).trim();
      map[key] = inline === '' ? [] : parseInline(inline);
      current = key;
      continue;
    }
    if (LIST_ITEM.test(line) && current) {
      const item = unquote(line.trim().replace(/^-[ \t]*/, ''));
      const prev = map[current];
      const list = Array.isArray(prev) ? prev : prev ? [prev] : [];
      if (item) list.push(item);
      map[current] = list;
    }
  }
  return map;
}

/** 拆成「行内容 + 行尾符」，重新拼起来与原文逐字节一致（不归一 CRLF） */
function splitLines(text: string): Array<{ content: string; eol: string }> {
  const parts = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  return parts.map((p) => {
    const m = /\r?\n$/.exec(p);
    return m ? { content: p.slice(0, m.index), eol: m[0] } : { content: p, eol: '' };
  });
}

// ── 页头切分 + 受限 YAML ──────────────────────────────────────────────────

/**
 * 切出 Markdown 页头的行：只认文件第一行就是 `---`、且后面还有一条闭合围栏的情况。
 * 原生主题文件取 envelope 里的 head；body 只对 Markdown 文件有意义（原生主题给 null）。
 */
export function splitFrontmatter(text: string): { block: string[] | null; body: string | null } {
  const native = parseNativeTopic(text);
  if (native) return { block: splitFrontmatter(native.head).block, body: null };
  const clean = text.replace(/^﻿/, '');
  const lines = splitLines(clean);
  if (lines[0]?.content.trim() !== '---') return { block: null, body: clean };
  const end = lines.findIndex((line, i) => i > 0 && FENCE.test(line.content.trim()));
  if (end === -1) return { block: null, body: clean };
  return {
    block: lines.slice(1, end).map((line) => line.content),
    body: lines
      .slice(end + 1)
      .map((line) => line.content + line.eol)
      .join(''),
  };
}

/** 受限 YAML：顶层键 + 行内值 / 块列表 / 一层嵌套 map，读不懂的行跳过 */
export function parseYamlSubset(lines: string[]): Record<string, YamlValue> {
  const data: Record<string, YamlValue> = {};
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '' || /^[ \t]*#/.test(line)) {
      i++;
      continue;
    }
    const km = indentOf(line) === 0 ? TOP_KEY.exec(line) : null;
    if (!km) {
      i++;
      continue;
    }
    const key = km[1];
    const inline = stripComment(km[2]).trim();
    i++;
    if (inline !== '') {
      data[key] = parseInline(inline);
      continue;
    }
    // 跟在键后面的缩进块（顶格的 `- item` 也算这个键的列表，YAML 允许）
    const block: string[] = [];
    while (i < lines.length) {
      const l = lines[i];
      if (l.trim() === '') {
        block.push(l);
        i++;
        continue;
      }
      if (indentOf(l) === 0 && !LIST_ITEM.test(l)) break;
      block.push(l);
      i++;
    }
    data[key] = parseBlock(block);
  }
  return data;
}

function asList(value: YamlValue | undefined): string[] {
  if (value === undefined) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') return value.trim() === '' ? [] : [value.trim()];
  return [];
}

function asStrictList(value: YamlValue | undefined): string[] {
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return value.map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function asScalar(value: YamlValue | undefined): string | null {
  if (typeof value === 'string') return value.trim() === '' ? null : value.trim();
  return null;
}

/** 迁移关心的页头字段（同 src 的 WikiMeta 对应字段的口径） */
export interface MigrationMeta {
  type: string | null;
  bookId: string | null;
  /** 去重、保序 */
  bookIds: string[];
  /** 页头还留着老的 relations 块 */
  legacyRelations: boolean;
}

export function pageMeta(text: string): MigrationMeta {
  const { block } = splitFrontmatter(text);
  if (!block) return { type: null, bookId: null, bookIds: [], legacyRelations: false };
  const data = parseYamlSubset(block);
  return {
    type: asScalar(data.type),
    bookId: asScalar(data.book_id),
    bookIds: [...new Set(asStrictList(data.book_ids))],
    legacyRelations: data.relations !== undefined,
  };
}

function legacyRelationsOf(data: Record<string, YamlValue>): Record<LegacyRelationKey, string[]> {
  const rel = data.relations;
  const map = rel && !Array.isArray(rel) && typeof rel === 'object' ? rel : {};
  const out = {} as Record<LegacyRelationKey, string[]>;
  for (const key of LEGACY_RELATION_KEYS) out[key] = asList(map[key]);
  return out;
}

/** 一份页面文本的老 relations：null = 页头里根本没有 relations 键 */
export function legacyRelations(text: string): Record<LegacyRelationKey, string[]> | null {
  const { block } = splitFrontmatter(text);
  if (!block) return null;
  const data = parseYamlSubset(block);
  if (data.relations === undefined) return null;
  return legacyRelationsOf(data);
}

/** 页头里写着的 topic（标量）；没有为 undefined */
export function writtenTopic(text: string): YamlValue | undefined {
  const { block } = splitFrontmatter(text);
  return block ? parseYamlSubset(block).topic : undefined;
}

// ── 定点回写 ──────────────────────────────────────────────────────────────

/** 页头列表项 / 标量里的一个值：首尾有空白、自带外层引号、或带 `#` 的才包一层引号 */
export function yamlListValue(value: string): string {
  const plain = value !== '' && value.trim() === value && !/^['"]/.test(value) && !/(^|[ \t])#/.test(value);
  if (plain) return value;
  const quote = value.includes('"') ? "'" : '"';
  return `${quote}${value}${quote}`;
}

/** 页头里顶格键的取值块终点（不含）：它自己的缩进行 / 列表项都算，遇到下一个顶层键就结束 */
function topBlockEnd(lines: Array<{ content: string }>, at: number, end: number): number {
  let after = at + 1;
  while (after < end) {
    const content = lines[after].content;
    if (content.trim() !== '' && indentOf(content) === 0 && !LIST_ITEM.test(content)) break;
    after++;
  }
  return after;
}

/** relations 块里子键 key 的行区间 [起, 止)；没有这个子键就是空区间 */
function childKeySpan(lines: Array<{ content: string }>, blockAt: number, blockEnd: number, key: string): [number, number] {
  for (let i = blockAt + 1; i < blockEnd; i++) {
    const child = CHILD_KEY.exec(lines[i].content);
    if (!child || LIST_ITEM.test(lines[i].content) || child[1] !== key) continue;
    const indent = indentOf(lines[i].content);
    let after = i + 1;
    while (after < blockEnd) {
      const content = lines[after].content;
      if (content.trim() === '') break;
      if (LIST_ITEM.test(content) || indentOf(content) > indent) {
        after++;
        continue;
      }
      break;
    }
    return [i, after];
  }
  return [blockAt + 1, blockAt + 1];
}

/**
 * 页头写一行 `topic: 主题名`（单一归属）。老 relations 块：parent 去掉；另外四种都空就整块去掉。
 * 页头其余字段、正文与行尾符逐字节保留。
 */
export function setPageTopic(text: string, topic: string): string {
  const native = parseNativeTopic(text);
  if (native) return serializeNativeTopic({ ...native, head: setPageTopic(native.head, topic) });
  const name = topic.trim();
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const clean = bom ? text.slice(1) : text;
  const lines = splitLines(clean);
  const opened = lines[0]?.content.trim() === '---';
  const end = opened ? lines.findIndex((l, i) => i > 0 && FENCE.test(l.content.trim())) : -1;
  const value = `topic: ${yamlListValue(name)}`;

  if (end === -1) {
    const eol = lines[0]?.eol || '\n';
    return `${bom}---${eol}${value}${eol}---${eol}${eol}${clean}`;
  }

  const eol = lines[0].eol || '\n';
  const keyAt = (key: string) =>
    lines.findIndex((l, i) => i > 0 && i < end && indentOf(l.content) === 0 && TOP_KEY.exec(l.content)?.[1] === key);

  const relationsAt = keyAt('relations');
  let closing = end;
  if (relationsAt !== -1) {
    const blockEnd = topBlockEnd(lines, relationsAt, end);
    const legacy = legacyRelations(text);
    const others = legacy ? LEGACY_RELATION_KEYS.some((key) => key !== 'parent' && legacy[key].length > 0) : false;
    const [from, to] = others ? childKeySpan(lines, relationsAt, blockEnd, 'parent') : [relationsAt, blockEnd];
    lines.splice(from, to - from);
    closing -= to - from;
  }

  const at = lines.findIndex(
    (l, i) => i > 0 && i < closing && indentOf(l.content) === 0 && TOP_KEY.exec(l.content)?.[1] === 'topic',
  );
  if (at === -1) {
    lines.splice(closing, 0, { content: value, eol });
  } else {
    const blockEnd = topBlockEnd(lines, at, closing);
    lines.splice(at, blockEnd - at, { content: value, eol: lines[at].eol || eol });
  }
  return bom + lines.map((l) => l.content + l.eol).join('');
}

/** 页头里去掉一个顶层键（连同续行）；没有页头或没有这个键原样返回。原生主题文件改 envelope 里的 head */
export function dropFrontmatterKey(text: string, key: string): string {
  const native = parseNativeTopic(text);
  if (native) return serializeNativeTopic({ ...native, head: dropFrontmatterKey(native.head, key) });
  const bom = text.startsWith('﻿') ? '﻿' : '';
  const clean = bom ? text.slice(1) : text;
  const lines = splitLines(clean);
  const opened = lines[0]?.content.trim() === '---';
  const end = opened ? lines.findIndex((l, i) => i > 0 && FENCE.test(l.content.trim())) : -1;
  if (end === -1) return text;
  const at = lines.findIndex((l, i) => i > 0 && i < end && indentOf(l.content) === 0 && TOP_KEY.exec(l.content)?.[1] === key);
  if (at === -1) return text;
  lines.splice(at, topBlockEnd(lines, at, end) - at);
  return bom + lines.map((l) => l.content + l.eol).join('');
}

/** 按行切，行尾符单独成段（奇数位），拼回去逐字节一致 */
function splitKeepEol(text: string): string[] {
  return text.split(/(\r?\n)/);
}

/** 页头（含闭合围栏那一行的换行）+ 正文；没有闭合的页头整篇算正文 */
export function splitHead(text: string): { head: string; body: string } {
  const parts = splitKeepEol(text);
  if (parts[0]?.replace(/^﻿/, '').trim() !== '---') return { head: '', body: text };
  for (let i = 2; i < parts.length; i += 2) {
    if (!/^(---|\.\.\.)[ \t]*$/.test(parts[i])) continue;
    const head = parts.slice(0, i + 1).join('') + (parts[i + 1] ?? '\n');
    return { head, body: parts.slice(i + 2).join('') };
  }
  return { head: '', body: text };
}

// ── 正文互链 ──────────────────────────────────────────────────────────────

const ANY_LINK = new RegExp(String.raw`\[\[(${WIKI_LINK_INNER})\]\]|\[[^\]]*\]\(([^)\s]+)(?:[ \t]+"[^"]*")?\)`, 'g');
const EXCERPT_FENCE = /^[ \t]*:{3,}excerpt[ \t]*(\{[^}\n]*\})/gm;
const EXCERPT_SRC = /(?:^|[\s{])src=(?:"([^"]*)"|'([^']*)'|([^\s}]+))/;
const PROTOCOL = /^[A-Za-z][A-Za-z0-9+.-]*:/;

/** 剥掉代码：``` / ~~~ 围栏（未闭合就一路吃到文末）与行内反引号 */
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
    if (m) {
      fence = m[1];
      out.push('');
      continue;
    }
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
  try {
    s = decodeURIComponent(s);
  } catch {
    /* 非法转义就用原样 */
  }
  const seg = s.split('/').pop() ?? '';
  return seg.replace(/\.md$/i, '').trim();
}

/** 完整 wiki rel：保留目录，供需要精确定位同名页面的链接使用 */
export function normalizeLinkRel(raw: string): string | null {
  let s = raw.trim();
  s = s.replace(/^\[\[/, '').replace(/\]\]$/, '');
  const pipe = s.indexOf('|');
  if (pipe !== -1) s = s.slice(0, pipe);
  const hash = s.indexOf('#');
  if (hash !== -1) s = s.slice(0, hash);
  s = s.trim();
  try {
    s = decodeURIComponent(s);
  } catch {
    /* 非法转义就按原样校验 */
  }
  if (!s || s.startsWith('/') || s.includes('\\')) return null;
  const parts = s.split('/');
  if (parts.length < 2 || parts.some((part) => !part || part === '.' || part === '..')) return null;
  return parts.join('/');
}

/** 正文里的页面互链（含引用块出处、照片集），按出现顺序去重 */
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
    if (m[1] !== undefined) {
      push(normalizeLinkRel(m[1]) ?? normalizeLinkTarget(m[1]));
      continue;
    }
    const url = m[2].trim();
    if (!url || url.startsWith('#') || url.startsWith('/') || PROTOCOL.test(url)) continue;
    const p = url.split('#')[0];
    if (!/\.md$/i.test(p)) continue;
    push(normalizeLinkRel(p) ?? normalizeLinkTarget(p));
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

/** 链接目标里的书 id（`book:<id>` 或带 `?pos=` 的） */
export function bookIdFromTarget(target: string): string | null {
  if (!target.startsWith('book:')) return null;
  const id = target.slice(5).split('?')[0];
  return id ? id : null;
}

export function referencedBookIds(linkNames: string[]): string[] {
  return [...new Set(linkNames.map(bookIdFromTarget).filter((id): id is string => id !== null))];
}

/** 正文开头那一行书引用：`[[book:A]] [[book:B]]`（去重、去空） */
export function bookReferencesLine(bookIds: Iterable<string>): string {
  return [...new Set([...bookIds].map((id) => id.trim()).filter(Boolean))].map((id) => `[[book:${id}]]`).join(' ');
}
