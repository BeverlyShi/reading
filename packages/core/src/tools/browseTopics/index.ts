/**
 * tools/browseTopics.ts — browse_topics 的工具语义层：主题 tab 的唯一读入口。
 *
 * action 必传、四选一（工具面 V3 批 4）：list = 列清单（什么都不传 = 主题清单）、search = 关键词找、
 * read = 读一篇（资料与页面同一入口）、map = 以一篇为中心的关系图（原 get_relation_map，见 topicMap.ts）。
 * 模块写作规范已从这里下架，改成「交互模块写作规范」skill。这个 action 用不上的参数传了就忽略，
 * 并在返回里说清忽略了谁——模型偶尔会把上一轮的参数原样带上，静默忽略它只会让它以为答的是另一个问题。
 *
 * kind 四个固定值：主题 / 资料 / 页面 / 摘录。对外 output 与遗留的 source 页一律叫「页面」
 * （概念页 / 实体页已取消，并进页面）；旧值「原文」当资料、「总结」「概念」「实体」当页面，静默照认。
 *
 * 取数分两侧：**主题的真源是 wiki 里的主题文件**（question 页：新布局是主题文件夹里的 `主题.tiptap.json`，老布局在 questions/ 下），一个主题名下的
 * 资料 = 主题页头 book_ids（app 侧算好的 materialBookIds）。单一归属：一份资料只属于一个主题，
 * 正文里的 `[[book:…]]` 只是引用、不算归属；资料来自 books 表（两个宿主都读得到）。
 * wiki 页面来自 McpToolDeps 里带 `?` 的 listWikiPages / readWikiPage，那是 **app 独有的能力**
 * （wiki 业务代码全在前端）。字段缺席 = app 没开，四档各自降级并在返回里注明，不当故障报：
 * 降级时主题只能按合并前的旧分组表（topics + books.topic_id）列，用户后来新建的主题不在里面，
 * 所以返回里必须说清「可能与 app 里的主题不一致」。
 *
 * 纯函数，取数一律走 deps。
 */

import { readActionArg, ignoredArgsText, unusedArgs, missingArgError, asString, withIgnored, type ReadAction } from '../args.js';
import { pick } from '../lang.js';
import { topicMap } from '../topicMap.js';
import { type McpToolDeps } from '../types.js';
import { listArgs, list } from './list.js';
import { readByPath, readOne } from './read.js';
import { search } from './search.js';

// ── 入口 ────────────────────────────────────────────────────────────────────

/** 四个 action 与各自要传什么（缺了 / 写错时整张列给模型） */
const ACTIONS: readonly ReadAction[] = [
  {
    action: 'list',
    usage: {
      zh: '列清单：什么都不传 = 主题清单（status 可选），path = 这个位置里的文件夹与文件（type / recursive / offset 可选），'
        + 'topic = 一个主题的全貌，kind = 全库这一类（offset 翻页）',
      en: 'list: nothing = all Topics (status optional), path = the folders and files at that location (type / recursive / offset optional), '
        + 'topic = everything in one Topic, kind = that kind across the library (page with offset)',
    },
  },
  {
    action: 'search',
    usage: { zh: '关键词找，必传 query，path / type / topic / kind 可选', en: 'keyword search; query required, path / type / topic / kind optional' },
  },
  {
    action: 'read',
    usage: {
      zh: '读一个文件（资料或页面），必传 path 或 title（二选一），topic / kind / module / offset / max_chars / pages（只用于 PDF）可选',
      en: 'read one file (source or page); path or title required (one of them), topic / kind / module / offset / max_chars / pages (PDF only) optional',
    },
  },
  {
    action: 'map',
    usage: { zh: '以一篇为中心的关系图，必传 title，kind / hops 可选', en: 'relation graph around one item; title required, kind / hops optional' },
  },
];

/** 每个 action 认哪些参数，其余传了就忽略并注明（camelCase 是模型偶尔抄错的写法，照收） */
const ACTION_ARGS: Record<string, readonly string[]> = {
  search: ['query', 'topic', 'kind', 'path', 'type'],
  // page / book 是改名前的旧参数，当 title 的别名照收
  read: ['path', 'title', 'page', 'book', 'kind', 'topic', 'module', 'offset', 'max_chars', 'maxChars', 'pages'],
  // center 是 get_relation_map 时代的旧参数，当 title 的别名照收
  map: ['title', 'center', 'kind', 'hops'],
};

/** 缺必传参数时附一条照着就能调对的示例 */
const EXAMPLES: Record<string, Record<string, string>> = {
  search: { query: '{"action":"search","query":"注意力机制"}' },
  read: { 'path / title': '{"action":"read","path":"大模型评测/论文/Attention.pdf"}' },
  map: { title: '{"action":"map","title":"Transformer"}' },
};

/**
 * 主题这一侧的四个 action：列清单 → 关键词找 → 读一篇（含读模块源码）→ 关系图。
 * action 必传、不猜；用不上的参数传了就忽略并注明。
 */
export async function browseTopics(
  args: Record<string, unknown>,
  deps: McpToolDeps,
): Promise<unknown> {
  const lang = await deps.uiLanguage();
  const action = readActionArg('browse_topics', args, ACTIONS, lang);
  const used = action === 'list' ? listArgs(args) : ACTION_ARGS[action];
  const note = ignoredArgsText(action, unusedArgs(args, used), lang);
  const missing = (name: string) => missingArgError(action, name, EXAMPLES[action]?.[name] ?? '', lang);
  const need = (name: string) => {
    const value = asString(args[name]).trim();
    if (!value) throw missing(name);
    return value;
  };

  switch (action) {
    case 'map': {
      const title = asString(args.title).trim() || asString(args.center).trim();
      if (!title) throw missing('title');
      return withIgnored(topicMap(title, args, deps, lang), note);
    }
    case 'read': {
      const pathRef = asString(args.path).trim();
      // path 与 title 二选一：都传了按 path 认，title 算忽略；path 自带位置，topic 也用不上
      if (pathRef) {
        const used = ACTION_ARGS.read.filter(name => !['title', 'page', 'book', 'topic'].includes(name));
        const ignored = ignoredArgsText(action, unusedArgs(args, used), lang);
        return withIgnored(readByPath(pathRef, args, deps, lang), ignored);
      }
      const title = asString(args.title).trim();
      // 中转缓存着旧的工具清单，老对话还会传 page / book：当 title 的别名收下，并在返回里说一句
      const legacy = asString(args.page).trim() || asString(args.book).trim();
      if (!title && !legacy) throw missing('path / title');
      const result = withIgnored(readOne(title || legacy, args, deps, lang), note);
      if (title || !legacy) return result;
      const value = await result;
      return {
        ...(value as Record<string, unknown>),
        renamed: pick(lang, {
          zh: 'page / book 参数已改名 title，下次直接传 title。',
          en: 'The page / book parameters have been renamed to title; pass title next time.',
        }),
      };
    }
    case 'search':
      return withIgnored(search(need('query'), args, deps, lang), note);
    default:
      return withIgnored(list(args, deps, lang), note);
  }
}

export {
  BOOK_KIND, PAGE_TYPE_LABEL, bookById, bookLinkIds, bookShortId, canonicalKind, humanSize, isUncategorized, matchText,
  pageBookIds, pageMark, pageRanges, parsePagesArg, parseTerms, stripBlockIds, topicStatusLabel, topicStatusValue, wikiBody,
  type Snippet,
} from './shared.js';
