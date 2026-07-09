/**
 * answerPhase.ts — BEV-325 S7-① 作答环流水线：分段串行 + 蕴含校验 + 局部重写
 *
 * 流程：
 * 1. 规划段（planSegments）
 * 2. 逐段生成 → 结构校验 → 蕴含校验 → 动作（放行/重写/删除）
 * 3. 段间拼接模拟流式回调，保证前端一致性
 * 4. 最后守门观察（detectGateSignals）
 */

import { chatComplete } from '../llm/llmClient';
import { buildSystemPrompt, E_CITATION_PROMPT_SUFFIX, CITATION_PROMPT_SUFFIX_NO_SOURCES, CONCEDE_PROMPT_SUFFIX } from '../prompts/chat';
import { renderLedgerForAnswer } from '../aiChatLedgerRender';
import { planSegments } from '../aiChatAnswerPipeline';
import { verifySegmentStructure, verifySegmentEntailment } from '../aiChatAnswerVerify';
import { detectGateSignals, stripUnverifiedQuotes, stripEmptySourceShells, stripTruncationLeak } from '../answerGate';
import * as trace from '../aiChatTrace';
import type { SendTurnContext } from './turnContext';
import type { LlmMessage } from '../llm/types';

interface SegmentResult {
  key: string;
  generated: string;  // 生成的段文本
  action: 'pass' | 'rewrite' | 'delete' | 'fallback';  // 动作
  deletedClaims: number;  // 被删除的 claim 句数
}


/**
 * 提取段内用 [E编号] 标注的陈述句
 * 简单实现：按 '\n' 分行，非空行即作为 claim
 */
function extractClaims(segment: string): string[] {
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
 * 生成单个段的内容（一次 chatComplete 调用）
 */
async function generateSegment(
  prevSegments: string,  // 已放行的前几段拼接
  segmentPlan: { key: string; instruction: string },
  tc: SendTurnContext,
): Promise<string> {
  const hasEvidence = tc.toolState.withCitation && tc.ledger.evidence.length > 0;

  // 组装 system prompt（同 answerPhase 原逻辑）
  const citationBlock = hasEvidence
    ? E_CITATION_PROMPT_SUFFIX
    : CITATION_PROMPT_SUFFIX_NO_SOURCES;

  const ledgerBlock = hasEvidence
    ? `\n\n${renderLedgerForAnswer(tc.ledger, tc.sufficiency ?? { level: 'partial', gaps: [] })}`
    : '';

  const concedeBlock = !hasEvidence && (tc.weakExit || tc.sufficiency?.level === 'none')
    ? CONCEDE_PROMPT_SUFFIX
    : '';

  // 构造消息：段指令 + 前文
  const genMessages: LlmMessage[] = [
    {
      role: 'system',
      content: buildSystemPrompt(tc.ctx) + citationBlock + ledgerBlock + concedeBlock,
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
    },
  );

  trace.traceModelDecision(result);
  trace.traceUsage(`作答轮·${segmentPlan.key}·生成`, result.usage);
  tc.usedTokens += result.usage?.totalTokens ?? 0;

  let content = result.content.trim();

  // 剥离〔检索判断〕标记（防御性）
  const judgmentRegex = /^\s*〔检索判断[:：][^〕]*〕\s*/;
  content = content.replace(judgmentRegex, '');

  return content;
}

export async function runAnswerPhase(tc: SendTurnContext): Promise<void> {
  const segments = planSegments(
    tc.ledger.questions,
    tc.sufficiency,
    tc.userMsg,
    tc.sufficiency?.gaps ?? [],
  );

  let emitted = '';  // 已放行拼接的内容
  const segmentResults: SegmentResult[] = [];
  let totalClaims = 0;
  let rewrittenSegs = 0;
  let deletedClaims = 0;

  // 流完三正则清理的白名单构造
  const whitelist: string[] = [tc.userMsg];
  if (tc.ledger.evidence && tc.ledger.evidence.length > 0) {
    whitelist.push(...tc.ledger.evidence.map(e => e.quote));
  }
  if (tc.toolState.sources && tc.toolState.sources.length > 0) {
    whitelist.push(...tc.toolState.sources.map(s => s.text));
  }

  // ─── 逐段处理 ───────────────────────────────────────────────────────────────
  for (const plan of segments) {
    let segmentText = '';
    let action: SegmentResult['action'] = 'pass';
    let segmentDeletedClaims = 0;

    try {
      // ① 生成段
      segmentText = await generateSegment(emitted, plan, tc);

      if (!segmentText.trim()) {
        // 空段跳过
        trace.traceExit(`[段 ${plan.key}] 生成为空，跳过`);
        segmentResults.push({
          key: plan.key,
          generated: '',
          action: 'delete',
          deletedClaims: 0,
        });
        continue;
      }

      // ② 结构校验：悬空 E 编号
      const structResult = verifySegmentStructure(segmentText, tc.ledger);
      if (structResult.danglingEIds.length > 0) {
        // 有悬空编号，进入重写路径
        const feedback = `以下编号在账本中不存在，请删除或替换为有效编号：E${structResult.danglingEIds.join(', E')}`;
        trace.traceExit(`[段 ${plan.key}] 结构校验失败，悬空编号：${structResult.danglingEIds.join(', ')}`);

        // 局部重写（一次）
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
              content: buildSystemPrompt(tc.ctx) + E_CITATION_PROMPT_SUFFIX + `\n\n${renderLedgerForAnswer(tc.ledger, tc.sufficiency ?? { level: 'partial', gaps: [] })}`,
            },
            ...rewriteMsg,
          ],
          {
            apiKey: tc.apiKey,
            maxTokens: 900,
            temperature: 0.2,
            thinking: false,
            toolChoice: 'none',
          },
        );

        segmentText = rewriteResult.content.trim().replace(/^\s*〔检索判断[:：][^〕]*〕\s*/, '');
        tc.usedTokens += rewriteResult.usage?.totalTokens ?? 0;
        action = 'rewrite';
        rewrittenSegs++;

        // 重写后再次结构校验
        const recheck = verifySegmentStructure(segmentText, tc.ledger);
        if (recheck.danglingEIds.length > 0) {
          // 重写后仍有悬空，强制删除这些句子
          const claimsToDelete = new Set<string>();
          extractClaims(segmentText).forEach(claim => {
            if (recheck.danglingEIds.some(id => claim.includes(`[E${id}]`) || claim.includes(`[E ${id}]`))) {
              claimsToDelete.add(claim);
            }
          });
          const { cleaned, count } = deleteClaimsFromSegment(segmentText, claimsToDelete);
          segmentText = cleaned;
          segmentDeletedClaims += count;
          deletedClaims += count;
        }
      } else {
        // ③ 蕴含校验
        tc.cb.onVerifying?.();
        const entailResult = await verifySegmentEntailment(segmentText, tc.ledger, tc.apiKey);

        if (entailResult.callFailed) {
          // 校验不可用，直接放行并打点
          trace.traceExit(`[段 ${plan.key}] 蕴含校验不可用，降级放行`);
        } else {
          // 有校验结果，判定是否存在失败
          const failedVerdicts = entailResult.verdicts.filter(v => v.verdict !== 'supported');
          if (failedVerdicts.length > 0) {
            // 有 partial/unsupported，进入重写路径
            const feedback = failedVerdicts
              .map(v => `「${v.claim}」— ${v.verdict === 'partial' ? '部分支撑' : '无支撑'}`)
              .join('; ');

            trace.traceExit(`[段 ${plan.key}] 蕴含校验失败，进入重写：${feedback}`);
            rewrittenSegs++;

            // 局部重写（一次）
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
              content: `${plan.instruction}\n\n[校验反馈] 以下句子的引用校验失败，请修改或删除：${feedback}`,
            });

            const rewriteResult = await chatComplete(
              'chat',
              [
                {
                  role: 'system',
                  content: buildSystemPrompt(tc.ctx) + E_CITATION_PROMPT_SUFFIX + `\n\n${renderLedgerForAnswer(tc.ledger, tc.sufficiency ?? { level: 'partial', gaps: [] })}`,
                },
                ...rewriteMsg,
              ],
              {
                apiKey: tc.apiKey,
                maxTokens: 900,
                temperature: 0.2,
                thinking: false,
                toolChoice: 'none',
              },
            );

            segmentText = rewriteResult.content.trim().replace(/^\s*〔检索判断[:：][^〕]*〕\s*/, '');
            tc.usedTokens += rewriteResult.usage?.totalTokens ?? 0;
            action = 'rewrite';

            // 重写后再校验，删除仍失败的 claim
            const recheck = await verifySegmentEntailment(segmentText, tc.ledger, tc.apiKey);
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
                deletedClaims += count;
              }
            }
          }
        }
      }

      // ④ 流完轻量清理（三正则）
      let cleanedSegment = segmentText;
      const cleanupEvents: string[] = [];

      const q1 = stripUnverifiedQuotes(cleanedSegment, whitelist);
      if (q1.removedCount > 0) {
        cleanedSegment = q1.cleaned;
        cleanupEvents.push(`伪引号删壳 ${q1.removedCount} 处`);
      }

      const q2 = stripEmptySourceShells(cleanedSegment);
      if (q2.removedCount > 0) {
        cleanedSegment = q2.cleaned;
        cleanupEvents.push(`空壳 ${q2.removedCount} 处`);
      }

      const q3 = stripTruncationLeak(cleanedSegment);
      if (q3.removedCount > 0) {
        cleanedSegment = q3.cleaned;
        cleanupEvents.push(`截断泄漏 ${q3.removedCount} 处`);
      }

      if (cleanupEvents.length > 0) {
        trace.traceExit(`[段 ${plan.key}·流完清理] ${cleanupEvents.join(' / ')}`);
      }

      // 首段（intro，定调段）从严兜底：校验/清理后为空不允许缺——用保守模板替代
      if (plan.key === 'intro' && cleanedSegment.trim().length === 0 && segments.length > 1) {
        cleanedSegment = '围绕你的问题，我在书中核实到以下内容：';
        action = 'fallback';
        trace.traceExit(`[段 intro] 为空 → 保守模板兜底（定调段不可缺）`);
      }

      // ⑤ 放行（模拟流式 + 拼接）
      if (cleanedSegment.trim().length > 0) {
        // 段间分隔符
        if (emitted.length > 0) {
          emitted += '\n\n';
          tc.cb.onToken('\n\n');
        }

        // 模拟流式 token 回调（同步调用）
        for (const token of cleanedSegment) {
          tc.cb.onToken(token);
        }

        emitted += cleanedSegment;
        const segClaims = extractClaims(cleanedSegment).length;
        totalClaims += segClaims;
      } else {
        // 段被删空
        action = 'delete';
        trace.traceExit(`[段 ${plan.key}] 经校验/清理后为空，丢弃`);
      }
    } catch (err) {
      trace.traceExit(`[段 ${plan.key}] 异常：${err instanceof Error ? err.message : String(err)}`);
      action = 'delete';
    }

    segmentResults.push({
      key: plan.key,
      generated: segmentText,
      action,
      deletedClaims: segmentDeletedClaims,
    });
  }

  // ─── 全篇为空兜底：所有段生成失败/被剥空（如 DSML 乱码被 llm 层拦截剥除）→ 报错不交白卷 ───
  if (!emitted.trim()) {
    throw new Error('模型本次输出异常（已拦截乱码或内容为空），请重试。');
  }

  // ─── 尾部处理：删除比例超阈值 ───────────────────────────────────────────────
  if (totalClaims > 0 && deletedClaims >= 2 && deletedClaims > totalClaims / 3) {
    const correction = '\n\n【更正说明】以上回答中部分表述因未能通过引用核对已被移除。若需了解详细原文，请翻阅原书相应章节。';
    tc.cb.onToken(correction);
    emitted += correction;
  }

  // ─── 守门观察 ───────────────────────────────────────────────────────────────
  const ledgerEIds = new Set(tc.ledger.evidence.map(e => e.id));
  const gateSignals = detectGateSignals(emitted, ledgerEIds, false, tc.toolState.didSearch);
  trace.traceGate(gateSignals, 'answer');
  if (gateSignals.wouldIntercept) {
    trace.traceExit(`[守门观察] 检测到拦截条件：无有效背书 / 编造编号 / 裸答风险`);
  }

  // ─── trace 汇总 ───────────────────────────────────────────────────────────────
  trace.traceFinalOutput(emitted);
  trace.traceExit(`[作答管道] 分段: ${segments.length}, 重写: ${rewrittenSegs}, 删除claim: ${deletedClaims}/${totalClaims}`);
  trace.traceTiming('总耗时', performance.now() - tc.t0);

  // ─── 回调 ─────────────────────────────────────────────────────────────────────
  tc.cb.onDone(emitted);
}
