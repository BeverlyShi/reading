/**
 * research/researchOutput.ts — 过程态 → 冻结产出（BEV-363）
 *
 * ResearchState 是研究过程的事实来源，ResearchOutput 是交给作答环的冻结产出。
 * 这里只做汇总，不做判断：问题解没解、缺什么，都是 Supervisor 已经写进状态的结论。
 *
 * coverage 必须诚实：把没查到的问题算进 complete，等于让作答环把「没查到」
 * 讲成「查到了」——那是最难被用户发现的错误。
 */

import type {
  Evidence,
  ResearchBaseContext,
  ResearchOutput,
  ResearchPlanQuestion,
  ResearchQuestionState,
} from '../protocol';
import { AGENT_V2_SCHEMA_VERSION } from '../protocol';

export interface BuildResearchOutputInput {
  base: ResearchBaseContext;
  questions: ResearchPlanQuestion[];
  states: Map<string, ResearchQuestionState>;
  evidence: Evidence[];
}

function findingStatus(evidence: Evidence[]): ResearchOutput['findings'][number]['status'] {
  if (evidence.length === 0) return 'inconclusive';
  const supports = evidence.some(e => e.relation === 'supports');
  // 只有反驳证据时如实记 contradicted——把它压成 inconclusive 会丢掉一个真实结论
  return supports ? 'supported' : 'contradicted';
}

export function buildResearchOutput(input: BuildResearchOutputInput): ResearchOutput {
  const byQuestion = new Map<string, Evidence[]>();
  for (const item of input.evidence) {
    const bucket = byQuestion.get(item.questionId);
    if (bucket) bucket.push(item);
    else byQuestion.set(item.questionId, [item]);
  }

  const findings = input.questions.map(question => {
    const state = input.states.get(question.questionId);
    const evidence = byQuestion.get(question.questionId) ?? [];
    return {
      questionId: question.questionId,
      researchQuestion: question.question,
      status: state?.status === 'resolved'
        ? findingStatus(evidence)
        : ('inconclusive' as const),
      conclusion: state?.findingSummary
        ?? state?.remainingGap
        ?? '在可检索范围内没有找到能回答这个问题的材料。',
      evidenceIds: evidence.map(e => e.id),
    };
  });

  const unresolved = input.questions.filter(
    q => input.states.get(q.questionId)?.status !== 'resolved',
  );
  const gaps = unresolved
    .map(q => input.states.get(q.questionId)?.remainingGap)
    .filter((gap): gap is string => Boolean(gap));

  // 同一问题上同时存在支持与反驳，就是一处需要作答环如实呈现的分歧
  const conflicts = input.questions
    .map(q => ({ questionId: q.questionId, question: q.question, evidence: byQuestion.get(q.questionId) ?? [] }))
    .filter(item => item.evidence.some(e => e.relation === 'supports')
      && item.evidence.some(e => e.relation === 'contradicts'))
    .map(item => ({
      description: `关于「${item.question}」，检索到的材料相互矛盾。`,
      evidenceIds: item.evidence.map(e => e.id),
    }));

  const limitations: string[] = [];
  if (input.base.task.scopeConfidence === 'low') {
    limitations.push('研究范围是根据上下文推断的，可能与你实际想问的对象不一致。');
  }
  const unusable = input.base.resources.filter(r => r.availability !== 'available');
  if (unusable.length > 0) {
    limitations.push(
      `以下资源当前无法检索，未纳入本次查证：${unusable.map(r => r.label).join('、')}。`,
    );
  }

  return {
    schemaVersion: AGENT_V2_SCHEMA_VERSION,
    task: {
      resolvedQuestion: input.base.task.resolvedQuestion,
      resolvedScope: input.base.task.resolvedScope,
      sourceConstraint: input.base.task.sourceConstraint,
      answerRequirements: input.base.task.answerRequirements,
    },
    findings,
    evidenceLedger: input.evidence,
    coverage: {
      status: unresolved.length === 0 ? 'complete' : 'partial',
      unresolvedQuestionIds: unresolved.map(q => q.questionId),
      gaps,
      conflicts,
      limitations,
    },
  };
}
