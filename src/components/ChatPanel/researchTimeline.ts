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
        current().steps.push({ kind: 'tool', text: event.text });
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

/** 折叠标题上的计数：只数工具调用，轮次标题与提示行不计 */
export function countTimelineTools(rounds: ResearchTimelineRound[]): number {
  return rounds.reduce((sum, round) => sum + round.steps.filter(step => step.kind === 'tool').length, 0);
}

/* ── 三阶段研究卡：六类事件 → 理解问题 / 检索证据 / 组织回答 ────────────────── */

export type ResearchStageStatus = 'pending' | 'active' | 'complete';
export type ResearchStageKey = 'understand' | 'retrieve' | 'compose';

export interface ResearchStage {
  key: ResearchStageKey;
  label: string;
  status: ResearchStageStatus;
}

export interface ResearchStageView {
  stages: ResearchStage[];
  /** 检索范围摘要，挂在卡副标题：优先 scope_decided（模型定的真范围），否则 loop_started */
  scopeText?: string;
  /** 轮次 = turn_started 出现次数（不解析文案） */
  round: number;
  /** 工具调用次数 */
  toolCount: number;
  /** 检索阶段正在做/刚做完的事（active 行右侧） */
  currentText?: string;
  /** 护栏收口提示（forced_closure / answer_pending） */
  guardText?: string;
}

const STAGE_LABEL: Record<ResearchStageKey, string> = {
  understand: '理解问题',
  retrieve: '检索证据',
  compose: '组织回答',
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
        toolCount++;
        currentText = event.text;
        break;
      case 'tool_finished':
        retrieve = promote(retrieve, 'active');
        currentText = event.text;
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

  return {
    stages: [
      { key: 'understand', label: STAGE_LABEL.understand, status: understand },
      { key: 'retrieve', label: STAGE_LABEL.retrieve, status: retrieve },
      { key: 'compose', label: STAGE_LABEL.compose, status: compose },
    ],
    scopeText: decidedScope ?? fallbackScope,
    round,
    toolCount,
    currentText,
    guardText,
  };
}
