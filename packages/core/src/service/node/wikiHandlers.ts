/**
 * 契约里以 wiki 索引为数据源的查询：pages.*（除写入）、topics.*（除写入）、files.aliases，外加 system.setWikiRoot。
 * 数据都来自服务里的 WikiIndexService（任务 9a）；写入类（pages.create / write、topics.create / rename …）随任务 14 搬进来。
 */
import type { ChangeBus, PartialHandlers } from '../../api/client.js';
import { ApiError } from '../../api/protocol.js';
import type { PageMeta } from '../../api/schema.js';
import type { SqlExecutor } from '../../db/types.js';
import { settingsRepo } from '../settings.js';
import type { WikiIndexService } from './wikiIndex.js';

function underDir(rel: string, dir: string): boolean {
  const d = dir.replace(/^\/+|\/+$/g, '');
  return d === '' || rel.startsWith(`${d}/`);
}

function hasBook(page: PageMeta, bookId: string): boolean {
  return page.bookId === bookId
    || page.bookIds.includes(bookId)
    || Object.values(page.referenceBooks).includes(bookId)
    || Object.prototype.hasOwnProperty.call(page.referenceBooks, bookId);
}

/** 页面在哪个主题名下：页头 topic（新布局由所在文件夹推出），主题页自己就是那个主题 */
function topicNameOf(page: PageMeta): string | null {
  return page.type === 'question' ? page.title : page.topic;
}

export function createWikiHandlers(deps: { wiki: WikiIndexService; db: SqlExecutor; bus: ChangeBus }): PartialHandlers {
  const { wiki, db, bus } = deps;
  const settings = settingsRepo(db);

  const bookRelPaths = async (bookId?: string) => {
    const rows = await db.select<Array<{ id: string; rel_path: string | null }>>(
      bookId ? 'SELECT id, rel_path FROM books WHERE id = ?' : 'SELECT id, rel_path FROM books',
      bookId ? [bookId] : [],
    );
    return rows;
  };

  return {
    'pages.snapshot': async () => wiki.snapshot(),
    'pages.refresh': async ({ rels }) => ({ seq: await wiki.refresh(rels) }),
    'pages.get': async ({ rel }) => wiki.page(rel),
    'pages.getMany': async ({ rels }) => {
      const out: PageMeta[] = [];
      for (const rel of rels) {
        const page = await wiki.page(rel);
        if (page) out.push(page);
      }
      return out;
    },
    'pages.list': async ({ type, topic, dir, bookId }) => {
      const pages = await wiki.allPages();
      return pages.filter(page =>
        (type === undefined || page.type === type)
        && (topic === undefined || topicNameOf(page) === topic)
        && (dir === undefined || underDir(page.rel, dir))
        && (bookId === undefined || hasBook(page, bookId)));
    },
    'pages.read': async ({ rel }) => {
      const page = await wiki.read(rel);
      if (!page) throw new ApiError('not_found', `页面不存在：${rel}`);
      return page;
    },
    'pages.backlinks': async ({ rel }) => wiki.backlinksOf(rel),
    'pages.nameIndex': async () => wiki.nameIndex(),

    'topics.list': async () => wiki.topicList(),
    'topics.get': async ({ rel }) => wiki.topic(rel),
    'topics.ofBook': async ({ bookId }) => {
      await wiki.ready;
      const [row] = await bookRelPaths(bookId);
      const homeRel = row?.rel_path ? wiki.topicRelOfPath(row.rel_path) : null;
      const aliasRels = new Set<string>();
      for (const alias of await wiki.aliases()) {
        if (alias.bookId !== bookId) continue;
        const rel = wiki.topicRelOfPath(alias.rel);
        if (rel && rel !== homeRel) aliasRels.add(rel);
      }
      return {
        home: homeRel ? await wiki.topicRef(homeRel) : null,
        aliases: await Promise.all([...aliasRels].sort().map(rel => wiki.topicRef(rel))),
      };
    },
    'topics.ofBooks': async () => {
      await wiki.ready;
      const out: Record<string, string | null> = {};
      for (const row of await bookRelPaths()) out[row.id] = row.rel_path ? wiki.topicRelOfPath(row.rel_path) : null;
      return out;
    },
    'topics.intro': async () => wiki.intro(),
    'topics.summaries': async () => wiki.summaries(),

    'files.aliases': async () => wiki.aliases(),

    'system.setWikiRoot': async ({ path }, ctx) => {
      await settings.set('wiki_root', path);
      // 先换根重建完（发 resync(all)），再发设置变更：订阅者看到新根时索引已经是新根的
      await wiki.setRoot(path, 'all');
      bus.publish(ctx.origin, ctx.requestId, [{ entity: 'setting', op: 'upsert', key: 'wiki_root', value: path }]);
      return null;
    },
  };
}
