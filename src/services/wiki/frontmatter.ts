/**
 * frontmatter — wiki 页头的受限 YAML 解析（问题导向知识库 · 批 2a）
 *
 * wiki 根的 CLAUDE.md 规定了页头能出现的字段，形状很窄：字符串/日期标量、`[]` 行内空列表、
 * `- item` 块列表；老页头还有 `relations` 一层嵌套 map（已退役，只读出来给迁移用）。所以这里手写一个受限子集解析器，不引第三方
 * YAML 库（页头是 agent 写的，出格的写法宁可容错取默认值，也不让整页读不出来）。
 *
 * Markdown 页头解析不了的字段退回默认值并留 warning；原生主题 envelope 不合法则报错，避免降级写回。
 */

import { docToMarkdown } from './markdownRoundtrip';
import { parseNativeTopic, serializeNativeTopic } from './nativeTopic';

// i18n-exception: frontmatter status 的落盘值，显示名在界面层映射
export type QuestionStatus = '未解答' | '部分回答' | '已回答';

// i18n-exception: frontmatter status 的落盘值，显示名在界面层映射
export const QUESTION_STATUSES: QuestionStatus[] = ['未解答', '部分回答', '已回答'];

export interface WikiMeta {
  /** 问题页专用；缺失或非法一律按「未解答」 */
  status: QuestionStatus;
  createdAt: string | null;
  mergedFrom: string[];
  /**
   * 总结 / 概念 / 实体属于哪个主题（主题名，单一归属）。页头 `topic:`；
   * 迁移前的老页没有它，读老页头 `relations.parent` 的第一个顶上
   */
  topic: string | null;
  /** 页头里还留着老的 relations 块（需求四之前的写法）：迁移据此挑出待迁的页 */
  legacyRelations: boolean;
  /** 仅摘录页有意义（遗留的内容总结也写它）：书库中对应书籍的 id */
  bookId: string | null;
  /** 仅学习主题页有意义：直接关联的原书 id，可跨主题复用 */
  bookIds: string[];
  /**
   * 页头 `type:`（主题即文件夹的新布局才用）：主题文件夹里的页面类型不再由目录决定，概念与实体
   * 写 `concept` / `entity`，摘录写 `excerpt`，app 生成的原文快照写 `source`。老布局不写它。
   * 页头没写就没有这个键（不写成 null），老页解析结果与以前逐字段一致。回写是定点改行，
   * 不重新序列化页头，所以别的字段改动不会丢掉它。
   */
  type?: string;
}

export interface ParsedPage {
  meta: WikiMeta;
  body: string;
  warnings: string[];
}

/** 受限子集里一个键的取值：标量 / 列表 / 一层嵌套 map */
export type YamlValue = string | string[] | Record<string, string | string[]>;

const TOP_KEY = /^([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:(.*)$/;
const CHILD_KEY = /^[ \t]+([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:(.*)$/;
const LIST_ITEM = /^[ \t]*-([ \t].*)?$/;
const FENCE = /^(---|\.\.\.)[ \t]*$/;

/** 老页头 relations 下的五种关系（磁盘上的键名）；需求四已退役，只给迁移读 */
export const LEGACY_RELATION_KEYS = ['parent', 'children', 'related', 'depends_on', 'conflicts_with'] as const;
export type LegacyRelationKey = typeof LEGACY_RELATION_KEYS[number];

export function emptyMeta(): WikiMeta {
  // i18n-exception: frontmatter status 的落盘值，显示名在界面层映射
  return { status: '未解答', createdAt: null, mergedFrom: [], topic: null, legacyRelations: false, bookId: null, bookIds: [] };
}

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
  const rows = lines.filter(l => l.trim() !== '' && !/^[ \t]*#/.test(l));
  if (rows.length === 0) return '';
  if (rows.every(l => LIST_ITEM.test(l))) {
    return rows.map(l => unquote(l.trim().replace(/^-[ \t]*/, ''))).filter(Boolean);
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

// ── 页头切分 + 受限 YAML ──────────────────────────────────────────────────

/**
 * 切出页头：只认文件第一行就是 `---`、且后面还有一条闭合围栏的情况。
 * 没有页头 / 围栏只有一条时，整篇都算正文（后者留一条 warning）。
 */
export function splitFrontmatter(text: string): { block: string[] | null; body: string; warnings: string[] } {
  const native = parseNativeTopic(text);
  if (native) return { ...splitFrontmatter(native.head), body: docToMarkdown(native.doc) };
  const clean = text.replace(/^\uFEFF/, '');
  const lines = splitLines(clean);
  if (lines[0]?.content.trim() !== '---') return { block: null, body: clean, warnings: [] };
  const end = lines.findIndex((line, i) => i > 0 && FENCE.test(line.content.trim()));
  // i18n-exception: 索引诊断信息（warnings），不显示在界面上
  if (end === -1) return { block: null, body: clean, warnings: ['frontmatter 围栏未闭合，整篇按正文处理'] };
  return {
    block: lines.slice(1, end).map(line => line.content),
    body: lines.slice(end + 1).map(line => line.content + line.eol).join(''),
    warnings: [],
  };
}

/** 受限 YAML：顶层键 + 行内值 / 块列表 / 一层嵌套 map，读不懂的行跳过并记 warning */
export function parseYamlSubset(lines: string[]): { data: Record<string, YamlValue>; warnings: string[] } {
  const data: Record<string, YamlValue> = {};
  const warnings: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '' || /^[ \t]*#/.test(line)) { i++; continue; }
    const km = indentOf(line) === 0 ? TOP_KEY.exec(line) : null;
    if (!km) {
      // i18n-exception: 索引诊断信息（warnings），不显示在界面上
      warnings.push(`frontmatter 无法解析的行「${line.trim()}」，已跳过`);
      i++;
      continue;
    }
    const key = km[1];
    const inline = stripComment(km[2]).trim();
    i++;
    if (inline !== '') { data[key] = parseInline(inline); continue; }
    // 跟在键后面的缩进块（顶格的 `- item` 也算这个键的列表，YAML 允许）
    const block: string[] = [];
    while (i < lines.length) {
      const l = lines[i];
      if (l.trim() === '') { block.push(l); i++; continue; }
      if (indentOf(l) === 0 && !LIST_ITEM.test(l)) break;
      block.push(l);
      i++;
    }
    data[key] = parseBlock(block);
  }
  return { data, warnings };
}

// ── 字段归一 ──────────────────────────────────────────────────────────────

function asList(value: YamlValue | undefined, field: string, warnings: string[]): string[] {
  if (value === undefined) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') return value.trim() === '' ? [] : [value.trim()];
  // i18n-exception: 索引诊断信息（warnings），不显示在界面上
  warnings.push(`${field} 不是列表，已忽略`);
  return [];
}

/** `book_ids` 是新契约，必须是 YAML 数组；旧字段仍由 asList 保持标量兼容。 */
function asStrictList(value: YamlValue | undefined, field: string, warnings: string[]): string[] {
  if (value === undefined) return [];
  if (Array.isArray(value) && value.every(item => typeof item === 'string')) {
    return value.map(item => item.trim()).filter(Boolean);
  }
  // i18n-exception: 索引诊断信息（warnings），不显示在界面上
  warnings.push(`${field} 不是字符串数组，已忽略`);
  return [];
}

function asScalar(value: YamlValue | undefined, field: string, warnings: string[]): string | null {
  if (value === undefined) return null;
  if (typeof value === 'string') return value.trim() === '' ? null : value.trim();
  // i18n-exception: 索引诊断信息（warnings），不显示在界面上
  warnings.push(`${field} 不是标量，已忽略`);
  return null;
}

/** 受限 YAML 的结果 → 强类型 meta：逐字段容错，非法值退默认并记 warning */
export function toWikiMeta(data: Record<string, YamlValue>): { meta: WikiMeta; warnings: string[] } {
  const warnings: string[] = [];
  const meta = emptyMeta();

  const rawStatus = data.status;
  if (typeof rawStatus === 'string' && rawStatus.trim() !== '') {
    const s = rawStatus.trim() as QuestionStatus;
    if (QUESTION_STATUSES.includes(s)) meta.status = s;
    // i18n-exception: 索引诊断信息（warnings），不显示在界面上
    else warnings.push(`status 非法值「${rawStatus.trim()}」，按未解答处理`);
  } else if (rawStatus !== undefined && !(typeof rawStatus === 'string')) {
    // i18n-exception: 索引诊断信息（warnings），不显示在界面上
    warnings.push('status 不是标量，按未解答处理');
  }

  meta.createdAt = asScalar(data.created_at, 'created_at', warnings);
  meta.mergedFrom = asList(data.merged_from, 'merged_from', warnings);
  meta.bookId = asScalar(data.book_id, 'book_id', warnings);
  meta.bookIds = [...new Set(asStrictList(data.book_ids, 'book_ids', warnings))];

  const type = asScalar(data.type, 'type', warnings);
  if (type) meta.type = type;

  meta.topic = asScalar(data.topic, 'topic', warnings)
    ?? legacyRelationsOf(data).parent[0]
    ?? null;
  meta.legacyRelations = data.relations !== undefined;

  return { meta, warnings };
}

/** 受限 YAML 结果里的老 relations 块 → 五个列表（缺的、写坏的都给空列表） */
function legacyRelationsOf(data: Record<string, YamlValue>): Record<LegacyRelationKey, string[]> {
  const rel = data.relations;
  const map = rel && !Array.isArray(rel) && typeof rel === 'object' ? rel : {};
  const ignored: string[] = [];
  const out = {} as Record<LegacyRelationKey, string[]>;
  for (const key of LEGACY_RELATION_KEYS) out[key] = asList(map[key], key, ignored);
  return out;
}

/**
 * 一份页面文本的老 relations（需求四之前的页头）：null = 页头里根本没有 relations 键。
 * 只给迁移用——迁移据此把 parent 换成 topic、把另外四种非空关系搬进正文。
 */
export function legacyRelations(text: string): Record<LegacyRelationKey, string[]> | null {
  const { block } = splitFrontmatter(text);
  if (!block) return null;
  const { data } = parseYamlSubset(block);
  if (data.relations === undefined) return null;
  return legacyRelationsOf(data);
}

// ── 定点回写 ──────────────────────────────────────────────────────────────

/** 拆成「行内容 + 行尾符」，重新拼起来与原文逐字节一致（不归一 CRLF） */
function splitLines(text: string): Array<{ content: string; eol: string }> {
  const parts = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  return parts.map(p => {
    const m = /\r?\n$/.exec(p);
    return m ? { content: p.slice(0, m.index), eol: m[0] } : { content: p, eol: '' };
  });
}

/**
 * 改问题页的 status：只动 `status:` 那一行，页头其余内容与正文逐字节保留
 * （不重新序列化 YAML——页头是 agent 写的，重排会把注释、空行、字段顺序全洗掉）。
 *
 * 顶层键的判定口径与 parseYamlSubset 一致（顶格才算），所以嵌在 `relations:` 底下的
 * 缩进 `status:` 不会被误改；这种页按「没有 status」处理，在页头首行补一条。
 */
export function setQuestionStatus(text: string, status: QuestionStatus): string {
  const native = parseNativeTopic(text);
  if (native) return serializeNativeTopic({ ...native, head: setQuestionStatus(native.head, status) });
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const clean = bom ? text.slice(1) : text;
  const lines = splitLines(clean);

  const opened = lines[0]?.content.trim() === '---';
  const end = opened ? lines.findIndex((l, i) => i > 0 && FENCE.test(l.content.trim())) : -1;
  // 没有页头 / 围栏没闭合：整篇当正文，头上补一个只含 status 的页头
  if (end === -1) return `${bom}---\nstatus: ${status}\n---\n\n${clean}`;

  const eol = lines[0].eol || '\n';
  const at = lines.findIndex((l, i) => {
    if (i === 0 || i >= end) return false;
    if (indentOf(l.content) !== 0) return false;
    return TOP_KEY.exec(l.content)?.[1] === 'status';
  });
  if (at === -1) lines.splice(1, 0, { content: `status: ${status}`, eol });
  else lines[at] = { content: `status: ${status}`, eol: lines[at].eol || eol };

  return bom + lines.map(l => l.content + l.eol).join('');
}

/**
 * 改学习主题页的直接原书关联：只替换顶层 `book_ids` 字段块，其他页头、正文与行尾符原样保留。
 * 书籍 ID 按出现顺序去重；空集合写成显式的 `book_ids: []`，方便后续稳定回读。
 */
export function setQuestionBookIds(text: string, bookIds: string[]): string {
  const native = parseNativeTopic(text);
  if (native) return serializeNativeTopic({ ...native, head: setQuestionBookIds(native.head, bookIds) });
  const ids = [...new Set(bookIds.map(id => id.trim()).filter(Boolean))];
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const clean = bom ? text.slice(1) : text;
  const lines = splitLines(clean);
  const opened = lines[0]?.content.trim() === '---';
  const end = opened ? lines.findIndex((l, i) => i > 0 && FENCE.test(l.content.trim())) : -1;
  if (end === -1) {
    const body = clean;
    const eol = lines[0]?.eol || '\n';
    const value = ids.length === 0 ? 'book_ids: []' : ['book_ids:', ...ids.map(id => `  - ${id}`)].join(eol);
    return `${bom}---${eol}${value}${eol}---${eol}${eol}${body}`;
  }

  const eol = lines[0].eol || '\n';
  const valueLines = ids.length === 0
    ? [{ content: 'book_ids: []', eol }]
    : [{ content: 'book_ids:', eol }, ...ids.map(id => ({ content: `  - ${id}`, eol }))];
  const starts: number[] = [];
  for (let i = 1; i < end; i++) {
    if (indentOf(lines[i].content) === 0 && TOP_KEY.exec(lines[i].content)?.[1] === 'book_ids') starts.push(i);
  }
  if (starts.length === 0) lines.splice(1, 0, ...valueLines);
  else {
    // 从后往前移除所有重复键；空行遇到下一个顶层键时留在原处，避免吞掉其他字段间的格式。
    for (let s = starts.length - 1; s >= 0; s--) {
      const start = starts[s];
      let after = start + 1;
      while (after < end) {
        const line = lines[after].content;
        if (line.trim() === '') {
          let next = after + 1;
          while (next < end && lines[next].content.trim() === '') next++;
          if (next < end && indentOf(lines[next].content) === 0 && !LIST_ITEM.test(lines[next].content)) break;
          after++;
          continue;
        }
        if (indentOf(line) === 0 && !LIST_ITEM.test(line)) break;
        after++;
      }
      lines.splice(start, after - start);
    }
    // 重算闭合围栏位置已不必：插入位置仍在页头首部，且所有待删区均位于围栏之前。
    lines.splice(starts[0], 0, ...valueLines);
  }
  return bom + lines.map(line => line.content + line.eol).join('');
}

/**
 * 页头列表项 / 标量里的一个值：本文件的页头解析器只做去空白 + 去一层引号，
 * 所以多数标题原样写就能读回来；首尾有空白、自带外层引号、或带 `#`（会当行尾注释）的才包一层引号。
 */
export function yamlListValue(value: string): string {
  const plain = value !== '' && value.trim() === value && !/^['"]/.test(value) && !/(^|[ \t])#/.test(value);
  if (plain) return value;
  const quote = value.includes('"') ? "'" : '"';
  return `${quote}${value}${quote}`;
}

/** 页头里顶格键 `key` 的取值块终点（不含）：它自己的缩进行 / 列表项都算，遇到下一个顶层键就结束 */
function topBlockEnd(lines: Array<{ content: string }>, at: number, end: number): number {
  let after = at + 1;
  while (after < end) {
    const content = lines[after].content;
    if (content.trim() !== '' && indentOf(content) === 0 && !LIST_ITEM.test(content)) break;
    after++;
  }
  return after;
}

/** relations 块里子键 key 的行区间 [起, 止)：它自己与它的列表项 / 更深缩进行；没有这个子键就是空区间 */
function childKeySpan(lines: Array<{ content: string }>, blockAt: number, blockEnd: number, key: string): [number, number] {
  for (let i = blockAt + 1; i < blockEnd; i++) {
    const child = CHILD_KEY.exec(lines[i].content);
    if (!child || LIST_ITEM.test(lines[i].content) || child[1] !== key) continue;
    const indent = indentOf(lines[i].content);
    let after = i + 1;
    while (after < blockEnd) {
      const content = lines[after].content;
      if (content.trim() === '') break;
      if (LIST_ITEM.test(content) || indentOf(content) > indent) { after++; continue; }
      break;
    }
    return [i, after];
  }
  return [blockAt + 1, blockAt + 1];
}

/**
 * 改总结 / 概念 / 实体属于哪个主题：页头只写一行 `topic: 主题名`（单一归属，需求四），
 * 页头其余字段、正文与行尾符逐字节保留（同 setQuestionStatus 的定点写法，不重新序列化整份页头）。
 *
 * 老页头里的 relations 块：parent 一律去掉（归属已经换成 topic，挪主题时老归属作废）；另外四种都空就整块去掉，
 * 还有值的留给迁移搬进正文。
 */
export function setPageTopic(text: string, topic: string): string {
  const native = parseNativeTopic(text);
  if (native) return serializeNativeTopic({ ...native, head: setPageTopic(native.head, topic) });
  const name = topic.trim();
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const clean = bom ? text.slice(1) : text;
  const lines = splitLines(clean);
  const opened = lines[0]?.content.trim() === '---';
  const end = opened ? lines.findIndex((l, i) => i > 0 && FENCE.test(l.content.trim())) : -1;
  const value = `topic: ${yamlListValue(name)}`;

  // 没有页头 / 围栏没闭合：整篇当正文，头上补一个只含 topic 的页头
  if (end === -1) {
    const eol = lines[0]?.eol || '\n';
    return `${bom}---${eol}${value}${eol}---${eol}${eol}${clean}`;
  }

  const eol = lines[0].eol || '\n';
  const keyAt = (key: string) => lines.findIndex((l, i) =>
    i > 0 && i < end && indentOf(l.content) === 0 && TOP_KEY.exec(l.content)?.[1] === key);

  const relationsAt = keyAt('relations');
  let closing = end;
  if (relationsAt !== -1) {
    const blockEnd = topBlockEnd(lines, relationsAt, end);
    const legacy = legacyRelations(text);
    const others = legacy ? LEGACY_RELATION_KEYS.some(key => key !== 'parent' && legacy[key].length > 0) : false;
    // 老归属已经换成 topic：另外四种都空就整块去掉，否则只去掉 parent 那几行，其余留给迁移
    const [from, to] = others ? childKeySpan(lines, relationsAt, blockEnd, 'parent') : [relationsAt, blockEnd];
    lines.splice(from, to - from);
    closing -= to - from;
  }

  const at = lines.findIndex((l, i) =>
    i > 0 && i < closing && indentOf(l.content) === 0 && TOP_KEY.exec(l.content)?.[1] === 'topic');
  if (at === -1) {
    lines.splice(closing, 0, { content: value, eol });
  } else {
    const blockEnd = topBlockEnd(lines, at, closing);
    lines.splice(at, blockEnd - at, { content: value, eol: lines[at].eol || eol });
  }
  return bom + lines.map(l => l.content + l.eol).join('');
}

/**
 * 页头里去掉一个顶层键（连同它的续行：缩进行与列表项）；没有页头或没有这个键原样返回。
 * 原生主题文件改它 envelope 里的 head。
 */
export function dropFrontmatterKey(text: string, key: string): string {
  const native = parseNativeTopic(text);
  if (native) return serializeNativeTopic({ ...native, head: dropFrontmatterKey(native.head, key) });
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const clean = bom ? text.slice(1) : text;
  const lines = splitLines(clean);
  const opened = lines[0]?.content.trim() === '---';
  const end = opened ? lines.findIndex((l, i) => i > 0 && FENCE.test(l.content.trim())) : -1;
  if (end === -1) return text;
  const at = lines.findIndex((l, i) =>
    i > 0 && i < end && indentOf(l.content) === 0 && TOP_KEY.exec(l.content)?.[1] === key);
  if (at === -1) return text;
  lines.splice(at, topBlockEnd(lines, at, end) - at);
  return bom + lines.map(l => l.content + l.eol).join('');
}

/**
 * 页头里写一个顶层标量键（已有就整块换掉，没有就加在页头末尾；没有页头就补一个只含它的页头）。
 * 页头其余内容、正文与行尾符逐字节保留。主题即文件夹用它写 `type: concept | entity | excerpt`。
 */
export function setFrontmatterScalar(text: string, key: string, value: string): string {
  const native = parseNativeTopic(text);
  if (native) return serializeNativeTopic({ ...native, head: setFrontmatterScalar(native.head, key, value) });
  const bom = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const clean = bom ? text.slice(1) : text;
  const lines = splitLines(clean);
  const opened = lines[0]?.content.trim() === '---';
  const end = opened ? lines.findIndex((l, i) => i > 0 && FENCE.test(l.content.trim())) : -1;
  const line = `${key}: ${value}`;
  if (end === -1) {
    const eol = lines[0]?.eol || '\n';
    return `${bom}---${eol}${line}${eol}---${eol}${eol}${clean}`;
  }
  const eol = lines[0].eol || '\n';
  const at = lines.findIndex((l, i) =>
    i > 0 && i < end && indentOf(l.content) === 0 && TOP_KEY.exec(l.content)?.[1] === key);
  if (at === -1) {
    lines.splice(end, 0, { content: line, eol });
  } else {
    lines.splice(at, topBlockEnd(lines, at, end) - at, { content: line, eol: lines[at].eol || eol });
  }
  return bom + lines.map(l => l.content + l.eol).join('');
}

/** 整文件 → 页头 + 正文。任何输入都有结果，读不出来就是一份默认 meta。 */
export function parsePage(text: string): ParsedPage {
  const { block, body, warnings } = splitFrontmatter(text);
  if (!block) return { meta: emptyMeta(), body, warnings };
  const parsed = parseYamlSubset(block);
  const normalized = toWikiMeta(parsed.data);
  return {
    meta: normalized.meta,
    body,
    warnings: [...warnings, ...parsed.warnings, ...normalized.warnings],
  };
}
