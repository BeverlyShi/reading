/**
 * todoFile — 工作台首页待办的文件格式（工作台首页 · 批 2）。
 *
 * 待办落在 wiki 根的 `待办.md`（根目录 md 不进索引，见 wikiIndex.pageTypeOf），一行一条 Markdown 任务：
 *
 *   - [ ] 搞清楚 KV cache 为什么能省算力 [[主题名]]
 *   - [x] 对比两家的 skill 设计 [[主题名]] ✅ 2026-10-02 #随主题
 *   - [x] 把上周的文档导出给同事 ✅ 2026-09-30
 *
 * 文件顺序 = 显示顺序，新加的插在第一条待办之前。主题链接写 `[[标题]]`，与 agent 规范、文档页头
 * relations.parent 同一写法，主题改名时 renameTopic 的 rewriteTopicLinksInText 原样认得；
 * 同名主题解析不到自己时才退回带目录的 `[[questions/…/标题]]`。完成日期 `✅ YYYY-MM-DD` 照
 * Obsidian Tasks 的约定，随主题自动完成的再加 `#随主题`，没有就是手动完成。
 *
 * 解析要宽容：认不出的行（空行、标题、段落、围栏里的、`- [-]` 之类别家状态、缩进的子项）原样保留，
 * 位置不变。待办行本身没动过也按原文写回，所以「解析再写回」逐字节不变；动过的那一行才按规范格式重排。
 * 行尾的链接 / ✅ 日期 / `#随主题` 从后往前剥（顺序不限，各剥一次），剩下的都是待办文字。
 */

import { resolveName, type WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { pageTitleOfRel } from '@/services/wiki/wikiLayout';
import { WIKI_LINK_INNER } from '@reading/core/wikiMarkup';

/** 待办文件在 wiki 根下的 rel */
// i18n-exception: 落盘的文件名，新用户按语言起名放到批 3
export const TODO_FILE_REL = '待办.md';

/** 随主题自动完成的标记 */
// i18n-exception: 待办文件里的标记，解析规则
export const VIA_TOPIC_TAG = '#随主题';

export interface TodoItem {
  /** 一次加载周期内稳定；不落盘 */
  id: string;
  text: string;
  done: boolean;
  /** `[[…]]` 里面那段，原样（可能带目录、别名）；没关联为 null */
  link: string | null;
  /** 完成日期 YYYY-MM-DD；未完成或没写为 null */
  doneDate: string | null;
  /** 随主题自动完成（行尾带 `#随主题`） */
  viaTopic: boolean;
  /** 在文件里的行号（0 起） */
  line: number;
}

type TodoFields = Omit<TodoItem, 'id' | 'line'>;

export type TodoLine =
  | { kind: 'todo'; id: string; fields: TodoFields; bullet: string; raw: string; eol: string }
  | { kind: 'other'; raw: string; eol: string };

export interface TodoDoc {
  lines: TodoLine[];
  /** 新行用的换行符：跟文件里第一个换行符走，没有就用 `\n` */
  eol: string;
  bom: string;
}

const FENCE = /^[ \t]*(`{3,}|~{3,})/;
const TASK = /^([-*+])[ \t]+\[([ xX])\](?:[ \t]+(.*?))?[ \t]*$/;
// i18n-exception: 待办解析规则
const TAIL_VIA = /(?:^|[ \t]+)#随主题$/;
const TAIL_DATE = /(?:^|[ \t]+)✅\uFE0F?[ \t]*(\d{4}-\d{2}-\d{2})$/;
const TAIL_LINK = new RegExp(String.raw`(?:^|[ \t]+)\[\[(${WIKI_LINK_INNER})\]\]$`);

/** 一行任务的正文段（复选框之后）：行尾标记各剥一次，顺序不限 */
function parseBody(body: string): Omit<TodoFields, 'done'> {
  let rest = body.trimEnd();
  let link: string | null = null;
  let doneDate: string | null = null;
  let viaTopic = false;
  for (;;) {
    let m: RegExpExecArray | null;
    if (!viaTopic && (m = TAIL_VIA.exec(rest))) { viaTopic = true; rest = rest.slice(0, m.index).trimEnd(); continue; }
    if (doneDate === null && (m = TAIL_DATE.exec(rest))) { doneDate = m[1]; rest = rest.slice(0, m.index).trimEnd(); continue; }
    if (link === null && (m = TAIL_LINK.exec(rest))) { link = m[1]; rest = rest.slice(0, m.index).trimEnd(); continue; }
    break;
  }
  return { text: rest.trim(), link, doneDate, viaTopic };
}

/** 规范格式的一行：`- [x] 文字 [[链接]] ✅ 日期 #随主题` */
export function formatTodoLine(fields: TodoFields, bullet = '-'): string {
  const parts = [`${bullet} [${fields.done ? 'x' : ' '}]`];
  if (fields.text) parts.push(fields.text);
  if (fields.link) parts.push(`[[${fields.link}]]`);
  if (fields.doneDate) parts.push(`✅ ${fields.doneDate}`);
  if (fields.viaTopic) parts.push(VIA_TOPIC_TAG);
  return parts.join(' ');
}

/** 默认 id：行内容 + 同内容的第几条。纯解析用；store 会换成会话内稳定的 id（见 rebaseTodoIds） */
function contentIdMaker() {
  const seen = new Map<string, number>();
  return (raw: string) => {
    const n = seen.get(raw) ?? 0;
    seen.set(raw, n + 1);
    return `${n}:${raw}`;
  };
}

/** 解析全文。文件不存在当空串传进来即可 */
export function parseTodos(md: string): TodoDoc {
  const bom = md.startsWith('\uFEFF') ? '\uFEFF' : '';
  const parts = (bom ? md.slice(1) : md).split(/(\r?\n)/);
  const eol = parts[1] ?? '\n';
  const makeId = contentIdMaker();
  const lines: TodoLine[] = [];
  let fence: string | null = null;
  for (let i = 0; i < parts.length; i += 2) {
    const raw = parts[i];
    const lineEol = parts[i + 1] ?? '';
    const fm = FENCE.exec(raw);
    if (fence) {
      if (fm && fm[1][0] === fence[0] && fm[1].length >= fence.length) fence = null;
      lines.push({ kind: 'other', raw, eol: lineEol });
      continue;
    }
    if (fm) { fence = fm[1]; lines.push({ kind: 'other', raw, eol: lineEol }); continue; }
    const m = TASK.exec(raw);
    const body = m ? parseBody(m[3] ?? '') : null;
    if (!m || !body || (!body.text && !body.link)) {
      lines.push({ kind: 'other', raw, eol: lineEol });
      continue;
    }
    lines.push({
      kind: 'todo',
      id: makeId(raw),
      fields: { ...body, done: m[2] !== ' ' },
      bullet: m[1],
      raw,
      eol: lineEol,
    });
  }
  return { lines, eol, bom };
}

export function serializeTodos(doc: TodoDoc): string {
  return doc.bom + doc.lines.map(line => line.raw + line.eol).join('');
}

/** 文件顺序的待办条目 */
export function todosOf(doc: TodoDoc): TodoItem[] {
  const items: TodoItem[] = [];
  doc.lines.forEach((line, i) => {
    if (line.kind === 'todo') items.push({ id: line.id, ...line.fields, line: i });
  });
  return items;
}

/**
 * 重新解析（外部改过文件、或重读）后把上一版的 id 接过来：内容相同的行按出现顺序一一对上，
 * 对不上的给新 id。这样界面手里的 id 在自己的改动和外部的无关改动之后都还认得。
 */
export function rebaseTodoIds(prev: TodoDoc | null, next: TodoDoc, makeId: () => string): TodoDoc {
  const pool = new Map<string, string[]>();
  for (const line of prev?.lines ?? []) {
    if (line.kind !== 'todo') continue;
    const ids = pool.get(line.raw);
    if (ids) ids.push(line.id);
    else pool.set(line.raw, [line.id]);
  }
  return {
    ...next,
    lines: next.lines.map(line => line.kind === 'todo'
      ? { ...line, id: pool.get(line.raw)?.shift() ?? makeId() }
      : line),
  };
}

/** 一行文字收成单行：换行折成空格，首尾空白去掉 */
export function normalizeTodoText(text: string): string {
  return text.replace(/\s*\r?\n\s*/g, ' ').trim();
}

/** 新条目插在第一条待办之前；还没有待办就接在文末（文末有换行的话接在它后面） */
export function insertTodo(doc: TodoDoc, id: string, fields: TodoFields): TodoDoc {
  const raw = formatTodoLine(fields);
  const lines = doc.lines.slice();
  const first = lines.findIndex(line => line.kind === 'todo');
  if (first !== -1) {
    lines.splice(first, 0, { kind: 'todo', id, fields, bullet: '-', raw, eol: doc.eol });
    return { ...doc, lines };
  }
  const last = lines[lines.length - 1];
  if (last && last.raw === '' && last.eol === '') {
    // 末尾那个空段 = 「最后一个换行之后」（空文件也是它）：插在它前面，文件照旧以换行结尾
    lines.splice(lines.length - 1, 0, { kind: 'todo', id, fields, bullet: '-', raw, eol: doc.eol });
  } else {
    if (last) lines[lines.length - 1] = { ...last, eol: doc.eol };
    lines.push({ kind: 'todo', id, fields, bullet: '-', raw, eol: '' });
  }
  return { ...doc, lines };
}

/** 改一条（按规范格式重排这一行，项目符号保留）；找不到返回 null */
export function updateTodo(doc: TodoDoc, id: string, patch: Partial<TodoFields>): TodoDoc | null {
  const at = doc.lines.findIndex(line => line.kind === 'todo' && line.id === id);
  if (at === -1) return null;
  const line = doc.lines[at] as Extract<TodoLine, { kind: 'todo' }>;
  const fields = { ...line.fields, ...patch };
  const raw = formatTodoLine(fields, line.bullet);
  if (raw === line.raw) return doc;
  const lines = doc.lines.slice();
  lines[at] = { ...line, fields, raw };
  return { ...doc, lines };
}

/** 删一条（连同它的换行）；找不到返回 null */
export function removeTodo(doc: TodoDoc, id: string): TodoDoc | null {
  const at = doc.lines.findIndex(line => line.kind === 'todo' && line.id === id);
  if (at === -1) return null;
  const lines = doc.lines.slice();
  const [removed] = lines.splice(at, 1);
  // 删的是没有换行收尾的最后一行：上一行接过「没有换行」，文件结尾的样子不变
  if (removed.eol === '' && at > 0) lines[at - 1] = { ...lines[at - 1], eol: '' };
  return { ...doc, lines };
}

/** 今天（本地时区）YYYY-MM-DD，与新建主题的 created_at 同一写法 */
export function todayString(d = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** 链接解析到的主题：按索引同一套名字解析（主题优先），解析到的不是主题页也算找不到（主题已删除） */
export function resolveTodoTopic(link: string | null, names: WikiNameIndex): WikiPage | null {
  if (!link) return null;
  const page = resolveName(names, link, 'question');
  return page?.type === 'question' ? page : null;
}

/**
 * 关联主题时写进 `[[…]]` 的那段：只写标题；标题会解析到另一个同名主题时才写不带 .md 的 rel。
 * 刚建好、索引还没刷到的主题（「开始研究」）照样写标题——新建主题本来就落在 questions/ 下且不重名。
 */
export function todoLinkFor(topicRel: string, names: WikiNameIndex): string {
  const title = pageTitleOfRel(topicRel);
  const hit = resolveName(names, title, 'question');
  return hit?.type === 'question' && hit.rel !== topicRel ? topicRel.replace(/\.md$/i, '') : title;
}
