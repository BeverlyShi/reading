/**
 * agent/guards.ts — 循环护栏（硬切阶段 3，方案 §2.6）
 *
 * 护栏是**拦截者**，不是驱动者：它不决定下一步搜什么、也不判断证据够不够，只做三件事——
 * 拦下重复调用、数预算、在预算见底时逼一次收口。旧 loopGuard 的 noProgress /
 * MAX_GAP_TURNS / forced_closure 那一套防的是「Gate 原地打转」，agent 形态下没有 Gate，
 * 同一职责由「去重拦截 + 预算注入」承担。
 *
 * 纯模块：不做 IO、不发事件，事件由驱动器透传给调用方。
 */

import {
  ACTION_TOOLS, FETCH_URL, IMPORT_TO_BOOKSHELF, READ_OUTLINE, SEARCH_BOOK, SEARCH_WEB,
  SUBMIT_CANVAS_CHANGE_PLAN, WRITE_ARTICLE,
} from './tools';
import { DEFAULT_AGENT_LIMITS, MAX_IMPORT_CALLS, type AgentLimits } from './limits';

export type AgentGuardKind =
  | 'dedup'
  | 'budget_exhausted'
  | 'round_exhausted'
  | 'page_reads_exhausted'
  | 'token_cap'
  | 'import_capped';

export interface AgentGuardEvent {
  kind: AgentGuardKind;
  detail: string;
  /**
   * 收口事件专有：本轮请求要不要把 toolChoice 掐成 'none'。缺省（不带这一位）即 'none'，
   * 与改造前一模一样。只有「给提交计划留最后一次机会」那一支会给 'auto'（见 checkClosure）。
   */
  toolChoice?: 'auto' | 'none';
}

/** 预算计数快照，供事件与返回值展示 */
export interface AgentBudgetSnapshot {
  searchCalls: number;
  pageReads: number;
  /** 已执行的写操作次数（导入）。与检索预算分池：它不参与强制收口 */
  importCalls: number;
  totalTokens: number;
}

export interface AgentGuards {
  /**
   * 调用前问一次：命中精确去重则返回一条 dedup 事件（detail 即回灌给模型的 tool 消息文案），
   * 未命中返回 null。去重命中不消耗任何预算——被拦下的调用根本没发生。
   */
  checkCall: (name: string, argsJson: string) => AgentGuardEvent | null;
  /** 调用真的执行完之后登记：记去重键与本次产出的别名，并按工具类别记一笔预算 */
  recordCall: (name: string, argsJson: string, aliases: string[]) => void;
  /** 累加一轮模型调用的 token 用量（provider 未返回 usage 时不调） */
  addTokens: (totalTokens: number) => void;
  /**
   * 每轮开始时问一次要不要收口。返回非 null 即本轮为收口轮（注入 detail 作 user 消息，
   * toolChoice 取事件里那一位，缺省 'none'）。硬收口只触发一次：触发后循环必定在本轮结束。
   * 唯一的例外是提炼任务的「最后一次提交机会」（toolChoice:'auto'），它之后还会再收一次口。
   */
  checkClosure: (round: number) => AgentGuardEvent | null;
  snapshot: () => AgentBudgetSnapshot;
}

/**
 * 工具调用去重键：工具名 + 规范化参数（JSON 解析后按 key 排序再 stringify；解析失败退化为
 * 原始字符串）。只做精确去重，不做语义近似——近似判定误伤「换个措辞再搜一次」这类正当重试。
 */
function dedupKeyOf(name: string, argsJson: string): string {
  try {
    const parsed: unknown = JSON.parse(argsJson);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return `${name}:${argsJson}`;
    }
    const record = parsed as Record<string, unknown>;
    if (name === IMPORT_TO_BOOKSHELF) return importDedupKey(record);
    const canonical: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) canonical[key] = record[key];
    return `${name}:${JSON.stringify(canonical)}`;
  } catch {
    return `${name}:${argsJson}`;
  }
}

/**
 * 导入的判重键只认**来源本身**：`name` 是纯展示字段，不影响导进来的是什么。按整个参数
 * 对象比对时，模型重试顺手换个更好听的显示名（很自然的行为）就是一次全新的调用，护栏
 * 直接放行、真的再写一次。条目再排序，「A、B」与「B、A」也认成同一次。
 */
function importDedupKey(record: Record<string, unknown>): string {
  const sources = Array.isArray(record.sources) ? record.sources : [];
  const keys = sources
    .map(item => {
      if (typeof item !== 'object' || item === null) return '';
      const source = item as Record<string, unknown>;
      const value = typeof source.value === 'string' ? source.value.trim() : '';
      const kind = source.kind === 'url' || source.kind === 'file' ? source.kind : '';
      return value ? `${kind}|${value}` : '';
    })
    .filter(Boolean)
    .sort();
  return `${IMPORT_TO_BOOKSHELF}:${JSON.stringify(keys)}`;
}

/** 别名区间文案：src_3~src_5；只有一条时不写区间 */
function aliasRangeOf(aliases: string[]): string {
  if (aliases.length === 0) return '';
  if (aliases.length === 1) return aliases[0];
  return `${aliases[0]}~${aliases[aliases.length - 1]}`;
}

const CLOSURE_SUFFIX = '预算已尽，请基于现有证据作答，允许如实说找不到。';

/**
 * 提炼任务的「最后一次提交机会」文案（PRD 13.8）：预算见底时，如果本轮明明在提炼、
 * 计划却一次都没提交过，硬收口等于把已经做完的判断全部丢掉——用户什么都没得到，
 * 而模型还得如实汇报「本次没有写入任何内容」。这一轮把工具留着，只留给提交。
 */
const SUBMIT_LIFELINE = '这是本次任务的最后一次工具机会：你还没有提交过变更计划。'
  + '如果本次提炼已经判断完，现在就调用 submit_canvas_change_plan 把计划一次性提交；'
  + '还没判断完（或本来就不是提炼任务）就直接作答，不要再调别的工具——'
  + '不提交就等于本次没有写入任何内容，之后必须如实这么说，不得描述成已完成。';

export interface AgentGuardOptions {
  /**
   * 本轮是不是提炼任务（点击「提炼到画布」入口冻结了提炼载荷）。
   * 对话入口没有这一位，改由「模型自己读过大纲」当判据（见 checkClosure）。
   */
  extractionTask?: boolean;
}

export function createAgentGuards(
  limits: AgentLimits = DEFAULT_AGENT_LIMITS,
  options: AgentGuardOptions = {},
): AgentGuards {
  // dedupKey → 上次该调用登记下来的别名（重复调用时直接指回去，不重新执行）
  const seen = new Map<string, string[]>();
  let searchCalls = 0;
  let pageReads = 0;
  let importCalls = 0;
  let totalTokens = 0;
  let closureFired = false;
  // 大纲两件工具的行踪：决定要不要给「最后一次提交机会」
  let outlineRead = false;
  let planSubmitted = false;
  let lifelineUsed = false;

  function checkCall(name: string, argsJson: string): AgentGuardEvent | null {
    // 写工具豁免精确去重（PRD 13.10）：重复提交必须放行到执行器，由它返回
    // duplicate:true 的幂等回执（同一 planId 直接返回已存在的 ChangeSet，不重复执行）。
    // 在护栏这一层拦下，模型看到的就是一句「你已经调过了」，而不是回执里的
    // executed / pending / summary——它既没法照 summary 汇报，也无从知道那份计划到底写没写进去。
    if (name === SUBMIT_CANVAS_CHANGE_PLAN) return null;
    // 导入的次数上限单独拦：**不进 checkClosure**——收口的语义是「基于已有证据作答」，
    // 为一次导入把整轮对话掐停是另一回事，而且收口只触发一次，混进去会挤掉真正的取材收口。
    // 判据按工具名而不是 ACTION_TOOLS：这条额度是导入自己的，第二件写工具不继承它
    if (name === IMPORT_TO_BOOKSHELF && importCalls >= (limits.maxImportCalls ?? MAX_IMPORT_CALLS)) {
      return {
        kind: 'import_capped',
        detail: `本次对话的导入次数已用尽（${importCalls}/${limits.maxImportCalls ?? MAX_IMPORT_CALLS}），未执行。`
          + '请把已经导入的结果告诉用户，剩下的引导他到书架的「导入内容」一次性导入。',
      };
    }
    const aliases = seen.get(dedupKeyOf(name, argsJson));
    if (!aliases) return null;
    // 动作类与取材类必须分开说。取材类那句「没拿到结果，换个措辞再试」对搜索是正确建议
    // （搜不到就该换关键词），但导入永远不产出证据别名，必然落进那一支——于是护栏实际在
    // 劝模型改个字段再写一次，而它照做的那次是真的又导了一遍。
    // 动作类内部再按工具名分流：这一档的措辞要指着「重复执行会留下什么后果」说，而各件写工具
    // 的后果各不相同（书架里多一条重复书 vs 画布上那篇文章被又覆盖一遍）
    if (ACTION_TOOLS.has(name)) {
      if (name === WRITE_ARTICLE) {
        return {
          kind: 'dedup',
          detail: '这个范围的文章刚才已经生成过了，结果见上一条同一调用的回执，画布上就是那一篇。'
            + '不要重复生成，也不要改个字段再来一次——同范围重写只会把已经写好的那篇覆盖掉。'
            + '用户要的是另一个范围就换 islandId，否则直接把上次的结果告诉用户。',
        };
      }
      return {
        kind: 'dedup',
        detail: '这次导入已经执行过了，结果见上一条同一调用的结果。'
          + '不要重复导入，也不要改参数重试——这是已经生效的写操作，重复执行只会在书架里留下重复条目。'
          + '如果用户还要导别的东西，请用不同的来源；没有了就直接把上次的结果告诉用户。',
      };
    }
    const range = aliasRangeOf(aliases);
    const detail = range
      ? `该调用已执行过，结果同 ${range}，请换措辞或换工具。`
      : '该调用已执行过（没有拿到任何结果），请换措辞或换工具。';
    return { kind: 'dedup', detail };
  }

  function recordCall(name: string, argsJson: string, aliases: string[]): void {
    seen.set(dedupKeyOf(name, argsJson), aliases);
    if (name === SEARCH_BOOK || name === SEARCH_WEB) searchCalls += 1;
    // 导入额度只数导入自己（第二件写工具不占这一池，它另有幂等回执兜底）
    else if (name === FETCH_URL) pageReads += 1;
    else if (name === IMPORT_TO_BOOKSHELF) importCalls += 1;
    else if (name === READ_OUTLINE) outlineRead = true;
    else if (name === SUBMIT_CANVAS_CHANGE_PLAN) planSubmitted = true;
  }

  function addTokens(tokens: number): void {
    if (Number.isFinite(tokens) && tokens > 0) totalTokens += tokens;
  }

  function checkClosure(round: number): AgentGuardEvent | null {
    if (closureFired) return null;
    let event: AgentGuardEvent | null = null;
    if (searchCalls >= limits.maxSearchCalls) {
      event = {
        kind: 'budget_exhausted',
        detail: `检索次数已用尽（${searchCalls}/${limits.maxSearchCalls}）。${CLOSURE_SUFFIX}`,
      };
    } else if (pageReads >= limits.maxPageReads) {
      event = {
        kind: 'page_reads_exhausted',
        detail: `网页读取次数已用尽（${pageReads}/${limits.maxPageReads}）。${CLOSURE_SUFFIX}`,
      };
    } else if (totalTokens >= limits.tokenHardCap) {
      event = {
        kind: 'token_cap',
        detail: `本次检索的 token 用量已达上限（${totalTokens}/${limits.tokenHardCap}）。${CLOSURE_SUFFIX}`,
      };
    } else if (round >= limits.maxRounds) {
      event = {
        kind: 'round_exhausted',
        detail: `已达最大轮次（${limits.maxRounds}）。${CLOSURE_SUFFIX}`,
      };
    }
    if (!event) return null;
    // 给提交计划留最后一次机会（PRD 13.8）。三个条件缺一不可：
    //  1. 本轮确实在提炼——点击入口冻结了载荷，或模型自己读过大纲（对话入口唯一可观测的信号）；
    //  2. 一次都没提交过（提交过就没什么可救的了，重复提交只会拿回同一份幂等回执）；
    //  3. 后面还有轮次——收口轮之后必须还能再收一次口，否则这一轮调完工具循环就到头，
    //     答案是空的。round_exhausted 天然落在最后一轮，因此永远走不到这条豁免。
    // 只给一次：救过一次仍不提交，就是它自己的选择，不能拿预算陪它反复试。
    const extracting = (options.extractionTask ?? false) || outlineRead;
    if (extracting && !planSubmitted && !lifelineUsed && round < limits.maxRounds) {
      lifelineUsed = true;
      return { ...event, detail: `${event.detail}\n${SUBMIT_LIFELINE}`, toolChoice: 'auto' };
    }
    closureFired = true;
    return event;
  }

  return {
    checkCall,
    recordCall,
    addTokens,
    checkClosure,
    snapshot: () => ({ searchCalls, pageReads, importCalls, totalTokens }),
  };
}
