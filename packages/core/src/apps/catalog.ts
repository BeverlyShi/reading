/**
 * apps/catalog.ts — 内置应用的目录：助手和 app 两边认识应用都靠它（没有 React，两边都能引）。
 *
 * 每个应用一条：id（同 reading-app 围栏里的 app）、中英名字、一句「什么时候该用我」、搜索别名、给助手的工具。
 * app 侧的应用说明书（src/apps/<应用>/manifest.ts）的名字、说明、别名从这里取，两边不会写岔。
 *
 * 助手那边的规矩（见 packages/agent/src/extensions/apps.ts）：应用的工具是真工具、带完整参数，但一开始不声明给模型；
 * 应用「在场」（当前页面里放着它、或右侧面板开着它）时自动加上，不在场先 find_app / open_app。
 * 工具名一律以应用 id 开头加下划线（notes_list），助手侧靠前缀认出它属于哪个应用。
 */

import type { Bilingual } from '../tools/lang.js';

type Lang = 'zh' | 'en';

/** 一个参数：只用到字符串，够便签这类应用用 */
export interface AppToolParam {
  type: 'string';
  description: Bilingual;
  required?: boolean;
}

export interface AppToolSpec {
  /** 以应用 id 开头：notes_list */
  name: string;
  description: Bilingual;
  params: Record<string, AppToolParam>;
  /** 同 MCP 工具注解：readOnlyHint 只读；destructiveHint 会删 / 覆盖数据，助手调用前先问用户 */
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
  /** 参数容易用岔时给一两行例子 */
  guidelines?: Bilingual<string[]>;
  /** destructiveHint 的工具问用户时的那句话；{label} 换成被操作的对象（便签开头几个字） */
  confirm?: Bilingual;
}

export interface AppCatalogEntry {
  /** [a-z0-9-]，同 reading-app 围栏里的 app */
  id: string;
  name: Bilingual;
  /** 一句「什么时候该用我」：助手靠它找应用，写准 */
  description: Bilingual;
  /** 搜索别名（中英文、拼音首字母） */
  keywords: string[];
  tools: AppToolSpec[];
}

const PAGE_HINT: Bilingual = {
  zh: '页面：current = 用户正在看的页面（默认）；也可以填 wiki 页面的相对路径',
  en: 'Page: current = the page the user is looking at (default); or a wiki page path',
};

/** 内置应用，顺序即系统提示词「应用」一节与模块库里的顺序 */
export const APP_CATALOG: readonly AppCatalogEntry[] = [
  {
    id: 'notes',
    name: { zh: '便签', en: 'Notes' },
    description: {
      zh: '记下零散的想法、待办和备忘，按页面归类。用户说「记一下」「备忘」「记到便签里」时用。',
      en: 'Jot down loose thoughts, to-dos and reminders, filed by page. Use it when the user says "note this", "remind me" or "add to notes".',
    },
    keywords: ['便签', '笔记', '备忘', '备忘录', '待办', '记一下', 'bq', 'notes', 'note', 'memo', 'todo'],
    tools: [
      {
        name: 'notes_list',
        description: {
          zh: '列出便签：每条带 id、正文、所属页面、是不是助手写的。',
          en: 'List notes: each with id, text, page, and whether the assistant wrote it.',
        },
        params: {
          page: {
            type: 'string',
            description: {
              zh: `${PAGE_HINT.zh}；all = 所有页面的便签`,
              en: `${PAGE_HINT.en}; all = notes from every page`,
            },
          },
        },
        annotations: { readOnlyHint: true },
        guidelines: {
          zh: ['notes_list 不填 page 只看当前页面的；用户问「我记过什么」不限页面时填 page: "all"'],
          en: ['notes_list without page lists only the current page; when the user asks "what have I noted" in general, pass page: "all"'],
        },
      },
      {
        name: 'notes_add',
        description: {
          zh: '新记一条便签，记成助手写的。',
          en: 'Add a note, marked as written by the assistant.',
        },
        params: {
          text: { type: 'string', required: true, description: { zh: '便签正文', en: 'Note text' } },
          page: {
            type: 'string',
            description: {
              zh: `${PAGE_HINT.zh}；none = 不归到任何页面`,
              en: `${PAGE_HINT.en}; none = not filed under any page`,
            },
          },
        },
        guidelines: {
          zh: ['notes_add 默认记到当前页面；用户说「随手记一下」、和当前页面无关时填 page: "none"'],
          en: ['notes_add files the note under the current page by default; pass page: "none" when it has nothing to do with that page'],
        },
      },
      {
        name: 'notes_update',
        description: {
          zh: '改一条便签的正文（整条替换）。id 用 notes_list 查。',
          en: 'Replace the text of a note. Get the id from notes_list.',
        },
        params: {
          id: { type: 'string', required: true, description: { zh: '便签 id', en: 'Note id' } },
          text: { type: 'string', required: true, description: { zh: '新的正文', en: 'New text' } },
        },
      },
      {
        name: 'notes_delete',
        description: {
          zh: '删掉一条便签。删之前会先问用户。id 用 notes_list 查。',
          en: 'Delete a note. The user is asked first. Get the id from notes_list.',
        },
        params: {
          id: { type: 'string', required: true, description: { zh: '便签 id', en: 'Note id' } },
        },
        annotations: { destructiveHint: true },
        confirm: { zh: '助手要删除便签：{label}', en: 'The assistant wants to delete a note: {label}' },
      },
    ],
  },
];

export function appCatalogEntry(id: string): AppCatalogEntry | undefined {
  return APP_CATALOG.find(app => app.id === id);
}

/** 工具名 → 它属于的应用与工具说明 */
export function appToolSpec(toolName: string): { app: AppCatalogEntry; tool: AppToolSpec } | undefined {
  for (const app of APP_CATALOG) {
    const tool = app.tools.find(item => item.name === toolName);
    if (tool) return { app, tool };
  }
  return undefined;
}

/** 参数 → JSON Schema（同 core 工具的 inputSchema 口径） */
export function appToolInputSchema(tool: AppToolSpec, lang: Lang): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [key, param] of Object.entries(tool.params)) {
    properties[key] = { type: param.type, description: param.description[lang] };
    if (param.required) required.push(key);
  }
  return { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false };
}

// ── 找应用 ───────────────────────────────────────────────────────────────────

const CJK = /[㐀-鿿豈-﫿]/;
const CJK_RUN = /[㐀-鿿豈-﫿]+/g;
const LATIN_WORD = /[a-z0-9]+/g;

/** 英文虚词：说明里到处都是，不算命中 */
const LATIN_STOPWORDS = new Set([
  'a', 'an', 'and', 'or', 'the', 'to', 'of', 'by', 'it', 'is', 'in', 'on', 'for', 'with', 'when', 'use', 'user',
  'says', 'me', 'my', 'this', 'that', 'add', 'down', 'up',
]);

/**
 * 切词：连续的汉字切成重叠的两字词 + 单字（「记一下」→ 记一、一下、记、一、下），拉丁字母小写后按词切。
 * Pi 自带的 tool_search 会把汉字整个丢掉，所以自己切。
 */
export function tokenizeForSearch(text: string): { bigrams: string[]; chars: string[]; words: string[] } {
  const lower = text.toLowerCase();
  const bigrams: string[] = [];
  const chars: string[] = [];
  for (const run of lower.match(CJK_RUN) ?? []) {
    const list = Array.from(run);
    for (let i = 0; i < list.length; i++) {
      chars.push(list[i]);
      if (i + 1 < list.length) bigrams.push(list[i] + list[i + 1]);
    }
  }
  const words = (lower.replace(CJK_RUN, ' ').match(LATIN_WORD) ?? []).filter(word => !LATIN_STOPWORDS.has(word));
  return { bigrams: [...new Set(bigrams)], chars: [...new Set(chars)], words: [...new Set(words)] };
}

/** 至少这么多分才算找到：单个说明里的两字词（1 分）不够，免得「用户」「页面」这种泛词把应用带出来 */
const MIN_SCORE = 2;

function scoreApp(app: AppCatalogEntry, query: ReturnType<typeof tokenizeForSearch>): number {
  // 强字段：名字、别名、id；弱字段：一句说明
  const strong = [app.id, app.name.zh, app.name.en, ...app.keywords].join(' ').toLowerCase();
  const weak = [app.description.zh, app.description.en].join(' ').toLowerCase();
  const strongWords = new Set(strong.match(LATIN_WORD) ?? []);
  const weakWords = new Set(weak.match(LATIN_WORD) ?? []);
  let score = 0;
  for (const word of query.words) {
    if (strongWords.has(word)) score += 3;
    else if (word.length >= 3 && [...strongWords].some(w => w.startsWith(word) || (w.length >= 3 && word.startsWith(w)))) score += 2;
    else if (weakWords.has(word)) score += 1;
  }
  for (const bigram of query.bigrams) {
    if (strong.includes(bigram)) score += 3;
    else if (weak.includes(bigram)) score += 1;
  }
  // 单字只在名字、别名里算：说明里的「的」「下」「用」不该把应用带出来
  for (const char of query.chars) {
    if (CJK.test(char) && strong.includes(char)) score += 1;
  }
  return score;
}

/** 按关键词找应用：最多 limit 个，分高的在前，同分按目录顺序；都不像就是空 */
export function searchAppCatalog(query: string, limit = 5): AppCatalogEntry[] {
  const tokens = tokenizeForSearch(query);
  return APP_CATALOG
    .map((app, order) => ({ app, order, score: scoreApp(app, tokens) }))
    .filter(hit => hit.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score || a.order - b.order)
    .slice(0, limit)
    .map(hit => hit.app);
}
