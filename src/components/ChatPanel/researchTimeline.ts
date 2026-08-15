/**
 * researchTimeline.ts — 研究过程时间线的归约（纯函数，不依赖 React）
 *
 * 数据源就是已经在上屏的进展事件（`AgentProgressEvent`，由 agentV2/appEntry.ts 的 uiSink
 * 从 research_* runtime 事件翻译而来）：deriveResearchStage 把它归成三阶段进度给研究卡，
 * buildResearchTimeline 把同一串事件按轮次归成结构，供卡底部「详情」展开看全程。
 *
 * 展示密度刻意从简：每轮一行标题 + 每次工具调用一行（工具名与参数摘要已在 text 里），
 * 命中数作为该行的尾注。完整 messages / 证据快照是实验台（Agent Lab）的需求，不进产品面板。
 */

import type { AgentProgressEvent } from '@/services/aiChatService';

export interface ResearchTimelineStep {
  /** tool = 一次工具调用；guard = 护栏收口说明；note = 其余过程提示 */
  kind: 'tool' | 'guard' | 'note';
  text: string;
  /** 该次调用的结果摘要（命中 N 条 / 未获结果），工具结束事件到达时回填 */
  detail?: string;
  /** 工具类别（仅 kind='tool'）：折叠标题的「N 次检索」只数检索类，导入与大纲都不算进去 */
  toolKind?: 'retrieval' | 'import' | 'outline';
}

export interface ResearchTimelineRound {
  label: string;
  steps: ResearchTimelineStep[];
}

/** 事件到达顺序即时间顺序：turn_started 开新一轮，其余事件归入当前轮 */
export function buildResearchTimeline(events: AgentProgressEvent[]): ResearchTimelineRound[] {
  const rounds: ResearchTimelineRound[] = [];
  const current = (): ResearchTimelineRound => {
    // 轮次事件之前就到的步骤（loop_started 缺席的老数据）挂一个无名轮，不丢事件
    if (rounds.length === 0) rounds.push({ label: '研究过程', steps: [] });
    return rounds[rounds.length - 1];
  };

  for (const event of events) {
    switch (event.kind) {
      case 'loop_started':
      case 'turn_started':
        rounds.push({ label: event.text, steps: [] });
        break;
      case 'tool_started':
        current().steps.push({
          kind: 'tool',
          text: event.text,
          // 缺省按检索算：老事件没有这一位，不能因此改变既有的计数口径
          toolKind: event.toolKind ?? 'retrieval',
        });
        break;
      case 'tool_finished': {
        // 回填到最早一个还没有结果的工具行（工具串行执行，先发出的先结束）；
        // 找不到（事件错序）就单独成行，不静默丢弃
        const steps = current().steps;
        const pending = steps.find(step => step.kind === 'tool' && step.detail === undefined);
        if (pending) pending.detail = event.text;
        else steps.push({ kind: 'tool', text: event.text });
        break;
      }
      case 'forced_closure':
        current().steps.push({ kind: 'guard', text: event.text });
        break;
      case 'answer_pending':
        current().steps.push({ kind: 'note', text: event.text });
        break;
    }
  }

  // 只有标题没有步骤的空轮（收口轮不调工具）保留：它说明模型这一轮直接作答了
  return rounds;
}

/**
 * 折叠标题上的「N 次检索」：只数**检索类**工具调用，轮次标题与提示行不计。
 * 导入不算检索次数（它本来也不占检索预算），否则纯导入的一轮会被说成「1 次检索」。
 */
export function countTimelineTools(rounds: ResearchTimelineRound[]): number {
  return rounds.reduce(
    (sum, round) => sum + round.steps.filter(
      step => step.kind === 'tool' && (step.toolKind ?? 'retrieval') === 'retrieval',
    ).length,
    0,
  );
}

/* ── 三阶段研究卡：六类事件 → 理解问题 / 检索证据 / 组织回答 ────────────────── */

export type ResearchStageStatus = 'pending' | 'active' | 'complete';
export type ResearchStageKey = 'understand' | 'retrieve' | 'import' | 'extract' | 'compose';

/**
 * 这一轮到底在干什么，决定整张卡的措辞：
 *  - research：只调了检索类工具（含一件工具都没调）——历史行为，措辞一字不改
 *  - import：只调了导入工具——「研究/检索」全套说法都不对题，换成导入口径
 *  - extract：只调了大纲两件工具——这一轮是在整理大纲，不是在检索也不是在导入
 *  - mixed：不止一类——标题中性，中间几步各按各的类型分别计数
 */
export type ResearchStageMode = 'research' | 'import' | 'extract' | 'mixed';

export interface ResearchStage {
  key: ResearchStageKey;
  label: string;
  status: ResearchStageStatus;
  /** 计数后缀（如「· 2 次」「· 3 项」）；没有就不渲染 */
  countText?: string;
  /** 该步正在做的事（只挂在「当前那一步」上，mixed 下不会两行同时显示） */
  activeText?: string;
}

export interface ResearchStageView {
  mode: ResearchStageMode;
  stages: ResearchStage[];
  /** 检索范围摘要，挂在卡副标题：优先 scope_decided（模型定的真范围），否则 loop_started */
  scopeText?: string;
  /** 轮次 = turn_started 出现次数（不解析文案） */
  round: number;
  /** 检索类工具调用次数（导入不计，它也不占检索预算） */
  toolCount: number;
  /** 导入处理过的条目数（含失败 / 转后台 / 重复） */
  importCount: number;
  /** 大纲两件工具的调用次数（读大纲 + 提交计划），不占检索计数 */
  outlineCount: number;
  /** 完成后的卡首行文案（「研究完成 · 2 次检索」/「已完成 · 导入 3 项」/「已完成」） */
  doneText: string;
  /** 检索阶段正在做/刚做完的事（active 行右侧） */
  currentText?: string;
  /** 护栏收口提示（forced_closure / answer_pending） */
  guardText?: string;
}

/** 四种口径下的步骤名。research 一列与改造前逐字相同 */
const STAGE_LABEL: Record<ResearchStageMode, Record<ResearchStageKey, string>> = {
  research: { understand: '理解问题', retrieve: '检索证据', import: '导入内容', extract: '整理大纲', compose: '组织回答' },
  import:   { understand: '理解请求', retrieve: '检索证据', import: '导入内容', extract: '整理大纲', compose: '汇总结果' },
  extract:  { understand: '理解请求', retrieve: '检索证据', import: '导入内容', extract: '整理大纲', compose: '汇总结果' },
  mixed:    { understand: '理解请求', retrieve: '检索证据', import: '导入内容', extract: '整理大纲', compose: '组织回答' },
};

const RANK: Record<ResearchStageStatus, number> = { pending: 0, active: 1, complete: 2 };
/** 单调不回退：只允许状态往前走（pending → active → complete） */
const promote = (cur: ResearchStageStatus, next: ResearchStageStatus): ResearchStageStatus =>
  RANK[next] > RANK[cur] ? next : cur;

/**
 * 把同一串进展事件归约成三阶段进度。streaming / hasContent 由回答本身给：
 * 首个 token 上屏即说明检索已结束、进入组织回答；回答落定则三阶段全完成。
 * 事件缺席（占位刚在飞）时停在「理解问题」——卡不等事件就先出现，不留白。
 */
export function deriveResearchStage(
  events: AgentProgressEvent[],
  { streaming, hasContent }: { streaming: boolean; hasContent: boolean },
): ResearchStageView {
  let understand: ResearchStageStatus = 'active';
  let retrieve: ResearchStageStatus = 'pending';
  let compose: ResearchStageStatus = 'pending';
  // 范围有两个来源：scope_decided 是模型自己定的（真范围），loop_started 是接线层按候选池
  // 拼的（兜底）。前者一到就压过后者，且不受事件到达顺序影响。
  let decidedScope: string | undefined;
  let fallbackScope: string | undefined;
  let currentText: string | undefined;
  let guardText: string | undefined;
  let round = 0;
  let toolCount = 0;
  let importCalls = 0;
  let importCount = 0;
  let outlineCount = 0;
  // 最后一次工具调用属于哪一类：决定 currentText 挂在中间的哪一行
  let currentKind: 'retrieval' | 'import' | 'outline' = 'retrieval';

  for (const event of events) {
    switch (event.kind) {
      case 'loop_started':
        understand = 'complete';
        retrieve = promote(retrieve, 'active');
        fallbackScope = event.text;
        break;
      case 'scope_decided':
        understand = 'complete';
        retrieve = promote(retrieve, 'active');
        decidedScope = event.text;
        break;
      case 'turn_started':
        understand = 'complete';
        retrieve = promote(retrieve, 'active');
        round++;
        break;
      case 'tool_started':
        understand = 'complete';
        retrieve = promote(retrieve, 'active');
        if (event.toolKind === 'import') importCalls++;
        else if (event.toolKind === 'outline') outlineCount++;
        else toolCount++;
        currentKind = event.toolKind ?? 'retrieval';
        currentText = event.text;
        break;
      case 'tool_finished':
        retrieve = promote(retrieve, 'active');
        currentKind = event.toolKind ?? currentKind;
        currentText = event.text;
        break;
      case 'books_imported':
        // 导入的条目数只认这条事件（工具调用记录），不碰 guards 那套检索计数——
        // 导入本来就被排除在检索/读页预算之外
        importCount += event.processed ?? event.books?.length ?? 0;
        break;
      case 'forced_closure':
      case 'answer_pending':
        understand = 'complete';
        retrieve = 'complete';
        compose = promote(compose, 'active');
        guardText = event.text;
        break;
    }
  }

  // 回答已经开始上屏：检索无论留痕与否都已结束（零工具直接作答同样走这条）
  if (hasContent) {
    understand = 'complete';
    retrieve = 'complete';
    compose = streaming ? promote(compose, 'active') : 'complete';
  }

  // 口径：本轮出现过的工具类别只有一类就按那一类说话，不止一类 → mixed；
  // 一件工具都没调仍是 research（历史行为：那也是一次普通问答）
  const kinds = [toolCount > 0, importCalls > 0, outlineCount > 0].filter(Boolean).length;
  const mode: ResearchStageMode = kinds > 1
    ? 'mixed'
    : importCalls > 0 ? 'import' : (outlineCount > 0 ? 'extract' : 'research');
  const label = STAGE_LABEL[mode];

  // 中间步骤：哪一类真的发生过就出哪一行（research 恒出检索行——那一轮没调工具时，
  // 「检索证据 · 0 次」正是改造前的样子）。各行共用同一个 retrieve 状态位，
  // 它表达的是「中间那段做完没有」，与措辞无关。
  const middle: ResearchStage[] = [];
  if (mode === 'research' || toolCount > 0) {
    middle.push({
      key: 'retrieve',
      label: label.retrieve,
      status: retrieve,
      countText: `· ${toolCount} 次`,
      ...(currentKind === 'retrieval' && currentText ? { activeText: currentText } : {}),
    });
  }
  if (importCalls > 0) {
    middle.push({
      key: 'import',
      label: label.import,
      status: retrieve,
      countText: `· ${importCount} 项`,
      ...(currentKind === 'import' && currentText ? { activeText: currentText } : {}),
    });
  }
  if (outlineCount > 0) {
    middle.push({
      key: 'extract',
      label: label.extract,
      status: retrieve,
      countText: `· ${outlineCount} 次`,
      ...(currentKind === 'outline' && currentText ? { activeText: currentText } : {}),
    });
  }

  return {
    mode,
    stages: [
      { key: 'understand', label: label.understand, status: understand },
      ...middle,
      { key: 'compose', label: label.compose, status: compose },
    ],
    scopeText: decidedScope ?? fallbackScope,
    round,
    toolCount,
    importCount,
    outlineCount,
    doneText: doneTextOf(mode, toolCount, importCount),
    currentText,
    guardText,
  };
}

/**
 * 完成后的卡首行。research 一支与改造前逐字相同。
 *
 * extract 一支只说「整理大纲」，不报改了几条：写没写进去要看变更回执（可能整批驳回或
 * 转为待确认），过程卡在这里替它报一个数字，就成了一句用户看得见的谎（PRD 13.8）。
 */
function doneTextOf(mode: ResearchStageMode, toolCount: number, importCount: number): string {
  if (mode === 'research') return `研究完成 · ${toolCount} 次检索`;
  if (mode === 'import') return `已完成 · 导入 ${importCount} 项`;
  if (mode === 'extract') return '已完成 · 整理大纲';
  return '已完成';
}
