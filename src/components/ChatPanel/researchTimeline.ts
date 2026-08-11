/**
 * researchTimeline.ts — 研究过程时间线的归约（纯函数，不依赖 React）
 *
 * 数据源就是已经在上屏的进展事件（`AgentProgressEvent`，由 agentV2/appEntry.ts 的 uiSink
 * 从 research_* runtime 事件翻译而来）：轻量进度条只取最近几行做「没卡死」的提示，这里把
 * 同一串事件按轮次归成结构，供「过程」视图展开看全程。两者共用一条通道，互不影响。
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
