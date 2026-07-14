/**
 * answerPhase.ts — BEV-325 S7-① 作答环流水线：分段串行 + 蕴含校验 + 局部重写
 *
 * 流程：
 * 1. 规划段（planSegments）
 * 2. 逐段生成 → 结构校验 → 蕴含校验 → 动作（放行/重写/删除）
 * 3. 段间拼接模拟流式回调，保证前端一致性
 * 4. 最后守门观察（detectGateSignals）
 */

import { planSegments, scrubInternalTerms } from '../aiChatAnswerPipeline';
import { detectGateSignals } from '../answerGate';
import { rethrowIfAborted } from '../llm/types';
import { stripDanglingMarkers } from '../stripDanglingMarkers';
import * as trace from '../aiChatTrace';
import type { SendTurnContext } from './turnContext';
import { processSegment, extractClaims, type SegmentResult } from './segmentRunner';

export async function runAnswerPhase(tc: SendTurnContext): Promise<void> {
  const segments = planSegments(
    tc.ledger.questions,
    tc.sufficiency,
    tc.userMsg,
  );

  let emitted = '';  // 已放行拼接的内容
  const segmentResults: SegmentResult[] = [];
  let totalClaims = 0;
  let rewrittenSegs = 0;
  let deletedClaims = 0;

  // ─── 逐段处理 ───────────────────────────────────────────────────────────────
  for (const plan of segments) {
    // BEV-343：段间中止检查
    if (tc.signal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    let action: SegmentResult['action'] = 'pass';
    let segmentText = '';
    let segmentDeletedClaims = 0;

    try {
      // 处理单段：① 生成 ② 结构校验+重写+复查 ③ 蕴含校验+重写+复查
      const result = await processSegment(plan, emitted, tc);

      // 如果生成为空，直接记录并跳过放行
      if (result.emptyGeneration) {
        segmentResults.push({
          key: plan.key,
          generated: '',
          action: 'delete',
          deletedClaims: 0,
        });
        continue;
      }

      segmentText = result.text;
      action = result.action;
      segmentDeletedClaims = result.deletedClaims;
      deletedClaims += result.deletedClaims;

      if (action === 'rewrite') {
        rewrittenSegs++;
      }

      // ④ 放行（模拟流式 + 拼接）
      if (segmentText.trim().length > 0) {
        // 先清洗内部术语
        let displaySegment = scrubInternalTerms(segmentText);

        // 段间分隔符
        if (emitted.length > 0) {
          emitted += '\n\n';
          tc.cb.onToken('\n\n');
        }

        // 如果有 title（多 Q 场景 && answerable >= 2 时），在段开头拼接
        if (plan.title) {
          // BEV-317 修复：段首标题与装配标题重复时去重（真机实证的存量 bug）
          const dedupedSegment = stripLeadingTitleEcho(displaySegment, plan.title);
          displaySegment = `**${plan.title}**\n\n${dedupedSegment}`;
        }

        // 模拟流式 token 回调（同步调用）
        for (const token of displaySegment) {
          tc.cb.onToken(token);
        }

        emitted += displaySegment;
        // 统计段内 claim 数
        const segClaims = extractClaims(segmentText).length;
        totalClaims += segClaims;
      } else {
        // 段被删空（校验过程中被清空）
        action = 'delete';
        trace.traceExit(`[段 ${plan.key}] 经校验后为空，丢弃`);
      }
    } catch (err) {
      // BEV-343：中止异常必须穿透
      rethrowIfAborted(err, tc.signal);
      trace.traceExit(`[段 ${plan.key}] 异常：${err instanceof Error ? err.message : String(err)}`);
      action = 'delete';
      segmentText = '';
      segmentDeletedClaims = 0;
    }

    segmentResults.push({
      key: plan.key,
      generated: segmentText,
      action,
      deletedClaims: segmentDeletedClaims,
    });
  }

  // ─── gaps 无覆盖披露尾注：多 Q 场景且有无覆盖内容时，追加确定性尾注 ───
  const hasQSegments = segments.some(seg => seg.key.startsWith('Q'));
  const gaps = tc.sufficiency?.gaps ?? [];
  if (hasQSegments && gaps.length > 0 && emitted.trim()) {
    // 多 Q 场景下，在末尾追加无覆盖披露
    const gapNote = `\n\n（说明：以下方面书中未找到相关内容——${gaps.join('、')}）`;
    for (const token of gapNote) {
      tc.cb.onToken(token);
    }
    emitted += gapNote;
    trace.traceExit(`[gaps 尾注] 多 Q 场景下追加无覆盖披露：${gaps.join('、')}`);
  }

  // ─── 全篇为空兜底：所有段生成失败/被剥空（如 DSML 乱码被 llm 层拦截剥除）→ 产出确定性兜底文案 ───
  if (!emitted.trim()) {
    let fallbackText: string;
    if (tc.sufficiency?.level === 'none') {
      // 认怂出口：无证据或连续弱命中
      fallbackText = '没有在书中找到与这个问题直接相关的内容。你可以换个问法（比如换用书里的原词），或者切换到其他书籍/主题再试。';
    } else {
      // 模型输出异常（不是认怂）
      fallbackText = '抱歉，这次没有生成出可靠的回答（模型输出异常）。请重试一次；若反复出现请告诉我。';
    }

    // 当 gaps 非空时，末尾追加无覆盖披露
    const gaps = tc.sufficiency?.gaps ?? [];
    if (gaps.length > 0) {
      fallbackText += `\n\n（书中未找到相关内容的方面：${gaps.join('、')}）`;
    }

    // 兜底文案模拟流式回调
    for (const token of fallbackText) {
      tc.cb.onToken(token);
    }

    emitted = fallbackText;
    trace.traceExit(`[全篇为空] → 产出兜底文案（原因：${tc.sufficiency?.level === 'none' ? '无证据' : '模型异常'}）`);
  }

  // ─── 尾部处理：删除比例超阈值 ───────────────────────────────────────────────
  if (totalClaims > 0 && deletedClaims >= 2 && deletedClaims > totalClaims / 3) {
    const correction = '\n\n【更正说明】以上回答中部分表述因未能通过引用核对已被移除。若需了解详细原文，请翻阅原书相应章节。';
    tc.cb.onToken(correction);
    emitted += correction;
  }

  // ─── 守门观察 ───────────────────────────────────────────────────────────────
  // BEV-329：E/W 独立编号——按 source 拆两个集合，W 混进 E 集合会让编造的 [E n] 借 W 同号蒙混
  const ledgerEIds = new Set(tc.ledger.evidence.filter(e => e.source !== 'web').map(e => e.id));
  const ledgerWIds = new Set(tc.ledger.evidence.filter(e => e.source === 'web').map(e => e.id));
  const gateSignals = detectGateSignals(emitted, ledgerEIds, false, tc.toolState.didSearch, ledgerWIds);
  trace.traceGate(gateSignals, 'answer', tc.turnType);  // BEV-326 S8：增加 turnType
  if (gateSignals.wouldIntercept) {
    trace.traceExit(`[守门观察] 检测到拦截条件：无有效背书 / 编造编号 / 裸答风险`);
  }

  // BEV-342：兜底剥离（末尾守门强化）——若检测到编造编号，剥离悬空角标
  let finalEmitted = emitted;
  const hasInvalidE = gateSignals.invalidEIds.length > 0;
  const hasInvalidW = gateSignals.invalidWIds && gateSignals.invalidWIds.length > 0;
  if (hasInvalidE || hasInvalidW) {
    const strippedCount = (gateSignals.invalidEIds.length ?? 0) + (gateSignals.invalidWIds?.length ?? 0);
    finalEmitted = stripDanglingMarkers(emitted, tc.ledger);
    trace.traceExit(`[兜底剥离] 摘除 ${strippedCount} 个无效角标（E${gateSignals.invalidEIds.length}、W${gateSignals.invalidWIds?.length ?? 0}）`);
  }

  // ─── trace 汇总 ───────────────────────────────────────────────────────────────
  trace.traceFinalOutput(finalEmitted);
  trace.traceExit(`[作答管道] 分段: ${segments.length}, 重写: ${rewrittenSegs}, 删除claim: ${deletedClaims}/${totalClaims}`);
  // BEV-326 S8：作答汇总打点
  trace.traceAnswerSummary(tc.turnType, totalClaims, deletedClaims, rewrittenSegs, segments.length);
  trace.traceTiming('总耗时', performance.now() - tc.t0);

  // ─── 回调 ─────────────────────────────────────────────────────────────────────
  tc.cb.onDone(finalEmitted);
}

/**
 * BEV-317 存量修复：去重段首标题与装配标题的重复。
 * 真机实证：模型有时在段首自我复述装配的标题，导致重复。
 * @param text 段文本（已 scrub 内部术语）
 * @param title 将要装配的标题
 * @returns 去重后的文本（若首行与 title 重复则剥掉该行及紧邻空行）
 */
export function stripLeadingTitleEcho(text: string, title: string): string {
  if (!title || !text) return text;

  // 规范化标题：去粗体、去标题标记、去空白、去末尾标点
  const normalize = (s: string): string =>
    s.replace(/\*\*/g, '').replace(/^#+\s*/g, '').trim().replace(/[？?。，、；：:）)]*$/, '');

  const normalizedTitle = normalize(title);
  // 规范化后标题为空（纯标点/空白）→ 防止与空首行误匹配，直接返回原文本
  if (!normalizedTitle) return text;

  const lines = text.split('\n');
  if (lines.length === 0) return text;

  const firstLineNormalized = normalize(lines[0]);
  if (firstLineNormalized === normalizedTitle) {
    // 首行与 title 重复：剥掉首行 + 紧邻空行
    let idx = 1;
    while (idx < lines.length && lines[idx].trim() === '') {
      idx++;
    }
    return lines.slice(idx).join('\n');
  }

  return text;
}
