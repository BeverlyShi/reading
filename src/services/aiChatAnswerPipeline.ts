/**
 * aiChatAnswerPipeline.ts — BEV-325 S7-① 作答环分段计划
 *
 * 负责：
 * - 将账本、充分性、用户问题规划为有序的回答段（intro + 多 Q 段 + 单段）
 * - 每段包含回答指令（instruction），生成阶段注入到 prompt
 *
 * 核心原则：
 * - 多 Q 场景：[总起段(intro)] + [Q1段] + [Q2段]...（non-no_coverage Q 各占一段）
 * - 单段场景：questions 空或全 no_coverage
 * - 无证据 + sufficiency.level==='none'：单段、声明书中无相关内容，禁止硬写
 */

import type { SubQuestion, Sufficiency } from './aiChatLedger';

export interface AnswerSegmentPlan {
  key: string;  // 'intro' | 'Q1'..'Q4' | 'single'
  instruction: string;  // 段的生成指令
}

/**
 * 规划作答段落：根据 questions、sufficiency、userMsg 生成有序段计划
 * @param questions 子问题清单（来自 ledger.questions）
 * @param sufficiency 充分性判定
 * @param userMsg 用户原始问题
 * @param gaps 未覆盖的内容（来自 sufficiency.gaps）
 * @returns 段计划有序数组
 */
export function planSegments(
  questions: SubQuestion[],
  sufficiency: Sufficiency | null,
  userMsg: string,
  gaps: string[] = [],
): AnswerSegmentPlan[] {
  // fallback 给 sufficiency 一个默认值
  const suff = sufficiency ?? { level: 'partial' as const, gaps: [] };

  // 筛出非 no_coverage 的问题
  const answerable = questions.filter(q => q.status !== 'no_coverage');

  // 场景 1：questions 非空 && 至少有 1 个非 no_coverage 的 Q
  if (questions.length > 0 && answerable.length > 0) {
    const segments: AnswerSegmentPlan[] = [];

    // intro 段：总起、点明下面按哪几个方面展开、不展开细节；gaps 如实列入
    const gapText = gaps.length > 0 ? `；同时，以下方面在书中无覆盖：${gaps.join('、')}` : '';
    const introInstruction = `你正在回答以下问题："${userMsg}"。 基于已核实的证据，按以下 ${answerable.length} 个方面逐一回应${gapText}，每个方面只写本段内容，不要重复已写部分或提前写下一方面。`;
    segments.push({
      key: 'intro',
      instruction: introInstruction,
    });

    // 每个可答问题一段
    answerable.forEach((q) => {
      segments.push({
        key: q.id,
        instruction: `【${q.id}】回应："${q.text}"。仅基于账本的证据，用 [E编号] 标注每个陈述句的来源。句末必须挂 [E 编号] 或编号列表。只写这一段，不要重复已写内容或写下一段。`,
      });
    });

    return segments;
  }

  // 场景 2：questions 空或全 no_coverage；或 sufficiency.level==='none'（无证据或认怂）
  if (suff.level === 'none') {
    // 无证据 + 认怂出口
    return [
      {
        key: 'single',
        instruction: `直接声明：书中没有找到与"${userMsg}"直接相关的内容。若用户想了解通用背景知识，可由你补充；但必须明示这是书外内容，例如"（这部分不在书里，出自我的理解）"。`,
      },
    ];
  }

  // 场景 3：questions 空或全 no_coverage + sufficiency 非 none（有部分证据）
  return [
    {
      key: 'single',
      instruction: `综合已核实的证据，围绕"${userMsg}"直接作答。每个陈述句用 [E编号] 标注出处；若涉及书中无覆盖的点，明示为书外知识。只写整体回答，不要分段。`,
    },
  ];
}
