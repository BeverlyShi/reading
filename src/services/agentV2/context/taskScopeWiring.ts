/**
 * context/taskScopeWiring.ts — 本轮范围与检索沙箱的接线
 *
 * 提问后**不再有前置的范围解析**：指代（「这本书」「刚才那本」）由环境书目、find_books 与
 * read_conversation 在循环内自己解决，代码这一侧只剩两件机械活——把沙箱定成全书架，
 * 把摘要投影要用的主题取数凑齐。放在 context/ 而不是 actor 里：actor 的职责是跑一轮任务，
 * 「主题的成员书从哪张表查」跟它无关，混在一起只会让 actor 继续膨胀。
 */

import { ProtocolValidationError, type RetrievalGrant, type TaskScope } from '../protocol';
import type { AgentBookRef } from '../agent/contextAssembly';
import { isTauri } from '../../env';

const SCOPE_MODES: ReadonlyArray<TaskScope['mode']> = ['explicit', 'current_environment', 'library'];

/**
 * 摘要投影要的主题取数：现存主题 id + 主题成员书。
 *
 * ⚠️ 这里的「主题」是 **projects 表**（画布工作台里的一行研究，ResearchScope.projectId 就是
 * 它的 id），不是书架上给书打分类标签的 topics 表——两张表同名不同物。
 *
 * 成员走 project_books 那张表（listProjectMemberBooks 一次拉全量后内存分组，不新写一份成员
 * 查询、也不逐项目往返），再与可检索集合求交：未建索引、或已经不在书架上的书留在映射里，
 * 只会让投影按一本搜不动的书去展开主题。
 *
 * 取数只要 id + 名：这里在提问的热路径上，listProjects 那份带统计的清单每个项目还要跑
 * 七条 COUNT，一个字都用不上。
 *
 * 动态 import 的理由同 resourceResolver：projectService 经 ./db 静态依赖 @tauri-apps 插件，
 * jsdom 下静态引入会把测试炸掉；非 Tauri 环境（单测/浏览器预览）本就查不到主题，直接给空。
 */
async function topicMembershipFor(searchableBookIds: readonly string[]): Promise<{
  knownTopicIds: string[];
  memberBooks: Record<string, string[]>;
}> {
  if (!isTauri()) return { knownTopicIds: [], memberBooks: {} };
  const { listProjectRefs, listProjectMemberBooks } = await import('../../projectService');
  const [projects, memberBooks] = await Promise.all([listProjectRefs(), listProjectMemberBooks()]);
  const searchable = new Set(searchableBookIds);
  const members: Record<string, string[]> = {};
  for (const project of projects) {
    members[project.id] = (memberBooks[project.id] ?? []).filter(id => searchable.has(id));
  }
  return { knownTopicIds: projects.map(project => project.id), memberBooks: members };
}

/**
 * 冻进任务包的本轮范围：范围本体 + 检索沙箱 + 顺带查到的主题取数，整份随幂等 operation 落库。
 * 后两项都是「这里顺手查到、读侧还要再用一次」的东西，为它们各自再查一遍库没道理。
 */
export type ResolvedTaskScope = {
  scope: TaskScope;
  grant: RetrievalGrant;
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
 * 只认这几位、**多出来的字段一律放行**——前置解析时代落过一批带 reason / rejectedIds /
 * degraded 的结果，校验严过头会让一次本可以直接读回结果的断点恢复变成失败。
 * scope.mode 同理仍收三种：旧结果里存着 explicit / current_environment。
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
  stringArray(resolution.knownTopicIds, 'knownTopicIds');
  // topicMemberBooks 是后加的一位：**缺失一律放行**（批次 A 已经落过一批没有它的结果，
  // 拒收等于让那些任务恢复不了），只在真出现时挡住形状明显不对的值
  if (resolution.topicMemberBooks !== undefined
    && (typeof resolution.topicMemberBooks !== 'object' || resolution.topicMemberBooks === null)) {
    throw new ProtocolValidationError(protocol, 'topicMemberBooks must be an object when present');
  }
}

/**
 * 本轮范围与沙箱：范围恒为「全书架」，沙箱恒等于全量书目索引。
 *
 * 沙箱取 libraryIndex 而不是 prompt 里那份展示清单：清单是截断过的，模型用 find_books
 * 查到第 41 本的 id 再去 search_book，撞上 scope_denied 只会让它认定工具坏了。
 *
 * 顺带回吐 knownTopicIds / topicMemberBooks：摘要投影要判「条目的主题是不是已经被删了」
 * （§4.2 兜底规则三），也要把「本轮这几本书」展开成「包含这几本书的主题」，否则在主题里
 * 记下的记忆，从单书入口再问那本书时就召不回来（见 summaryProjection）。
 */
export async function resolveTaskScopeFor(
  input: { webAllowed: boolean },
  libraryIndex: readonly AgentBookRef[],
): Promise<ResolvedTaskScope> {
  const allowedBookIds = libraryIndex.map(book => book.bookId);
  const { knownTopicIds, memberBooks } = await topicMembershipFor(allowedBookIds);
  return {
    scope: { topicIds: [], bookIds: [], mode: 'library' },
    // preferredBookIds 恒空即「本轮没有取材倾向」：prompt 不出建议句，摘要投影也不按书筛
    grant: { allowedBookIds, preferredBookIds: [], webAllowed: input.webAllowed },
    knownTopicIds,
    topicMemberBooks: memberBooks,
  };
}
