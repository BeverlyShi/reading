/**
 * 契约里的 wiki 写入命令（任务 14a）：pages.write / create / markReviewed、topics.create / rename / setStatus / delete、
 * files.mkdir / move / rename / delete / addAliases / removeAliases，外加 pages.relationMap 这个派生查询。
 *
 * 一条命令 = 规划（core/wikiWrite，读服务里的索引、文件树、书库、页面状态）→ 一个事务经意图日志执行（wikiTxn.ts）→
 * 动到的路径立刻进索引、按发起方发变更批次。命令排一条队，规划时看到的就是前一条命令之后的样子。
 *
 * pages.write 的撞写防护：baseHash 是调用方写之前读到的指纹，与盘上现在的不一致就拒绝（conflict）——
 * 助手读完一页、用户又在编辑器里改了，助手那次写就被挡下并得到提示；编辑器自动保存遇到助手刚写过同理，界面出撞写提示条。
 * commit: false 的写（编辑器自动保存）不当场提交 git，停笔 6 秒后同一个根统一提交一次。
 */
import { randomUUID } from 'node:crypto';

import type { ChangeBus, HandlerContext, PartialHandlers } from '../../api/client.js';
import { ApiError, type ApiErrorCode } from '../../api/protocol.js';
import type { QuestionStatus } from '../../wikiIndex/frontmatter.js';
import { buildRelationMap } from '../../wikiIndex/relationMap.js';
import { wikiCommit, wikiListTree, wikiReadFile } from '../../wiki/index.js';
import {
  aiEditStatements,
  hashText,
  localChangeRels,
  localChangeStatements,
  localChangesNeedRows,
  message,
  Planner,
  planAddAliases,
  planCreatePage,
  planCreateTopic,
  planDeleteEntries,
  planDeleteTopic,
  planMakeFolder,
  planMoveEntries,
  planRemoveAliases,
  planRenameEntry,
  planRenameTopic,
  planSetTopicStatus,
  restoreStateStatements,
  touchedRels,
  txnIsEmpty,
  userEditStatements,
  isSourceSnapshotText,
  WriteRuleError,
  type PageStateRow,
  type PlanContext,
  type TopicRow,
  type WikiTxn,
  type WriteLang,
} from '../../wikiWrite/index.js';
import { settingsRepo } from '../settings.js';
import type { DiagRecord } from './diagLog.js';
import type { IntentLog } from './intentLog.js';
import type { Repository } from './repository.js';
import type { WikiIndexService } from './wikiIndex.js';
import { runWikiTxn, WikiConflictError } from './wikiTxn.js';
import type { TurnTracker } from './checkpoints.js';
import { knownBooks, ReconciledMemory, reconcilePorts } from './externalReconcile.js';
import { planExternalChanges } from '../../wikiWrite/externalChanges.js';
import { planExternalReconcile } from '../../wikiWrite/externalReconcile.js';
import { applyRelMoves, topicDirsOfTree } from '../../wikiIndex/layout.js';

/** 停笔多久提交一次 git（同界面自动保存原来的口径） */
export const IDLE_COMMIT_MS = 6000;

export interface WikiWriteDeps {
  wiki: WikiIndexService;
  repo: Pick<Repository, 'db' | 'executeBatch' | 'exclusive'>;
  bus: ChangeBus;
  intents: IntentLog;
  note?: (r: DiagRecord) => void;
  /** 停笔提交的等待（测试改短） */
  idleCommitMs?: number;
  /** 助手每轮检查点（W3）：记助手动到的路径；有一轮在跑时助手的写入攒到收尾再提交 */
  turns?: TurnTracker;
}

const LAYOUT_V2_KEY_PREFIX = 'wiki_layout_v2_done:';

async function readOrNull(root: string, rel: string): Promise<string | null> {
  try {
    return await wikiReadFile(root, rel);
  } catch {
    return null;
  }
}

/** 规划期的规则失败 → 契约错误码（文字原样给用户 / 模型） */
function ruleError(e: WriteRuleError): ApiError {
  const code: ApiErrorCode = /已经存在|already exists|已有同名|这里已经有/.test(e.message)
    ? 'already_exists'
    : /找不到|Couldn’t find|书库里没有|not in the library/.test(e.message)
      ? 'not_found'
      : 'precondition_failed';
  return new ApiError(code, e.message);
}

export interface WikiWrites {
  handlers: PartialHandlers;
  /**
   * 服务自己发起的一条规划型写入（内容迁移用）：和写入命令排同一条队，批次记在 service 名下。
   * root 与服务当前的根对不上（换根还没换完）就抛错，不往别的根上写
   */
  runPlan<T>(root: string, message: string | null, plan: (p: Planner) => Promise<T>): Promise<T>;
  /** 以某个发起方跑一条规划型写入（W3 撤销检查点用） */
  runAs<T>(ctx: HandlerContext, gitMessage: string | null, plan: (p: Planner) => Promise<T>): Promise<T>;
  flush(): Promise<void>;
  close(): void;
}

export function createWikiWriteHandlers(deps: WikiWriteDeps): WikiWrites {
  const { wiki, repo, intents } = deps;
  const db = repo.db;
  const settings = settingsRepo(db);
  const idleMs = deps.idleCommitMs ?? IDLE_COMMIT_MS;
  let queue: Promise<unknown> = Promise.resolve();
  const commitTimers = new Map<string, { timer: ReturnType<typeof setTimeout>; rel: string }>();

  /** 写入命令排一条队 */
  const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
    const run = queue.then(job, job);
    queue = run.catch(() => undefined);
    return run;
  };

  const lang = async (): Promise<WriteLang> => ((await settings.get('ui_language')) === 'en' ? 'en' : 'zh');

  const requireRoot = async (): Promise<string> => {
    await wiki.ready;
    const root = wiki.currentRoot;
    if (!root) throw new ApiError('precondition_failed', (await lang()) === 'en' ? 'No wiki folder is set yet.' : '还没有设置知识库目录。');
    return root;
  };

  const stateRows = async (root: string): Promise<PageStateRow[]> =>
    db.select<PageStateRow[]>(
      'SELECT rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at FROM wiki_page_state WHERE root = ?',
      [root],
    );

  const planContext = async (root: string, who: 'user' | 'ai'): Promise<PlanContext> => {
    const index = await wiki.currentIndex();
    const tree = await wikiListTree(wiki.canonicalRoot ?? root);
    const books = await db.select<Array<{ id: string; title: string; rel_path: string | null; format: string }>>(
      'SELECT id, title, rel_path, format FROM books',
    );
    const layout = await db.select<Array<{ value: string }>>('SELECT value FROM settings WHERE key = ?', [`${LAYOUT_V2_KEY_PREFIX}${root}`]);
    return {
      root,
      lang: await lang(),
      layoutV2: layout.length > 0,
      index,
      tree: tree.map(entry => ({ relPath: entry.relPath, name: entry.name, isDir: entry.isDir })),
      books: books.map(book => ({ id: book.id, title: book.title, relPath: book.rel_path, format: book.format })),
      stateRows: await stateRows(root),
      read: rel => readOrNull(root, rel),
      who,
    };
  };

  const whoOf = (ctx: HandlerContext): 'user' | 'ai' => (ctx.origin === 'ui' ? 'user' : 'ai');

  /** 执行事务，动到的路径进索引、按发起方发批次 */
  const apply = async (txn: WikiTxn, ctx: HandlerContext): Promise<void> => {
    if (txnIsEmpty(txn)) return;
    // 助手一轮进行中：它的写入不单独提交，收尾时合成一个（checkpoints.end）
    if (ctx.origin === 'agent' && deps.turns?.open()) txn = { ...txn, finish: txn.finish.filter(op => op.op !== 'gitCommit') };
    try {
      await runWikiTxn(intents, txn);
    } catch (e) {
      if (e instanceof WikiConflictError) {
        throw new ApiError('conflict', message(await lang(), 'conflict', { rel: e.rel }), { rel: e.rel });
      }
      throw e;
    }
    const rels = touchedRels(txn);
    if (ctx.origin === 'agent') deps.turns?.track([...rels, ...txn.removed], txn.moves);
    for (const op of txn.finish) if (op.op === 'treeOrder') rels.push(...[...new Set([...op.moves.map(m => m.to), ...op.removed])].map(rel => `${rel.split('/')[0]}/.tree-order.json`));
    await wiki.applyWrite([...rels, ...txn.moves.flatMap(m => [m.from, m.to]), ...txn.removed], {
      origin: ctx.origin,
      requestId: ctx.requestId ?? null,
      moves: txn.moves,
    });
  };

  /** 一条规划型命令：排队 → 规划 → 执行 → 发批次 */
  const command = <T>(ctx: HandlerContext, gitMessage: string | null, plan: (p: Planner) => Promise<T>): Promise<T> =>
    enqueue(async () => {
      const root = await requireRoot();
      const planner = new Planner(await planContext(root, whoOf(ctx)));
      let result: T;
      try {
        result = await plan(planner);
      } catch (e) {
        if (e instanceof WriteRuleError) throw ruleError(e);
        throw e;
      }
      await apply(await planner.build(gitMessage), ctx);
      return result;
    });

  /** 停笔提交：同一个根 6 秒内再写就往后推 */
  const scheduleCommit = (root: string, rel: string) => {
    const prev = commitTimers.get(root);
    if (prev) clearTimeout(prev.timer);
    const timer = setTimeout(() => {
      commitTimers.delete(root);
      void wikiCommit(root, rel).catch(() => {});
    }, idleMs);
    timer.unref?.();
    commitTimers.set(root, { timer, rel });
  };

  const topicRows = () => db.select<TopicRow[]>('SELECT id, name, source FROM topics');
  const reconciled = new ReconciledMemory();

  const handlers: PartialHandlers = {
    'pages.write': ({ rel, content, baseHash, commit }, ctx) =>
      enqueue(async () => {
        const root = await requireRoot();
        const current = await readOrNull(root, rel);
        const currentHash = current === null ? null : await hashText(current);
        if (baseHash !== null && currentHash !== baseHash) {
          throw new ApiError('conflict', message(await lang(), 'conflict', { rel }), { rel, hash: currentHash });
        }
        // AI 不改原文快照（规范 r:08，R2）
        if (whoOf(ctx) === 'ai' && current !== content && isSourceSnapshotText(rel, current)) {
          throw new ApiError('precondition_failed', message(await lang(), 'aiSourceWrite', { rel }), { rel });
        }
        if (current !== content) {
          const [row] = await db.select<PageStateRow[]>(
            'SELECT rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at FROM wiki_page_state WHERE root = ? AND rel = ?',
            [root, rel],
          );
          const state = whoOf(ctx) === 'user' ? await userEditStatements(root, rel, content) : await aiEditStatements(root, rel, content);
          await apply({
            root,
            ops: [{ op: 'write', rel, before: current, after: content, state, stateUndo: restoreStateStatements(root, rel, row) }],
            // i18n-exception: git 提交信息是数据
            finish: commit === false ? [] : [{ op: 'gitCommit', message: `wiki: 更新 ${rel}` }],
            moves: [],
            removed: [],
          }, ctx);
          if (commit === false && !(ctx.origin === 'agent' && deps.turns?.open())) scheduleCommit(root, rel);
        }
        const page = await wiki.page(rel);
        return { hash: await hashText(content), version: page?.version ?? 0 };
      }),

    'pages.create': (input, ctx) =>
      command(ctx, null, async p => {
        const out = await planCreatePage(p, input);
        return out;
      }).then(async ({ rel, title }) => {
        const read = await wiki.read(rel);
        return { rel, title, hash: read?.hash ?? '', version: read?.version ?? 0 };
      }),

    // 1.8（架构 v2 任务 B4）：审查与归属的一行，原界面 reviewEngine.getReviewRow 的查询
    'pages.reviewState': async ({ rel }) => {
      const root = await requireRoot();
      const [row] = await db.select<PageStateRow[]>(
        'SELECT rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at FROM wiki_page_state WHERE root = ? AND rel = ?',
        [root, rel],
      );
      if (!row) return null;
      return {
        rel: row.rel,
        hash: row.last_seen_hash,
        editedByUser: row.edited_by_user === 1,
        editedByAi: row.edited_by_ai === 1,
        reviewSnapshot: row.review_snapshot,
        reviewedAt: row.reviewed_at ?? null,
      };
    },

    /**
     * 1.8（架构 v2 任务 B4）：界面自己改了盘之后的库内记账，原界面 pageAttribution（markUserEdit / noteAppRewrite /
     * moveRelStates）、reviewEngine.saveSnapshot 与 bookLocationService（rekey / clear）的语句，一个事务写完。
     * 语句与写入命令规划时用的是同一套（wikiWrite/txn）。
     */
    'files.noteLocalChanges': changes =>
      enqueue(async () => {
        const root = await requireRoot();
        const rows = localChangesNeedRows(changes) ? await stateRows(root) : [];
        const statements = await localChangeStatements(root, rows, changes);
        if (statements.length === 0) return null;
        await repo.executeBatch(statements);
        wiki.noteDbWrite('UPDATE wiki_page_state', localChangeRels(changes));
        if (changes.moves?.length || changes.removed?.length) wiki.noteDbWrite('UPDATE books', []);
        return null;
      }),

    'pages.markReviewed': ({ rel }) =>
      enqueue(async () => {
        const root = await requireRoot();
        const content = await readOrNull(root, rel);
        if (content === null) throw new ApiError('not_found', `页面不存在：${rel}`);
        const now = Date.now();
        await db.execute(
          `INSERT INTO wiki_page_state (root, rel, last_seen_hash, edited_by_user, edited_by_ai, review_snapshot, reviewed_at, updated_at)
           VALUES (?, ?, ?, 0, 0, ?, ?, ?)
           ON CONFLICT(root, rel) DO UPDATE SET review_snapshot = excluded.review_snapshot, reviewed_at = excluded.reviewed_at, updated_at = excluded.updated_at`,
          [root, rel, await hashText(content), content, now, now],
        );
        wiki.noteDbWrite('UPDATE wiki_page_state', [rel]);
        return null;
      }),

    'pages.relationMap': async ({ topic }) => {
      const index = await wiki.currentIndex();
      const books = await db.select<Array<{ id: string; title: string; format: string }>>('SELECT id, title, format FROM books');
      const graph = buildRelationMap(index, books);
      let nodes = graph.nodes;
      let edges = graph.edges;
      if (topic) {
        // 只要这个主题范围内的：主题节点、画进这个主题框的节点
        const topicPage = index.byType.question.find(page => page.title === topic);
        const topicId = topicPage ? `page:${topicPage.rel}` : null;
        const keep = new Set(nodes.filter(node => node.id === topicId || (topicId && node.home === topicId)).map(node => node.id));
        nodes = nodes.filter(node => keep.has(node.id));
        edges = edges.filter(edge => keep.has(edge.source) && keep.has(edge.target));
      }
      return {
        nodes: nodes.map(node => ({
          id: node.id,
          type: node.type,
          title: node.title,
          ...(node.bookId ? { bookId: node.bookId } : {}),
          available: node.available,
        })),
        edges: edges.map(edge => ({ source: edge.source, target: edge.target, relations: edge.relations })),
      };
    },

    'topics.create': ({ name, status, intro }, ctx) =>
      command(ctx, `wiki: 新建主题 ${name.trim()}`, async p =>
        planCreateTopic(p, { name, status: status as QuestionStatus, intro, topicRows: await topicRows(), newTopicId: randomUUID(), now: Date.now() }),
      ).then(({ rel, topicId }) => ({ rel, topicId })),

    'topics.rename': ({ topic, newName }, ctx) =>
      command(ctx, `wiki: 主题改名 ${topic.rel} → ${newName.trim()}`, async p => {
        const rows = topic.topicId ? await db.select<TopicRow[]>('SELECT id, name, source FROM topics WHERE id = ?', [topic.topicId]) : [];
        return planRenameTopic(p, { rel: topic.rel, topicRow: rows[0] ?? null, newName, now: Date.now() });
      }),

    'topics.setStatus': ({ rel, status }, ctx) =>
      command(ctx, `wiki: 更新 ${rel}`, p => planSetTopicStatus(p, rel, status as QuestionStatus)).then(() => null),

    'topics.delete': ({ topic }, ctx) =>
      command(ctx, `wiki: 删除主题 ${topic.rel}`, p => planDeleteTopic(p, { rel: topic.rel, topicId: topic.topicId })),

    'files.mkdir': ({ dir, name }, ctx) =>
      command(ctx, null, async p => ({ rel: planMakeFolder(p, dir, name) })),

    'files.move': ({ entries, targetDir }, ctx) =>
      command(ctx, `wiki: 移到 ${targetDir}`, p => planMoveEntries(p, entries, targetDir)),

    'files.rename': ({ entry, newName }, ctx) =>
      command(ctx, `wiki: 改名 ${entry.rel} → ${newName.trim()}`, p => planRenameEntry(p, entry, newName)),

    'files.delete': ({ entries, withContents }, ctx) =>
      command(ctx, `wiki: 删除 ${entries.map(entry => entry.rel).join('、')}`, p => planDeleteEntries(p, entries, withContents)),

    'files.reconcile': ({ paths, known }, ctx) =>
      enqueue(async () => {
        const empty = {
          moves: [], renames: [], imports: [], missingBooks: [], removed: [], modifiedPages: [], addedPages: [],
          newTopics: [], removedTopics: [], rewritten: [], structural: false,
        };
        const root = await requireRoot();
        const layout = await db.select<Array<{ value: string }>>('SELECT value FROM settings WHERE key = ?', [`${LAYOUT_V2_KEY_PREFIX}${root}`]);
        if (paths.length === 0 || layout.length === 0) return empty;
        // 改动之前的盘面：调用方知道的 + 改动之前的索引（页面、原文快照、主题文件夹）
        const before = await wiki.indexBefore(paths);
        const knownDirs = new Set(known?.dirs ?? []);
        const knownFiles = new Set([...(known?.files ?? []), ...before.byRel.keys(), ...(before.sourceSnapshots?.keys() ?? [])]);
        if (!known) for (const rel of knownFiles) for (let at = rel.indexOf('/'); at > 0; at = rel.indexOf('/', at + 1)) knownDirs.add(rel.slice(0, at));
        const topicDirs = before.topicDirs && before.topicDirs.size > 0
          ? before.topicDirs
          : topicDirsOfTree([...knownFiles].map(relPath => ({ relPath, isDir: false })));
        const books = await knownBooks(root, db);
        const plan = reconciled.recall(
          await planExternalChanges(paths, { knownFiles, knownDirs, topicDirs, books }, reconcilePorts(root, db)),
          knownFiles,
        );
        const todo = reconciled.pending(plan);
        // 盘上已经挪好了：规划按改动之前的索引，读写落在挪动之后的位置
        const base = await planContext(root, whoOf(ctx));
        const planner = new Planner({
          ...base,
          index: before,
          read: rel => readOrNull(root, applyRelMoves(rel, plan.moves) ?? rel),
        });
        const rows = await topicRows();
        await planExternalReconcile(planner, todo, { topicRows: rows, newTopicId: () => randomUUID(), now: Date.now() });
        // i18n-exception: git 提交信息是数据
        const txn = await planner.build('wiki: 跟上外部改动（主题与链接）');
        const rewritten = [...new Set(txn.ops.flatMap(op => (op.op === 'write' || op.op === 'create' ? [op.rel] : [])))];
        await apply(txn, ctx);
        // 助手 bash 动过的盘（不经写入命令）：记进这一轮
        if (ctx.origin === 'agent') deps.turns?.track([...paths, ...rewritten], plan.moves);
        reconciled.remember(plan);
        return {
          moves: plan.moves,
          renames: plan.renames,
          imports: plan.imports,
          missingBooks: plan.missingBooks,
          removed: plan.removed,
          modifiedPages: plan.modifiedPages,
          addedPages: plan.addedPages,
          newTopics: plan.newTopics.map(t => t.dir),
          removedTopics: plan.removedTopics,
          rewritten,
          structural: plan.structural,
        };
      }),

    'files.addAliases': ({ bookIds, destDir }, ctx) =>
      command(ctx, `wiki: 放替身到 ${destDir}`, async p => planAddAliases(p, bookIds, destDir)),

    'files.removeAliases': ({ rels }, ctx) =>
      command(ctx, 'wiki: 删除替身', p => planRemoveAliases(p, rels)),
  };

  const serviceCtx: HandlerContext = { origin: 'service', requestId: null };

  return {
    handlers,
    runAs: (ctx, gitMessage, plan) => command(ctx, gitMessage, plan),
    runPlan: (root, gitMessage, plan) =>
      command(serviceCtx, gitMessage, async p => {
        if (p.root !== root) throw new Error(`wiki 根已经换了（${p.root}），不往 ${root} 上写`);
        return plan(p);
      }),
    /** 欠着的停笔提交现在就提交（关服务前） */
    async flush() {
      const pending = [...commitTimers];
      commitTimers.clear();
      for (const [root, { timer, rel }] of pending) {
        clearTimeout(timer);
        await wikiCommit(root, rel).catch(() => {});
      }
    },
    close() {
      for (const { timer } of commitTimers.values()) clearTimeout(timer);
      commitTimers.clear();
    },
  };
}
