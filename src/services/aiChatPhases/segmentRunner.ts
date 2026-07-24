/**
 * segmentRunner.ts — BEV-317 S7-① 拆分：单段生成/校验/重写逻辑
 *
 * 从 answerPhase.ts 抽出的单段处理模块：
 * - generateSegment：生成单个段
 * - verifyStructure/Entailment：校验逻辑（代理调用到 aiChatAnswerVerify）
 * - rewriteSegment：合并两条重写路径的重复逻辑
 * - processSegment：装下单段的全生命周期（生成→校验→重写→复查）
 */

import { chatComplete } from '../llm/llmClient';
import { buildSystemPrompt, E_CITATION_PROMPT_SUFFIX, NO_EVIDENCE_PROMPT_SUFFIX } from '../prompts/chat';
import { renderLedgerForAnswer } from '../aiChatLedgerRender';
import { verifySegmentStructure, verifySegmentEntailment } from '../aiChatAnswerVerify';
import * as trace from '../aiChatTrace';
import type { SendTurnContext } from './turnContext';
import type { LlmMessage } from '../llm/types';

export interface SegmentResult {
  key: string;
  generated: string;  // 生成的段文本
  action: 'pass' | 'rewrite' | 'delete' | 'fallback';  // 动作
  deletedClaims: number;  // 被删除的 claim 句数
}

interface ProcessSegmentResult {
  text: string;
  action: 'pass' | 'rewrite' | 'delete' | 'fallback';
  deletedClaims: number;
  emptyGeneration: boolean;
}

/**
 * 组装作答阶段的 system prompt（含条件判断无证据场景）
 */
function buildAnswerSystem(tc: SendTurnContext): string {
  const hasEvidence = tc.toolState.withCitation && tc.ledger.evidence.length > 0;
  const citationBlock = hasEvidence
    ? E_CITATION_PROMPT_SUFFIX
    : NO_EVIDENCE_PROMPT_SUFFIX;
  const ledgerBlock = hasEvidence
    ? `\n\n${renderLedgerForAnswer(tc.ledger, tc.sufficiency ?? { level: 'partial', gaps: [] })}`
    : '';
  return buildSystemPrompt(tc.ctx) + citationBlock + ledgerBlock;
}

/**
 * 提取段内用 [E编号] 标注的陈述句
 * 简单实现：按 '\n' 分行，非空行即作为 claim
 */
export function extractClaims(segment: string): string[] {
  return segment
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0);
}

/**
 * 删除 claims 中特定句子（按字符串匹配）
 */
function deleteClaimsFromSegment(segment: string, claimsToDelete: Set<string>): { cleaned: string; count: number } {
  const lines = segment.split('\n');
  const kept = lines.filter(line => {
    const trimmed = line.trim();
    return trimmed.length === 0 || !claimsToDelete.has(trimmed);
  });
  const cleaned = kept.join('\n').trim();
  const deleted = lines.length - kept.length;
  return { cleaned, count: deleted };
}

/**
 * 剥离〔检索判断〕标记（不限位置，只替换首个出现）
 * 正则不带 g 标志，保持只替换首个标记的行为。补 trim 恢复边缘空白清理
 * （原限行首正则会吞周围空白，现改为不限位置后需显式 trim 防止遗留行首空白）
 */
function stripJudgmentMarker(content: string): string {
  const judgmentRegex = /〔检索判断[:：][^〕]*〕/;
  return content.replace(judgmentRegex, '').trim();
}

/**
 * 生成单个段的内容（一次 chatComplete 调用）
 */
async function generateSegment(
  prevSegments: string,  // 已放行的前几段拼接
  segmentPlan: { key: string; instruction: string },
  tc: SendTurnContext,
): Promise<string> {
  // 构造消息：段指令 + 前文
  const genMessages: LlmMessage[] = [
    {
      role: 'system',
      content: buildAnswerSystem(tc),
    },
    ...tc.convo,
  ];

  // 添加已放行的前文，保证段间连贯
  if (prevSegments.length > 0) {
    genMessages.push({
      role: 'assistant',
      content: prevSegments,
    });
  }

  // 段指令（禁止工具、证据冻结）
  genMessages.push({
    role: 'user',
    content: segmentPlan.instruction,
  });

  trace.traceContext(`作答轮·${segmentPlan.key}·生成`, genMessages);

  const result = await chatComplete(
    'chat',
    genMessages,
    {
      apiKey: tc.apiKey,
      maxTokens: 900,
      temperature: 0.2,
      thinking: false,
      // 禁止工具调用（证据冻结）
      toolChoice: 'none',
      signal: tc.signal,  // BEV-343：中止信号透传
    },
  );

  trace.traceModelDecision(result);
  trace.traceUsage(`作答轮·${segmentPlan.key}·生成`, result.usage);
  tc.usedTokens += result.usage?.totalTokens ?? 0;

  let content = result.content.trim();

  // 剥离〔检索判断〕标记
  content = stripJudgmentMarker(content);

  return content;
}

/**
 * 合并两条重写路径的共同逻辑（消息拼装 + chatComplete + 标记剥离）
 * 返回重写后的段文本
 */
async function rewriteSegment(
  feedback: string,
  emitted: string,
  plan: { key: string; instruction: string },
  tc: SendTurnContext,
): Promise<string> {
  const rewriteMsg: LlmMessage[] = [
    ...tc.convo,
  ];
  if (emitted.length > 0) {
    rewriteMsg.push({
      role: 'assistant',
      content: emitted,
    });
  }
  rewriteMsg.push({
    role: 'user',
    content: `${plan.instruction}\n\n[校验反馈] ${feedback}`,
  });

  const rewriteResult = await chatComplete(
    'chat',
    [
      {
        role: 'system',
        content: buildAnswerSystem(tc),
      },
      ...rewriteMsg,
    ],
    {
      apiKey: tc.apiKey,
      maxTokens: 900,
      temperature: 0.2,
      thinking: false,
      toolChoice: 'none',
      signal: tc.signal,  // BEV-343：中止信号透传
    },
  );

  tc.usedTokens += rewriteResult.usage?.totalTokens ?? 0;

  let content = rewriteResult.content.trim();
  content = stripJudgmentMarker(content);
  return content;
}

/**
 * 单段的全生命周期处理：生成 → 结构校验 → 蕴含校验 → 重写/复查 → 返回最终结果
 * 包含 trace 打点、计数逻辑，但不处理段间拼接和流式回调（那些由编排层处理）
 */
export async function processSegment(
  plan: { key: string; instruction: string; title?: string },
  emitted: string,
  tc: SendTurnContext,
): Promise<ProcessSegmentResult> {
  let segmentText = '';
  let action: ProcessSegmentResult['action'] = 'pass';
  let segmentDeletedClaims = 0;

  // ① 生成段
  segmentText = await generateSegment(emitted, plan, tc);

  if (!segmentText.trim()) {
    // 空段跳过
    trace.traceExit(`[段 ${plan.key}] 生成为空，跳过`);
    return {
      text: '',
      action: 'delete',
      deletedClaims: 0,
      emptyGeneration: true,
    };
  }

  // ② 结构校验：悬空 E/W 编号
  const structResult = verifySegmentStructure(segmentText, tc.ledger);
  const hasDanglingE = structResult.danglingEIds.length > 0;
  const hasDanglingW = (structResult.danglingWIds?.length ?? 0) > 0;

  if (hasDanglingE || hasDanglingW) {
    // 有悬空编号（E 或 W），进入重写路径
    const eMsg = hasDanglingE ? `E${structResult.danglingEIds.join(', E')}` : '';
    const wMsg = hasDanglingW ? `W${structResult.danglingWIds!.join(', W')}` : '';
    const bulletList = [eMsg, wMsg].filter(Boolean).join('、');
    const feedback = `以下编号在账本中不存在，请删除或替换为有效编号：${bulletList}`;
    trace.traceExit(`[段 ${plan.key}] 结构校验失败，悬空编号：${bulletList}`);

    // 局部重写（一次）
    segmentText = await rewriteSegment(feedback, emitted, plan, tc);
    action = 'rewrite';

    // 重写后再次结构校验
    const recheck = verifySegmentStructure(segmentText, tc.ledger);
    const recheckDanglingE = recheck.danglingEIds.length > 0;
    const recheckDanglingW = (recheck.danglingWIds?.length ?? 0) > 0;

    if (recheckDanglingE || recheckDanglingW) {
      // 重写后仍有悬空，强制删除这些句子
      const claimsToDelete = new Set<string>();
      extractClaims(segmentText).forEach(claim => {
        const hasInvalidE = recheckDanglingE && recheck.danglingEIds.some(id => claim.includes(`[E${id}]`) || claim.includes(`[E ${id}]`));
        const hasInvalidW = recheckDanglingW && recheck.danglingWIds!.some(id => claim.includes(`[W${id}]`) || claim.includes(`[W ${id}]`));
        if (hasInvalidE || hasInvalidW) {
          claimsToDelete.add(claim);
        }
      });
      const { cleaned, count } = deleteClaimsFromSegment(segmentText, claimsToDelete);
      segmentText = cleaned;
      segmentDeletedClaims += count;
    }
  } else {
    // ③ 蕴含校验
    tc.cb.onVerifying?.();
    const reviewStarted = performance.now();
    const entailResult = await verifySegmentEntailment(segmentText, tc.ledger, tc.apiKey);
    trace.traceTiming('Review', performance.now() - reviewStarted);

    if (entailResult.callFailed) {
      // 校验不可用，直接放行并打点
      trace.traceExit(`[段 ${plan.key}] 蕴含校验不可用，降级放行`);
      // BEV-326 S8：打点校验事件（降级）
      trace.traceVerify(tc.turnType, plan.key, 0, 0, 0, 'fallback');
    } else {
      // 有校验结果，判定是否存在失败
      const failedVerdicts = entailResult.verdicts.filter(v => v.verdict !== 'supported');
      const supportedCount = entailResult.verdicts.filter(v => v.verdict === 'supported').length;
      const partialCount = entailResult.verdicts.filter(v => v.verdict === 'partial').length;
      const unsupportedCount = entailResult.verdicts.filter(v => v.verdict === 'unsupported').length;
      if (failedVerdicts.length > 0) {
        // 有 partial/unsupported，进入重写路径
        const feedback = failedVerdicts
          .map(v => `「${v.claim}」— ${v.verdict === 'partial' ? '部分支撑' : '无支撑'}`)
          .join('; ');

        trace.traceExit(`[段 ${plan.key}] 蕴含校验失败，进入重写：${feedback}`);
        // BEV-326 S8：打点校验事件（重写）
        trace.traceVerify(tc.turnType, plan.key, supportedCount, partialCount, unsupportedCount, 'rewrite');

        // 局部重写（一次）
        segmentText = await rewriteSegment(
          `以下句子的引用校验失败，请修改或删除：${feedback}`,
          emitted,
          plan,
          tc,
        );
        action = 'rewrite';

        // 重写后再校验，删除仍失败的 claim
        const recheckStarted = performance.now();
        const recheck = await verifySegmentEntailment(segmentText, tc.ledger, tc.apiKey);
        trace.traceTiming('Review', performance.now() - recheckStarted);
        if (!recheck.callFailed) {
          const stillFailed = recheck.verdicts.filter(v => v.verdict !== 'supported');
          if (stillFailed.length > 0) {
            const claimsToDelete = new Set<string>();
            stillFailed.forEach(v => {
              claimsToDelete.add(v.claim);
            });
            const { cleaned, count } = deleteClaimsFromSegment(segmentText, claimsToDelete);
            segmentText = cleaned;
            segmentDeletedClaims += count;
          }
        }
      } else {
        // 无失败的 verdict，直接放行（pass 动作）
        // BEV-326 S8：打点校验事件（放行）
        trace.traceVerify(tc.turnType, plan.key, supportedCount, partialCount, unsupportedCount, 'pass');
      }
    }
  }

  return {
    text: segmentText,
    action,
    deletedClaims: segmentDeletedClaims,
    emptyGeneration: false,
  };
}
