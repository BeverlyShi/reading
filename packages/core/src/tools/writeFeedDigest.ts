/**
 * tools/writeFeedDigest.ts — 速递的写入层：把一份信息速递写进 wiki 的 digests/。
 *
 * 工具面 V3 起不再单独暴露成工具，入口是 edit_page(action=create, kind=速递)（editPage.ts 把
 * body / date 原样交过来）。模型照「速递写作规范」skill 拿素材（check_feeds read digest 给窗口、list 按窗口拿条目）
 * 写好正文传进来，这里重新算一遍窗口（同一个 resolveDigestWindow，期间可能又到了新条目，角标以写入时的窗口为准），
 * 过 digestRules 的全部校验，通过后规范化、拼页头、落盘。不通过就抛 McpToolError、一个字都不写。
 *
 * 两个宿主同一份实现，分发与其它写工具不同（开发方案 §2.4）：app 开着转发给 app（落盘后订阅页立刻
 * 刷新），app 没开由无头进程直接写文件——速递不进 wiki 索引、是独立分区，无头写不会让索引过期，
 * 而定时任务跑的时候 app 大概率没开。
 *
 * 用户在 app 里改过那一天的速递也照样重写（工具面 V3 批 4）：页头的 edited_by_user 原样带过去，
 * app 按审查规则把这次改写和用户保存的快照比，改动处出批注给用户保留或撤销；回执里提醒模型告诉用户这一点。
 */

import { asString } from './args.js';
import { feedItemShortId } from './checkFeeds.js';
import { digestDateArg, digestRel, loadDigestWindow, parseDigestFile, serializeDigest } from './digest.js';
import { checkDigest, feedRefsOf } from './digestRules.js';
import { pick } from './lang.js';
import { McpToolError, type McpFeedItem, type McpToolDeps, type McpUiLanguage } from './types.js';

/** MCP 写入的速递记成定时任务生成；app 内置助手写的记 builtin（助手调工具时带上 generator: 'builtin'） */
const GENERATOR = 'claude-scheduled';
const BUILTIN_GENERATOR = 'builtin';

/** 重新算窗口、过 digestRules 的全部校验：不通过抛 McpToolError，通过给规范化后的正文与窗口 */
async function validateDigest(markdown: string, date: string, deps: McpToolDeps, now: number, lang: McpUiLanguage) {
  const digests = await deps.listDigests();
  const existing = digests.find(entry => entry.date === date);
  const { window, items } = await loadDigestWindow(date, digests, deps, now);
  const refs = feedRefsOf(markdown);
  const [folders, topics, summaries, matches] = await Promise.all([
    deps.listFeedFolders(),
    deps.listResearchTopics(),
    deps.listTopicSummaries(),
    Promise.all(refs.map(ref => deps.findFeedItemsByIdPrefix(ref))),
  ]);
  const feedMatches = new Map<string, McpFeedItem[]>(refs.map((ref, i) => [ref, matches[i]]));

  const body = checkDigest(markdown, {
    categories: [...new Set(folders.map(folder => folder.name))],
    topics,
    summaries,
    feedMatches,
    window,
    windowItemIds: new Set(items.map(item => item.id)),
    lang,
  });
  return { body, window, items, existing };
}

export async function writeFeedDigest(
  args: Record<string, unknown>,
  deps: McpToolDeps,
  now: number = Date.now(),
): Promise<unknown> {
  const lang = await deps.uiLanguage();
  const markdown = asString(args.markdown);
  if (!markdown.trim()) {
    throw new McpToolError(pick(lang, {
      zh: '缺少 body 参数：把速递正文（不含标题与页头）整篇传进来。',
      en: 'Missing the body parameter: pass the whole briefing body (without the title or frontmatter).',
    }));
  }
  const date = digestDateArg(args.date, now, lang);
  const { body, window, items, existing } = await validateDigest(markdown, date, deps, now, lang);
  const editedByUser = Boolean(existing?.meta.editedByUser);

  await deps.writeDigest(date, serializeDigest({
    date,
    windowStart: window.start,
    windowEnd: window.end,
    generatedAt: now,
    generator: args.generator === BUILTIN_GENERATOR ? BUILTIN_GENERATOR : GENERATOR,
    editedByUser,
  }, body));

  const cited = [...new Set([...body.matchAll(/\[\[feed:([^\]]+)\]\]/g)].map(match => match[1]))];
  return {
    date,
    path: digestRel(date),
    window_start: new Date(window.start).toISOString(),
    window_end: new Date(window.end).toISOString(),
    overwritten: Boolean(existing),
    cited_items: cited.map(feedItemShortId),
    window_items: items.length,
    ...(editedByUser ? { edited_by_user: true } : {}),
    note: pick(lang, {
      zh: `${existing ? '已覆盖这一天原来的速递。' : '已写入。'}打开 Reading 的 订阅 › 每日速递 就能看到。`
        + (editedByUser ? '用户改过这一天的速递：告诉用户，他改过的地方会以批注显示，可以逐条保留或撤销。' : ''),
      en: `${existing ? 'Replaced the existing briefing for that day.' : 'Written.'} Open Feeds › Daily digest in Reading to see it.`
        + (editedByUser ? ' The user had edited this day\'s briefing: tell them their changes show up as annotations they can keep or undo one by one.' : ''),
    }),
  };
}

/**
 * 文件工具（内置助手的 write / edit）写完 digests/<日期>.md 之后跑：页头剥掉只查正文，规则同上。
 * 通过就给 rewrite = 规范化后的全文（角标换成完整条目 ID、补齐页头，生成者记 builtin、沿用改前的 edited_by_user），
 * 由调用方写回；不通过给 problems（全部问题与改法），文件保持模型写的样子。
 */
export async function checkDigestFile(
  date: string,
  text: string,
  before: string | null,
  deps: McpToolDeps,
  now: number = Date.now(),
): Promise<{ problems: string[]; notes: string[]; rewrite?: string }> {
  const lang = await deps.uiLanguage();
  const markdown = parseDigestFile(text, date).body;
  const editedByUser = before ? parseDigestFile(before, date).meta.editedByUser : false;
  try {
    const { body, window } = await validateDigest(markdown, date, deps, now, lang);
    const rewrite = serializeDigest({
      date, windowStart: window.start, windowEnd: window.end, generatedAt: now, generator: BUILTIN_GENERATOR, editedByUser,
    }, body);
    const notes = editedByUser
      ? [pick(lang, {
        zh: '用户改过这一天的速递：告诉用户，他改过的地方会以批注显示，可以逐条保留或撤销。',
        en: 'The user had edited this day\'s briefing: tell them their changes show up as annotations they can keep or undo one by one.',
      })]
      : [];
    return { problems: [], notes, rewrite };
  } catch (e) {
    if (e instanceof McpToolError) return { problems: [e.message], notes: [] };
    throw e;
  }
}
