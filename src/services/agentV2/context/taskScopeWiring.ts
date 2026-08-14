/**
 * context/taskScopeWiring.ts — 范围解析的取数接线（方案 §4.3）
 *
 * resolveTaskScope 本体是纯逻辑（取值域与模型建议都由调用方给），这里负责把它要的
 * 取值域从各个 service 里凑齐。放在 context/ 而不是 actor 里：actor 的职责是跑一轮任务，
 * 「主题的成员书从哪张表查」跟它无关，混在一起只会让 actor 继续膨胀。
 */

import { ProtocolValidationError, type AgentFocus, type SummaryReferent, type TaskScope } from '../protocol';
import type { AgentBookRef, AgentRecalledMemories } from '../agent/contextAssembly';
import { isTauri } from '../../env';
import { resolveTaskScope, type TaskScopeResolution } from './taskScopeResolver';
import { suggestTaskScope } from './taskScopePrompt';

const SCOPE_MODES: ReadonlyArray<TaskScope['mode']> = ['explicit', 'current_environment', 'library'];

/**
 * 范围解析的取值域：全书架可检索书 + 全部研究主题 + 主题成员书。
 *
 * ⚠️ 这里的「主题」是 **projects 表**（画布工作台里的一行研究，ResearchScope.projectId 就是
 * 它的 id），不是书架上给书打分类标签的 topics 表——两张表同名不同物。用户在工作台里说的
 * 「这个主题」指的是前者，冻结焦点 currentTopic.ref 里带的也是 projects.id；取值域一度取的是
 * topics，于是 id 两边永远对不上，主题范围解析从没生效过。
 *
 * books 直接复用 booksFor 的结果（焦点书 ∪ 全库清单，已按索引态过滤）——沙箱不该出现一本
 * 模型在书目里看不见、也搜不出东西的书。主题成员走 project_books 那张表（listProjectMemberBooks
 * 一次拉全量后内存分组，不新写一份成员查询、也不逐项目往返）；成员再与可检索集合求交，
 * 落在全库清单窗口外或未建索引的书不进沙箱。
 *
 * 取值域只要 id + 名：这里在提问的热路径上，listProjects 那份带统计的清单每个项目还要跑
 * 七条 COUNT，一个字都用不上。
 *
 * 动态 import 的理由同 resourceResolver：projectService 经 ./db 静态依赖 @tauri-apps 插件，
 * jsdom 下静态引入会把测试炸掉；非 Tauri 环境（单测/浏览器预览）本就查不到主题，直接给空取值域。
 */
async function scopeDomainFor(books: AgentBookRef[]): Promise<{
  library: { books: { id: string; title: string }[]; topics: { id: string; name: string }[] };
  booksOfTopic: (topicId: string) => readonly string[];
  memberBooks: Record<string, string[]>;
}> {
  const library = { books: books.map(book => ({ id: book.bookId, title: book.title })), topics: [] };
  if (!isTauri()) return { library, booksOfTopic: () => [], memberBooks: {} };
  const { listProjectRefs, listProjectMemberBooks } = await import('../../projectService');
  const [projects, memberBooks] = await Promise.all([listProjectRefs(), listProjectMemberBooks()]);
  const searchable = new Set(books.map(book => book.bookId));
  const members: Record<string, string[]> = {};
  for (const project of projects) {
    members[project.id] = (memberBooks[project.id] ?? []).filter(id => searchable.has(id));
  }
  return {
    library: { books: library.books, topics: projects.map(project => ({ id: project.id, name: project.name })) },
    booksOfTopic: topicId => members[topicId] ?? [],
    memberBooks: members,
  };
}

/**
 * 范围解析的完整产出：解析结果 + 顺带查到的现存主题清单 + 主题成员书映射，整份随幂等
 * operation 落库。后两项都是「解析时顺手查到、读侧还要再用一次」的取值域，为它们各自
 * 再查一遍库没道理。
 */
export type ResolvedTaskScope = TaskScopeResolution & {
  knownTopicIds: string[];
  topicMemberBooks: Record<string, string[]>;
};

function stringArray(value: unknown, field: string): void {
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) {
    throw new ProtocolValidationError('ResolvedTaskScope', `${field} must be a string array`);
  }
}

/**
 * 落库结果的形状守卫：重放时读回来的是一份 JSON，不是这里刚算出来的对象。
 *
 * 只认这几位、**多出来的字段一律放行**——后续给解析结果扩字段是常态，校验严过头会让
 * 一次本可以直接读回结果的断点恢复变成失败。
 */
export function assertResolvedTaskScope(value: unknown): asserts value is ResolvedTaskScope {
  const protocol = 'ResolvedTaskScope';
  if (typeof value !== 'object' || value === null) {
    throw new ProtocolValidationError(protocol, 'expected an object');
  }
  const resolution = value as Record<string, unknown>;
  const scope = resolution.scope as Record<string, unknown> | undefined;
  if (typeof scope !== 'object' || scope === null) {
    throw new ProtocolValidationError(protocol, 'scope must be an object');
  }
  stringArray(scope.topicIds, 'scope.topicIds');
  stringArray(scope.bookIds, 'scope.bookIds');
  if (!SCOPE_MODES.includes(scope.mode as TaskScope['mode'])) {
    throw new ProtocolValidationError(protocol, 'invalid scope.mode');
  }
  const grant = resolution.grant as Record<string, unknown> | undefined;
  if (typeof grant !== 'object' || grant === null) {
    throw new ProtocolValidationError(protocol, 'grant must be an object');
  }
  stringArray(grant.allowedBookIds, 'grant.allowedBookIds');
  if (typeof grant.webAllowed !== 'boolean') {
    throw new ProtocolValidationError(protocol, 'grant.webAllowed must be a boolean');
  }
  stringArray(resolution.rejectedIds, 'rejectedIds');
  stringArray(resolution.knownTopicIds, 'knownTopicIds');
  // topicMemberBooks 是后加的一位：**缺失一律放行**（批次 A 已经落过一批没有它的结果，
  // 拒收等于让那些任务恢复不了），只在真出现时挡住形状明显不对的值
  if (resolution.topicMemberBooks !== undefined
    && (typeof resolution.topicMemberBooks !== 'object' || resolution.topicMemberBooks === null)) {
    throw new ProtocolValidationError(protocol, 'topicMemberBooks must be an object when present');
  }
  if (typeof resolution.reason !== 'string') {
    throw new ProtocolValidationError(protocol, 'reason must be a string');
  }
  if (typeof resolution.degraded !== 'boolean') {
    throw new ProtocolValidationError(protocol, 'degraded must be a boolean');
  }
}

/**
 * 本轮范围解析（方案 §4.3）：提问后、Agent Loop 之前的独立一步。
 * 模型建议经代码验真后冻进任务包，循环内不再变；解析失败/歧义一律降级放开全书架
 * （规则与降级理由见 taskScopeResolver.ts）。
 *
 * 顺带回吐 knownTopicIds：摘要投影要判「条目的主题是不是已经被删了」（§4.2 兜底规则三），
 * 而现存主题清单在这里刚查过一次（scopeDomainFor 的项目清单）——为它再查一遍库没道理。
 * topicMemberBooks 同理：投影侧要拿它把「本轮这几本书」展开成「包含这几本书的主题」，
 * 否则在主题里记下的记忆，从单书入口再问那本书时就召不回来（见 summaryProjection）。
 */
export async function resolveTaskScopeFor(
  input: { question: string; focus?: AgentFocus; webAllowed: boolean },
  books: AgentBookRef[],
  referents: SummaryReferent[],
  recentTurns: AgentRecalledMemories['recentTurns'],
): Promise<ResolvedTaskScope> {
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
  return {
    ...resolution,
    knownTopicIds: domain.library.topics.map(topic => topic.id),
    topicMemberBooks: domain.memberBooks,
  };
}

