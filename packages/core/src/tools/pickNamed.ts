/**
 * tools/pickNamed.ts — 按名字定位一张页面 / 一份原文，并在重名时把话说清楚。
 *
 * get_relation_map 的 center、browse_topics 的 page、edit_page 的 page（以及它 relations / topic
 * 里引用的页面名）共用这一套规则，三件工具对重名说的是同一种话：
 *
 * 1. 先认**回传标识**（页面路径 rel，原文是短 ID）：精确相等就直接用——这是重名报错里给
 *    模型原样填回来的那个东西。
 * 2. 再按标题模糊匹配（fuzzy.matchByName）；传了类型限定就只在那一类里找。唯一命中就用。
 * 3. 匹配到多个且**类型不同**：列「标题（类型）」，让模型把类型填进 kind 再调一次。
 * 4. 匹配到多个且**同类型**：每个候选一行，说标题、所属与关联的页面（用户靠这两样认得出是哪一张）；
 *    一个关联都没有的改说修改时间与正文第一句。行尾附回传标识，只给模型用，不必念给用户。
 *
 * 候选的事实（所属、关联、正文）由调用方按各自手里的数据给：关系图那件有现成的边，
 * 另外两件从页面索引行与正文里取。只在真重名时才去取，平常一次盘都不多读。
 */

import { matchByName, noMatchMessage, unmatchedMessage, type FuzzyMatch } from './fuzzy.js';
import { pick } from './lang.js';
import { McpToolError, type McpBook, type McpUiLanguage, type McpWikiPage } from './types.js';
import { WIKI_LINK_INNER, wikiLinkRegExp, wikiLinkText } from '../wikiMarkup.js';

/** 同名同类型时一行候选最多列几张关联页面，多了写「等 N 个」 */
const RELATED_MAX = 3;
/** 正文第一句截多少字 */
const SENTENCE_MAX = 40;

/** 同名同类型那一行要说的事实 */
export interface CandidateFacts {
  /** 已成句的所属：「属于 Harness 主题」「挂在《X》上」；说不出来就不给 */
  owner?: string;
  /** 关联的其他页面标题（父子 / 相关 / 依赖 / 冲突 / 正文链接的邻居），已去重 */
  related: string[];
  /** 最后修改时间（毫秒）；原文用导入时间，配 timeVerb */
  updatedAt?: number | null;
  /** 时间后面跟的那个动词，缺省「修改」（英文缺省 modified） */
  timeVerb?: string;
  /** 正文（已去页头）；undefined = 拿不到，'' = 空白页 */
  body?: string;
}

export interface PickSpec<T> {
  /** 报错里的对外说法：「页面」「页面或资料」 */
  noun: string;
  /** 回传标识要填回哪个参数 */
  param: string;
  title: (item: T) => string;
  /** 对外的类型说法，同时也是 kind 参数的取值 */
  typeLabel: (item: T) => string;
  /** 回传标识：页面路径，原文是短 ID */
  handle: (item: T) => string;
  /** 回传标识叫什么：「路径」「短 ID」 */
  handleName: (item: T) => string;
  /** 类型后面再补的一小段（原文补短 ID：原文的短 ID 本身就能回传），可选 */
  tag?: (item: T) => string | undefined;
  /** 同名同类型时才调，按需读盘 */
  facts: (item: T) => Promise<CandidateFacts>;
  /** 类型限定（kind 参数）：已校验过的取值与判定 */
  kind?: { value: string; matches: (item: T) => boolean };
  /** 话用哪种语言说，缺省中文；noun / typeLabel / handleName 等由调用方按同一语言给 */
  lang?: McpUiLanguage;
}

const norm = (text: string) => text.trim().toLowerCase();

/** 本机时区的「YYYY-MM-DD HH:mm」 */
export function localMinute(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    + ` ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** 正文第一句：跳过标题行，去块 id、去链接语法与 markdown 记号，截到第一个句末标点，最多 40 字 */
export function firstSentence(body: string): string {
  const text = body
    .replace(/[ \t]\^[a-z0-9]{4,12}[ \t]*$/gm, '')
    .split(/\r?\n/)
    .filter(line => !/^\s*#{1,6}\s/.test(line))
    .map(line => line.replace(/^\s*(>\s*|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, '').trim())
    .filter(line => line && !/^(-{3,}|\*{3,}|_{3,}|`{3,}.*|~{3,}.*|\$\$)$/.test(line))
    .join(' ')
    .replace(new RegExp(String.raw`!?\[\[(${wikiLinkText('|')})(\|(${WIKI_LINK_INNER}))?\]\]`, 'g'), (_, target: string, _pipe, label?: string) =>
      label ?? target.replace(/^book:/i, ''))
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const end = text.search(/[。！？!?]|\.(\s|$)/);
  const sentence = end >= 0 ? text.slice(0, end + 1) : text;
  return [...sentence].length > SENTENCE_MAX ? `${[...sentence].slice(0, SENTENCE_MAX).join('')}…` : sentence;
}

/** 量词：原文论份、主题论个、主题总结论篇，其余页面论张（「概念」说成「概念页」）；英文不分量词 */
function countPhrase(count: number, label: string, lang: McpUiLanguage): string {
  if (lang === 'en') return `${count} items of type "${label}"`;
  if (label === '原文') return `${count} 份原文`;
  if (label === '主题') return `${count} 个主题`;
  if (label === '主题总结') return `${count} 篇主题总结`;
  return `${count} 张${label.endsWith('页') ? label : `${label}页`}`;
}

const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
const ordinal = (i: number) => CIRCLED[i] ?? `${i + 1}.`;

/** 同名同类型的一行：标题 · 所属 · 关联（或修改时间 + 正文第一句）· 回传标识 */
function candidateLine<T>(item: T, facts: CandidateFacts, spec: PickSpec<T>, i: number, lang: McpUiLanguage): string {
  const parts: string[] = [spec.title(item)];
  if (facts.owner) parts.push(facts.owner);
  if (facts.related.length > 0) {
    if (lang === 'en') {
      const shown = facts.related.slice(0, RELATED_MAX).map(title => `"${title}"`).join(', ');
      const more = facts.related.length > RELATED_MAX ? ` (${facts.related.length} in total)` : '';
      parts.push(`linked to ${shown}${more}`);
    } else {
      const shown = facts.related.slice(0, RELATED_MAX).map(title => `《${title}》`).join('');
      const more = facts.related.length > RELATED_MAX ? ` 等 ${facts.related.length} 个` : '';
      parts.push(`关联了${shown}${more}`);
    }
  } else {
    parts.push(pick(lang, { zh: '没有关联页面', en: 'no linked pages' }));
    if (facts.updatedAt) {
      parts.push(`${localMinute(facts.updatedAt)} ${facts.timeVerb ?? pick(lang, { zh: '修改', en: 'modified' })}`);
    }
    if (facts.body !== undefined) {
      const sentence = firstSentence(facts.body);
      parts.push(sentence
        ? pick(lang, { zh: `「${sentence}」`, en: `"${sentence}"` })
        : pick(lang, { zh: '空白页', en: 'empty page' }));
    }
  }
  parts.push(`${spec.handleName(item)} ${spec.handle(item)}`);
  return `${ordinal(i)} ${parts.join(' · ')}`;
}

/** 候选都「含着」用户给的那个词 = 匹配到多个（同 fuzzy.unmatchedMessage 的判定） */
function isAmbiguous<T>(query: string, match: FuzzyMatch<T>, title: (item: T) => string): boolean {
  const needle = norm(query);
  return match.candidates.length > 1 && match.candidates.every(item => {
    const name = norm(title(item));
    return name.includes(needle) || needle.includes(name);
  });
}

/**
 * fuzzy.noMatchMessage 的双语版：中文原样走 fuzzy 那句，英文在这里说。
 * （fuzzy.ts 是各工具共用的，本批不动它；以后它有了语言参数就改回直接用它）
 */
export function noMatchText(lang: McpUiLanguage, kind: string, query: string, candidateNames: string[]): string {
  if (lang === 'zh') return noMatchMessage(kind, query, candidateNames);
  if (candidateNames.length === 0) return `No ${kind} named "${query}", and nothing with a similar name in the library`;
  return `No ${kind} named "${query}". Similar names: ${candidateNames.join(', ')}`;
}

/** fuzzy.unmatchedMessage 的双语版（判定口径同它）：匹配到多个要用户挑，只是长得像就是没有 */
export function unmatchedText<T>(
  lang: McpUiLanguage,
  kind: string,
  query: string,
  match: FuzzyMatch<T>,
  nameOf: (item: T) => string,
  labelOf: (item: T) => string = nameOf,
): string {
  if (lang === 'zh') return unmatchedMessage(kind, query, match, nameOf, labelOf);
  const names = match.candidates.map(labelOf);
  return isAmbiguous(query, match, nameOf)
    ? `"${query}" matches several ${kind} entries: ${names.join(', ')}. Ask the user which one they mean`
    : noMatchText(lang, kind, query, names);
}

/** 定位一个东西；不唯一就抛出按上面四条规则写好的那句话 */
export async function pickNamed<T>(ref: string, items: readonly T[], spec: PickSpec<T>): Promise<T> {
  const lang = spec.lang ?? 'zh';
  const text = ref.trim();
  const byHandle = items.filter(item => spec.handle(item) === text);
  if (byHandle.length === 1) return byHandle[0];

  const pool = spec.kind ? items.filter(spec.kind.matches) : items;
  const match = matchByName(text, pool, spec.title);
  if (match.hit) return match.hit;

  const label = (item: T) => {
    const tag = spec.tag?.(item);
    const inner = `${spec.typeLabel(item)}${tag ? ` ${tag}` : ''}`;
    return pick(lang, { zh: `${spec.title(item)}（${inner}）`, en: `${spec.title(item)} (${inner})` });
  };
  const noun = spec.kind ? spec.kind.value : spec.noun;
  if (!isAmbiguous(text, match, spec.title)) {
    throw new McpToolError(noMatchText(lang, noun, ref, [...new Set(match.candidates.map(label))]));
  }

  const types = new Set(match.candidates.map(spec.typeLabel));
  if (types.size > 1) {
    const counts = new Map<string, number>();
    for (const item of match.candidates) counts.set(label(item), (counts.get(label(item)) ?? 0) + 1);
    const names = [...counts.entries()].map(([name, count]) => (count > 1 ? `${name}×${count}` : name));
    throw new McpToolError(pick(lang, {
      zh: `「${ref}」匹配到多个${noun}：${names.join('、')}，请让用户指明是哪一个。`
        + '确定是哪一类之后，把 kind 传成括号里的类型再调一次就能定位。',
      en: `"${ref}" matches several ${noun} entries: ${names.join(', ')}. Ask the user which one they mean. `
        + 'Once the type is clear, call again with kind set to the type shown in parentheses to pin it down.',
    }));
  }

  const lines: string[] = [];
  for (const [i, item] of match.candidates.entries()) {
    lines.push(candidateLine(item, await spec.facts(item), spec, i, lang));
  }
  const first = match.candidates[0];
  const count = countPhrase(match.candidates.length, spec.typeLabel(first), lang);
  const handleName = spec.handleName(first);
  throw new McpToolError(pick(lang, {
    zh: `「${ref}」匹配到 ${count}，请让用户选：\n`
      + `${lines.join('\n')}\n`
      + `请让用户按所属和关联选一个，再把选中项的${handleName}原样填回 ${spec.param}；`
      + `${handleName}只用于回传，不必念给用户`,
    en: `"${ref}" matches ${count}. Ask the user to choose:\n`
      + `${lines.join('\n')}\n`
      + `Let the user pick one by what it belongs to and what it links to, then pass the chosen item's ${handleName} `
      + `back in ${spec.param} exactly as shown. The ${handleName} is only for passing back; no need to read it to the user`,
  }));
}

// ── wiki 页面那一侧的事实（browse_topics 与 edit_page 共用）────────────────

/** 剥掉代码围栏与行内反引号（同前端 links.stripCode）：里面的链接是字面量，不算链接 */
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

/**
 * 正文里的 `[[页面]]` 链接目标，按出现顺序去重（同前端 links.normalizeLinkTarget 的口径：
 * 去显示文字、去锚点、去目录与 .md）。`[[book:…]]` 是资料引用不是页面链接，不在这里。
 */
export function wikiLinks(body: string): string[] {
  const found: string[] = [];
  for (const match of stripCode(body).matchAll(wikiLinkRegExp())) {
    let target = match[1].trim();
    const pipe = target.indexOf('|');
    if (pipe !== -1) target = target.slice(0, pipe);
    const hash = target.indexOf('#');
    if (hash !== -1) target = target.slice(0, hash);
    target = (target.trim().split('/').pop() ?? '').replace(/\.md$/i, '').trim();
    if (!target || /^book:/i.test(match[1].trim()) || found.includes(target)) continue;
    found.push(target);
  }
  return found;
}

/** 主题总结的所属：属于哪个主题（get_relation_map 的候选事实也用这句） */
export function topicOwnerText(topics: readonly string[], lang: McpUiLanguage): string {
  if (lang === 'en') return topics.length ? `in topic ${topics.join(', ')}` : 'not in any topic';
  return topics.length ? `属于 ${topics.join('、')} 主题` : '不属于任何主题';
}

/** 只属于一个主题、所属看 topicNames 的三类页面（主题总结 / 概念 / 实体）；总结页与摘录挂在原文上 */
export function ownedByTopic(page: Pick<McpWikiPage, 'type'>): boolean {
  return page.type === 'output' || page.type === 'concept' || page.type === 'entity';
}

/** 挂在原文上的页面的所属：挂在哪几份原文上 */
export function bookOwnerText(titles: readonly string[], lang: McpUiLanguage): string {
  if (lang === 'en') return titles.length ? `attached to ${titles.map(title => `"${title}"`).join(', ')}` : 'not attached to any source';
  return titles.length ? `挂在${titles.map(title => `《${title}》`).join('')}上` : '没挂原文';
}

const relationNames = (page: McpWikiPage) => [
  ...page.relations.parent,
  ...page.relations.children,
  ...page.relations.related,
  ...page.relations.dependsOn,
  ...page.relations.conflictsWith,
];

/**
 * 一张 wiki 页面的候选事实：所属（主题页说主题，其余说挂在哪份原文上）、关联（自己页头的关系、
 * 别的页头里指向它的关系、正文里的链接）、修改时间与正文。readBody 给的是去掉页头的正文。
 */
export async function wikiPageFacts(
  page: McpWikiPage,
  pages: readonly McpWikiPage[],
  books: readonly McpBook[],
  readBody?: (page: McpWikiPage) => Promise<string>,
  lang: McpUiLanguage = 'zh',
): Promise<CandidateFacts> {
  let owner: string | undefined;
  if (ownedByTopic(page)) {
    owner = topicOwnerText(page.topicNames ?? [], lang);
  } else if (page.type !== 'question') {
    const ids = [...new Set([...(page.bookId ? [page.bookId] : []), ...(page.bookIds ?? [])])];
    const titles = ids
      .map(id => books.find(book => book.id === id)?.title)
      .filter((title): title is string => Boolean(title));
    owner = bookOwnerText(titles, lang);
  }

  const body = readBody ? await readBody(page).catch(() => undefined) : undefined;
  const self = norm(page.title);
  const seen = new Set<string>();
  const related: string[] = [];
  const add = (title: string) => {
    const key = norm(title);
    if (!key || key === self || seen.has(key)) return;
    seen.add(key);
    related.push(title);
  };
  relationNames(page).forEach(add);
  for (const other of pages) {
    if (other !== page && relationNames(other).some(name => norm(name) === self)) add(other.title);
  }
  if (body) wikiLinks(body).forEach(add);

  return { owner, related, updatedAt: page.updatedAt, body };
}
