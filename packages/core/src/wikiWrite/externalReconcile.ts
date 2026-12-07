/**
 * externalReconcile — 外部改动（访达、内置助手的 bash、外部客户端直接改盘）之后，盘与库那一侧的收尾的规划
 * （架构 v2 · W2：原来在界面 services/topics/externalTopicChanges + useWikiWatcher 的写盘端口里，界面不开就没人做）。
 *
 * 文件已经被挪 / 删 / 建好了（planExternalChanges 认出来的计划），这里只补 app 内同名操作的其余几步，规划成一个事务：
 *   · 挪动：按 rel 记的状态（编辑者与审查快照、原文位置、左栏顺序、地图坐标）改键，正文里写死路径的引用改成新路径
 *     （Planner.relocate onDisk：不再出挪动这一步）；
 *   · 名字变了的页：指着它的 `[[旧名]]` 改成新名（名字按改动之前的索引解析）；主题文件夹改名另改待办与「主题介绍.md」
 *     里的链接、旧分组表那一行的名字；
 *   · 主题文件夹整个没了：主题介绍那一行、旧分组表那一行（资料回未归类）；落在删掉路径里的原文位置置空；
 *   · 根下新冒出来的文件夹当成主题：没有主题页就建一个（状态取主题介绍那一行写的，没有就未解答），主题介绍补一行，
 *     旧分组表补一行；
 *   · 「主题介绍.md」被改了：行里写的状态同步到主题页页头；
 *   · 原文文件内容变了：指纹跟着更新（下次挪动才认得出）。
 * 改写一律是 app 改写（只推指纹，不出审查批注），soft：盘上在规划之后又变了的页跳过，不拦整个事务。
 */

import { parsePage, setQuestionStatus, type QuestionStatus } from '../wikiIndex/frontmatter.js';
import { isFolderTopicRel, pageTitleOfRel, topicRelOf } from '../wikiIndex/layout.js';
import { appendIntro, introEntries, removeIntros, TOPIC_INTRO_REL } from '../wikiIndex/topicIntro.js';
import { rewriteRenamedReferrers, rewriteRootTopicLinks, type TopicRow } from './commands.js';
import type { ExternalChangePlan } from './externalChanges.js';
import { topicFileContent } from './naming.js';
import type { Planner } from './planner.js';

// i18n-exception: 页头 status 的落盘值
const DEFAULT_STATUS: QuestionStatus = '未解答';

export interface ReconcileOptions {
  /** 旧分组表（topics）现在的行 */
  topicRows: readonly TopicRow[];
  /** 新行的 id（调用方给，规划保持纯函数） */
  newTopicId: () => string;
  now: number;
}

function rowNamed(rows: readonly TopicRow[], name: string): TopicRow | null {
  const low = name.toLowerCase();
  return rows.find(row => row.name.toLowerCase() === low) ?? null;
}

/** 改页头 status；页面读不出（原生文档格式不对）原样返回 */
function withStatus(text: string, status: QuestionStatus): string {
  try {
    return setQuestionStatus(text, status);
  } catch {
    return text;
  }
}

/** 按计划规划收尾（写进 p；改写了哪些页看 build 出来的事务） */
export async function planExternalReconcile(p: Planner, plan: ExternalChangePlan, opts: ReconcileOptions): Promise<void> {

  // 挪动：状态改键、写死路径的引用（反链按改动之前的索引找）
  if (plan.moves.length > 0) await p.relocate(plan.moves, { onDisk: true });

  // 名字变了的页：[[旧名]] → 新名；主题改名另改待办 / 主题介绍里的链接与分组表的名字
  for (const rename of plan.renames) {
    await rewriteRenamedReferrers(p, rename.from, rename.to, 'app');
    if (!isFolderTopicRel(rename.from) || !isFolderTopicRel(rename.to)) continue;
    await rewriteRootTopicLinks(p, rename.from, rename.to);
    const oldTitle = pageTitleOfRel(rename.from);
    const newTitle = pageTitleOfRel(rename.to);
    const row = rowNamed(opts.topicRows, oldTitle);
    if (row && !rowNamed(opts.topicRows, newTitle)) {
      p.addSql(
        [{ sql: 'UPDATE topics SET name = ?, updated_at = ? WHERE id = ?', params: [newTitle, opts.now, row.id] }],
        [{ sql: 'UPDATE topics SET name = ? WHERE id = ?', params: [row.name, row.id] }],
      );
    }
  }

  // 删掉的（不是被挪走的）：落在里面的原文位置置空、左栏顺序与地图里摘掉
  if (plan.removed.length > 0) p.removed(plan.removed);

  // 主题文件夹整个没了：主题介绍那一行、分组表那一行
  if (plan.removedTopics.length > 0) {
    const intro = await p.read(TOPIC_INTRO_REL);
    if (intro !== null) {
      const { text } = removeIntros(intro, [...plan.removedTopics]);
      if (text !== intro) await p.write(TOPIC_INTRO_REL, text, 'app', { soft: true });
    }
    for (const dir of plan.removedTopics) {
      const row = rowNamed(opts.topicRows, dir);
      if (row) p.addFinish({ op: 'deleteTopicRow', topicId: row.id });
    }
  }

  // 根下新冒出来的文件夹 → 主题
  for (const topic of plan.newTopics) {
    const rel = topicRelOf(topic.dir);
    const intro = await p.read(TOPIC_INTRO_REL);
    const written = intro === null ? null : introEntries(intro).get(topic.dir)?.status ?? null;
    let status: QuestionStatus;
    if (!topic.hasPage) {
      status = written ?? DEFAULT_STATUS;
      if ((await p.read(rel)) === null) p.create(rel, topicFileContent(status), 'none');
    } else {
      const text = await p.read(rel);
      status = (text === null ? null : parsePageStatus(text)) ?? written ?? DEFAULT_STATUS;
    }
    if (intro === null || !introEntries(intro).has(topic.dir)) {
      await p.write(TOPIC_INTRO_REL, appendIntro(intro, topic.dir, '', status), 'app', { soft: true });
    }
    if (!rowNamed(opts.topicRows, topic.dir)) {
      const id = opts.newTopicId();
      p.addSql(
        [{ sql: "INSERT INTO topics (id, name, source, created_at, updated_at) VALUES (?, ?, 'user', ?, ?)", params: [id, topic.dir, opts.now, opts.now] }],
        [{ sql: 'DELETE FROM topics WHERE id = ?', params: [id] }],
      );
    }
  }

  // 主题介绍被改了：行里写的状态同步到主题页页头
  if (plan.introChanged) {
    const intro = await p.read(TOPIC_INTRO_REL);
    if (intro !== null) {
      const entries = introEntries(intro);
      for (const page of p.ctx.index.byType.question) {
        const status = entries.get(page.title)?.status;
        if (!status || page.status === status) continue;
        const rel = p.current(page.rel);
        const text = await p.read(rel);
        if (text === null || parsePageStatus(text) === status) continue;
        const rewrite = (input: string) => withStatus(input, status);
        const next = rewrite(text);
        if (next !== text) await p.write(rel, next, 'app', { transform: rewrite, soft: true });
      }
    }
  }

  // 原文内容变了：指纹跟着更新
  for (const item of plan.rehash) {
    p.addSql([{ sql: 'UPDATE books SET rel_path = ?, file_hash = ? WHERE id = ?', params: [item.rel, item.sha1, item.bookId] }]);
  }
}

function parsePageStatus(text: string): QuestionStatus | null {
  try {
    return parsePage(text).meta.status ?? null;
  } catch {
    return null;
  }
}
