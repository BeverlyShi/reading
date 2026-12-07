/**
 * mcpBridge/topicDeps.ts — 主题与页面那几件工具（browse_topics / manage_topics / manage_files /
 * edit_page）的生产取数与写入依赖：wiki 页面索引与读盘、关系地图、主题写入、文件写入、页面写入。
 * 从 mcpBridgeService.ts 原样搬出（2026-12 拆分，行为不变）；分发与回执仍在 mcpBridgeService.ts。
 */

import { McpToolError, type McpToolDeps } from '@reading/core/tools';
import type { QuestionStatus } from '../wiki/frontmatter';
import { pageTitleOfRel } from '../wiki/wikiLayout';
import { noteWikiWrite, refreshWiki, wikiIndexNow, wikiRoot } from './shared';

/**
 * 撞写防护（任务 14a）：工具读过的页记下读到的指纹，写回时盘上已经不是那一版（用户在编辑器里接着改了、
 * 或别的助手写过）就拒绝，让模型重新读再改，不拿旧稿盖掉别人刚写的。没读过就写（整页新写）不拦。
 * 工具搬进服务执行后（任务 14b）改由服务的 pages.write 带 baseHash 做。
 */
const readHashes = new Map<string, string>();

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** 页面 rel → 标题（文件名去扩展名；新布局的主题页是文件夹名） */
const pageTitleOf = pageTitleOfRel;

/** 建页要避开的名字：索引里的页面 + 文件树上的文件（外部刚建、还没进索引的那些） */
async function takenPageNames(): Promise<{ titles: string[]; rels: string[] }> {
  const index = (await import('../../stores/wikiIndexStore')).useWikiIndexStore.getState().index;
  const tree = (await import('../../stores/wikiStore')).useWikiStore.getState().tree ?? [];
  const { treeFileTitles } = await import('../topics/pageFiles');
  return {
    titles: [...[...index.byRel.values()].map(page => page.title), ...treeFileTitles(tree)],
    rels: [...index.byRel.keys(), ...tree.map(entry => entry.relPath)],
  };
}

/**
 * 建页之后把正文写进去：app 内的几个建页函数只落页头（空正文），
 * 页面挂多份原文也在这一次写完，免得为 MCP 另起一套落盘。
 */
async function fillNewPage(root: string, rel: string, body: string, bookIds?: string[]): Promise<void> {
  const wiki = await import('../wiki/wikiService');
  const text = await wiki.readFile(root, rel);
  const head = bookIds && bookIds.length > 1
    ? (await import('../wiki/frontmatter')).setQuestionBookIds(text, bookIds)
    : text;
  if (!body.trim() && head === text) return;
  await wiki.writeFile(root, rel, `${head.replace(/\s*$/, '\n')}${body.trim() ? `\n${body.trim()}\n` : '\n'}`);
}

/** 主题与页面那几件依赖（拼进 productionMcpToolDeps） */
export const topicMcpToolDeps = {
  // wiki：页面索引已经在内存里（窗口获焦时全量重建），工具只取它的子集；
  // 索引还空着（app 刚起来、还没建过）就先触发一次重建，别让模型拿到一个「知识库是空的」。
  // 主题的资料归属与主题总结的归属是单一归属的派生数（topicStats 那套口径，只看页头，与侧栏、
  // 资料列表同一份），在这里算好再交出去，core 不必自己再解析一遍。
  listWikiPages: async () => {
    const { useWikiIndexStore } = await import('../../stores/wikiIndexStore');
    if (useWikiIndexStore.getState().index.byRel.size === 0) {
      await useWikiIndexStore.getState().refresh();
    }
    const index = useWikiIndexStore.getState().index;
    const books = await (await import('../bookService')).getAllBooks();
    const { pageTopicRels, topicMaterialBookIds } = await import('../topics/topicStats');
    return [...index.byRel.values()].map(page => {
      return {
        rel: page.rel,
        type: page.type,
        title: page.title,
        status: page.status,
        bookId: page.bookId,
        bookIds: page.bookIds,
        ...(page.type === 'question' ? { materialBookIds: topicMaterialBookIds(page, books) } : {}),
        ...(page.type === 'output'
          ? {
            topicNames: pageTopicRels(page, index)
              .map(rel => index.byRel.get(rel)?.title)
              .filter((title): title is string => !!title),
          }
          : {}),
        updatedAt: page.mtimeMs,
      };
    });
  },
  readWikiPage: async rel => {
    const root = await wikiRoot();
    const text = await (await import('../wiki/wikiService')).readFile(root, rel);
    readHashes.set(`${root}\u0000${rel}`, await sha256(text));
    return text;
  },
  // 按路径列文件夹（不只 .md，带大小与修改时间）与替身（索引里的 sourceRefs）：browse_topics 按路径找文件用
  listWikiEntries: async (dirRel, recursive) =>
    (await import('../wiki/wikiService')).listDir(await wikiRoot(), dirRel, recursive),
  listAliases: async () =>
    [...((await wikiIndexNow()).sourceRefs ?? [])].map(([rel, bookId]) => ({ rel, bookId })),

  // 关系地图：建图的引擎是 app 内那份 relationMap.ts（与地图界面同一份），core 只拿结果算
  // 概览与邻域。索引空着先重建一次，同 listWikiPages 的理由——别让模型拿到一张空图。
  getRelationMap: async () => {
    const { useWikiIndexStore } = await import('../../stores/wikiIndexStore');
    if (useWikiIndexStore.getState().index.byRel.size === 0) {
      await useWikiIndexStore.getState().refresh();
    }
    const books = await (await import('../bookService')).getAllBooks();
    const { buildRelationMap } = await import('../wiki/relationMap');
    const graph = buildRelationMap(useWikiIndexStore.getState().index, books);
    return {
      // 节点里的 page / summary / 被引用次数是界面画图用的，工具用不上，不往外带
      nodes: graph.nodes.map(node => ({
        id: node.id,
        type: node.type,
        title: node.title,
        ...(node.bookId ? { bookId: node.bookId } : {}),
        available: node.available,
      })),
      edges: graph.edges.map(edge => ({
        source: edge.source,
        target: edge.target,
        relations: edge.relations,
      })),
    };
  },

  // 主题写入：一律复用 app 内「新建 / 改名 / 改状态 / 删除 / 放进主题」的那几条既有链路，
  // 不为 MCP 另写一套落盘。**绝不调 markUserEdit**（AI 写的靠 reconcile 对账认），
  // 定点改一行的那两件写完直接刷单页索引，不进自动保存那条防抖窗口。
  createTopic: async (name, status, intro) => {
    const root = await wikiRoot();
    const books = await import('../bookService');
    const rel = await (await import('../topics/createTopic'))
      .createTopicFile(root, name, status as QuestionStatus, [], { intro });
    // 表那一侧只为 books.topic_id 的归属服务：已经有同名行就复用，没有才登记一行
    const existing = (await books.getAllTopics()).find(topic => topic.name === name);
    const row = existing ?? await books.createTopic(name).catch(() => null);
    await refreshWiki();
    return { topicId: row?.id ?? null, rel };
  },
  renameTopic: async (topic, newName) => {
    const root = await wikiRoot();
    const { useWikiIndexStore } = await import('../../stores/wikiIndexStore');
    const index = useWikiIndexStore.getState().index;
    // 级联改的就是这些反链页，renameTopic 只回新 rel，数目在动手前数
    const backlinks = (index.backlinks.get(topic.rel) ?? []).filter(rel => rel !== topic.rel).length;
    const rel = await (await import('../topics/renameTopic')).renameTopic(root, index, topic.rel, newName);
    if (topic.topicId) {
      await (await import('../bookService')).renameTopic(topic.topicId, newName).catch(() => {
        /* 旧分组表改不动不影响主题本身（身份在文件上） */
      });
    }
    // 固定列表等按 rel 记的状态由 renameTopic 收尾时统一改键（relocate.rekeyRelState）
    await refreshWiki();
    return { rel, backlinks };
  },
  setTopicStatus: async (rel, status) => {
    const root = await wikiRoot();
    const wiki = await import('../wiki/wikiService');
    const { setQuestionStatus } = await import('../wiki/frontmatter');
    const text = await wiki.readFile(root, rel);
    await wiki.writeFile(root, rel, setQuestionStatus(text, status as QuestionStatus));
    // 「主题介绍.md」那一行的状态跟着改
    const { syncTopicIntroStatuses } = await import('../topics/topicIntro');
    const { pageTitleOfRel } = await import('../wiki/wikiLayout');
    await syncTopicIntroStatuses(root, [{ title: pageTitleOfRel(rel), status: status as QuestionStatus }])
      .catch(e => console.warn('[mcpBridge] failed to sync topic intro status, skipped:', rel, e));
    await noteWikiWrite(root, rel);
  },
  deleteTopic: async topic => {
    const root = await wikiRoot();
    const { useWikiIndexStore } = await import('../../stores/wikiIndexStore');
    const index = useWikiIndexStore.getState().index;
    const { isFolderTopicRel } = await import('../wiki/wikiLayout');
    // 影响面在动手前数：新布局删整个文件夹（里面的页面全删），存放在里面的资料有别的主题替身的交出去，其余回待整理
    let removedPages: number;
    let booksToInbox = 0;
    let booksHandedOver = 0;
    if (isFolderTopicRel(topic.rel)) {
      const dir = topic.rel.split('/')[0];
      removedPages = [...index.byRel.values()]
        .filter(page => page.rel !== topic.rel && page.rel.startsWith(`${dir}/`) && page.type !== 'question' && page.type !== 'excerpt')
        .length;
      const { refsOfBook } = await import('../sources/bookRefs');
      for (const [bookId, rel] of index.bookLocations ?? []) {
        if (!rel.startsWith(`${dir}/`)) continue;
        if (refsOfBook(index, bookId).some(ref => ref.split('/')[0] !== dir)) booksHandedOver += 1;
        else booksToInbox += 1;
      }
    } else {
      removedPages = (await import('../topics/topicStats')).exclusiveTopicOutputs(index, topic.rel).length;
      const page = index.byRel.get(topic.rel);
      const books = await (await import('../bookService')).getAllBooks();
      booksToInbox = page ? (await import('../topics/topicStats')).exclusiveTopicBookIds(page, index, books).length : 0;
    }
    await (await import('../topics/deleteTopic')).deleteTopicFiles(root, index, topic.rel);
    // 表那一侧走 Rust 的单事务命令：删行 + 里面的资料回未归类（资料本体不动）
    if (topic.topicId) await (await import('../bookService')).deleteTopic(topic.topicId);
    (await import('../../stores/topicPinsStore')).useTopicPinsStore.getState().removeRel(root, topic.rel);
    await refreshWiki();
    return { removedPages, booksToInbox, booksHandedOver };
  },

  // 文件写入（manage_files）：一律走 topicFileOps（左栏同一份规则），书库从库里现取，写完刷新文件树与索引
  makeWikiFolder: async (dirRel, name) => {
    const root = await wikiRoot();
    const ops = await import('../topics/topicFileOps');
    const rel = await ops.makeFolder(root, dirRel, name, { exact: true }, { books: await (await import('../bookService')).getAllBooks() });
    await refreshWiki();
    return rel;
  },
  moveWikiEntries: async (entries, targetDir) => {
    const root = await wikiRoot();
    const ops = await import('../topics/topicFileOps');
    const { results } = await ops.moveEntries(root, await wikiIndexNow(), entries, targetDir, { books: await (await import('../bookService')).getAllBooks() });
    await refreshWiki();
    return results;
  },
  renameWikiEntry: async (entry, newName) => {
    const root = await wikiRoot();
    const ops = await import('../topics/topicFileOps');
    const { useWikiStore } = await import('../../stores/wikiStore');
    const result = await ops.renameEntry(root, await wikiIndexNow(), entry, newName, {
      // 正开着这一页的编辑器先知道盘上要变了（撞写防护），同 app 内改名
      beforeWrite: async rel => { useWikiStore.getState().noteExternalWrite(rel); },
    }, { books: await (await import('../bookService')).getAllBooks() });
    await refreshWiki();
    return result;
  },
  deleteWikiEntries: async (entries, { withContents }) => {
    const root = await wikiRoot();
    const ops = await import('../topics/topicFileOps');
    // 资料没有别的主题在用就真删（deleteUnusedBooks 默认）：用户点名删的，工具不再弹确认
    const results = await ops.deleteEntries(root, await wikiIndexNow(), entries, { withContents }, { books: await (await import('../bookService')).getAllBooks() });
    await refreshWiki();
    return results.map(({ content: _content, ...rest }) => rest);
  },
  addAliases: async (bookIds, destDir) => {
    const root = await wikiRoot();
    const ops = await import('../topics/topicFileOps');
    const books = await (await import('../bookService')).getAllBooks();
    const out: Array<{ target: string; status: 'created' | 'exists' | 'failed'; rel?: string; reason?: string }> = [];
    for (const bookId of bookIds) {
      try {
        const book = books.find(item => item.id === bookId);
        // i18n-exception: 返回给 Claude 的 MCP 结果
        if (!book) throw new Error(`书库里没有这份资料（${bookId}）`);
        const { rel, created } = await ops.addAlias(root, book, destDir, await wikiIndexNow());
        out.push({ target: bookId, status: created ? 'created' : 'exists', rel });
        if (created) await refreshWiki();
      } catch (e) {
        out.push({ target: bookId, status: 'failed', reason: e instanceof Error ? e.message : String(e) });
      }
    }
    return out;
  },
  removeAliases: async rels => {
    const root = await wikiRoot();
    const ops = await import('../topics/topicFileOps');
    const out: Array<{ target: string; status: 'removed' | 'failed'; reason?: string }> = [];
    for (const rel of rels) {
      try {
        await ops.removeAlias(root, rel);
        out.push({ target: rel, status: 'removed' });
      } catch (e) {
        out.push({ target: rel, status: 'failed', reason: e instanceof Error ? e.message : String(e) });
      }
    }
    await refreshWiki();
    return out;
  },

  // 页面写入：建页复用 app 内的既有链路（主题里的页面；遗留的内容总结落 sources/ 等迁移转走），正文与页头
  // 由 wikiService.writeFile 落盘（默认 git 提交）。**绝不调 markUserEdit**——建页函数那一步
  // 由 attribution: 'none' 跳过，AI 写的靠 reconcile 对账认。写完刷单页索引并通知编辑器。
  createWikiPage: async ({ kind, title, topic, dir, bookId, body }) => {
    const root = await wikiRoot();
    const taken = await takenPageNames();
    const knowledge = await import('../topics/pageFiles');
    let rel: string;
    if (kind === 'output') {
      rel = await (await import('../topics/createOutput'))
        .createTopicOutput(root, topic ?? '', taken.rels, { name: title, attribution: 'none', ...(dir ? { dirRel: dir } : {}) });
    } else if (kind === 'source' && (await import('../wiki/wikiLayoutFlag')).isWikiLayoutV2(root)) {
      // 新布局没有 sources/（也不再有迁去 输出/ 的那一步）：直接落成这本书所在主题里的一篇总结，开头一行书引用
      const index = await wikiIndexNow();
      const topicRel = (await import('../wiki/topicBookIndex')).buildBookTopicIndex(index).get(bookId ?? '')?.[0];
      const book = (await (await import('../bookService')).getAllBooks()).find(item => item.id === bookId);
      const { bookCitationRaw } = await import('../wiki/bookReference');
      rel = await (await import('../topics/createOutput')).createTopicOutput(
        root, (topicRel ? index.byRel.get(topicRel)?.title : '') ?? '', taken.rels,
        { name: (await import('../sources/sourceFiles')).safeFileName(title || book?.title || ''), body: bookId ? `${bookCitationRaw(bookId)}\n` : '', attribution: 'none' },
      );
    } else {
      const book = (await (await import('../bookService')).getAllBooks()).find(item => item.id === bookId);
      rel = await knowledge.createLegacySourcePage(root, {
        bookId: bookId ?? '',
        bookTitle: book?.title ?? knowledge.untitledBookPageName(),
        takenTitles: taken.titles,
        attribution: 'none',
      });
    }
    await fillNewPage(root, rel, body);
    // 新文件进不了单页增量（索引里还没有它），走一次全量重建，同 app 内新建页面那几个入口
    await refreshWiki();
    return { rel, title: pageTitleOf(rel) };
  },
  writeWikiPage: async (rel, content) => {
    const root = await wikiRoot();
    const wiki = await import('../wiki/wikiService');
    const key = `${root}\u0000${rel}`;
    const base = readHashes.get(key);
    if (base !== undefined) {
      const current = await wiki.readFile(root, rel).then(sha256, () => null);
      if (current !== base) {
        readHashes.delete(key);
        const { message } = await import('@reading/core/wikiWrite/messages');
        // i18n-exception: 返回给 Claude 的 MCP 结果
        throw new McpToolError(message('zh', 'conflict', { rel }));
      }
    }
    await wiki.writeFile(root, rel, content);
    readHashes.set(key, await sha256(content));
    await noteWikiWrite(root, rel);
  },
} satisfies Partial<McpToolDeps>;
