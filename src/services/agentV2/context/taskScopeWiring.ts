/**
 * context/taskScopeWiring.ts — 范围解析的取数接线（方案 §4.3）
 *
 * resolveTaskScope 本体是纯逻辑（取值域与模型建议都由调用方给），这里负责把它要的
 * 取值域从各个 service 里凑齐。放在 context/ 而不是 actor 里：actor 的职责是跑一轮任务，
 * 「主题的成员书从哪张表查」跟它无关，混在一起只会让 actor 继续膨胀。
 */

import type { AgentFocus, SummaryReferent } from '../protocol';
import type { AgentBookRef, AgentRecalledMemories } from '../agent/contextAssembly';
import { isTauri } from '../../env';
import { resolveTaskScope, type TaskScopeResolution } from './taskScopeResolver';
import { suggestTaskScope } from './taskScopePrompt';

/**
 * 范围解析的取值域：全书架可检索书 + 全部研究主题 + 主题成员书。
 *
 * ⚠️ 这里的「主题」是 **projects 表**（画布工作台里的一行研究，ResearchScope.projectId 就是
 * 它的 id），不是书架上给书打分类标签的 topics 表——两张表同名不同物。用户在工作台里说的
 * 「这个主题」指的是前者，冻结焦点 currentTopic.ref 里带的也是 projects.id；取值域一度取的是
 * topics，于是 id 两边永远对不上，主题范围解析从没生效过。
 *
 * books 直接复用 booksFor 的结果（焦点书 ∪ 全库清单，已按索引态过滤）——沙箱不该出现一本
 * 模型在书目里看不见、也搜不出东西的书。主题成员走 projectService 现成的 getProjectBookIds
 * （project_books 那张表），不新写一份成员查询；成员再与可检索集合求交，落在全库清单窗口外
 * 或未建索引的书不进沙箱。
 *
 * 动态 import 的理由同 resourceResolver：projectService 经 ./db 静态依赖 @tauri-apps 插件，
 * jsdom 下静态引入会把测试炸掉；非 Tauri 环境（单测/浏览器预览）本就查不到主题，直接给空取值域。
 */
async function scopeDomainFor(books: AgentBookRef[]): Promise<{
  library: { books: { id: string; title: string }[]; topics: { id: string; name: string }[] };
  booksOfTopic: (topicId: string) => readonly string[];
}> {
  const library = { books: books.map(book => ({ id: book.bookId, title: book.title })), topics: [] };
  if (!isTauri()) return { library, booksOfTopic: () => [] };
  const { listProjects, getProjectBookIds } = await import('../../projectService');
  const projects = await listProjects();
  const searchable = new Set(books.map(book => book.bookId));
  const members = new Map<string, string[]>();
  await Promise.all(projects.map(async project => {
    const bookIds = await getProjectBookIds(project.id);
    members.set(project.id, bookIds.filter(id => searchable.has(id)));
  }));
  return {
    library: { books: library.books, topics: projects.map(project => ({ id: project.id, name: project.name })) },
    booksOfTopic: topicId => members.get(topicId) ?? [],
  };
}

/**
 * 本轮范围解析（方案 §4.3）：提问后、Agent Loop 之前的独立一步。
 * 模型建议经代码验真后冻进任务包，循环内不再变；解析失败/歧义一律降级放开全书架
 * （规则与降级理由见 taskScopeResolver.ts）。
 *
 * 顺带回吐 knownTopicIds：摘要投影要判「条目的主题是不是已经被删了」（§4.2 兜底规则三），
 * 而现存主题清单在这里刚查过一次（scopeDomainFor 的 listProjects）——为它再查一遍库没道理。
 */
export async function resolveTaskScopeFor(
  input: { question: string; focus?: AgentFocus; webAllowed: boolean },
  books: AgentBookRef[],
  referents: SummaryReferent[],
  recentTurns: AgentRecalledMemories['recentTurns'],
): Promise<TaskScopeResolution & { knownTopicIds: string[] }> {
  const domain = await scopeDomainFor(books);
  const resolution = await resolveTaskScope(
    {
      question: input.question,
      ...(input.focus ? { focus: input.focus } : {}),
      referents,
      recentTurns: recentTurns.map(turn => ({ role: turn.role, content: turn.content })),
      library: domain.library,
      booksOfTopic: domain.booksOfTopic,
      webAllowed: input.webAllowed,
    },
    { suggest: suggestTaskScope },
  );
  return { ...resolution, knownTopicIds: domain.library.topics.map(topic => topic.id) };
}

