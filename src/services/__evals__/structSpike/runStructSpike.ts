/**
 * runStructSpike.ts — BEV-319 结构化状态输出 spike 的 orchestrator
 *
 * 职责：
 *  - 解析选项（书籍/通道/题目范围）
 *  - 循环调用 runSingleQuestion
 *  - 汇总统计
 *  - 注册 window.__runStructSpike + auto-run
 */

import { chatComplete } from '../../llm/llmClient';
import { getAllBooks } from '../../bookService';
import { isBookSearchable } from '../../bookAnalysisService';
import type { BookContext } from '../../aiChatService';
import {
  SPIKE_QUESTIONS,
} from './structSpikeProtocol';
import {
  type RoundRecord,
  type QuestionRecord,
  type SummaryRecord,
} from './spikeUtils';
import { appendSpikeResult } from './spikeFileSink';
import { runSingleQuestion } from './runQuestionRound';
import { calculateChannelMetrics, printChannelMetrics } from './summaryCalculator';

// ──────────────────────────────────────────────────────────────────
// 类型
// ──────────────────────────────────────────────────────────────────

export interface SpikeRunOpts {
  bookId?: string;
  channels?: Array<'text' | 'tool'>;
  only?: string; // 只跑某个问题 ID（Q1, Q2, ...）
  /** 关闭思考模式跑（试验「关思考换 toolChoice:required 强约束」的变体） */
  thinkingOff?: boolean;
}

// ──────────────────────────────────────────────────────────────────
// 书籍解析
// ──────────────────────────────────────────────────────────────────

/**
 * 解析书籍上下文（单书）。
 */
async function resolveBookCtx(bookId?: string): Promise<BookContext | null> {
  const books = await getAllBooks();
  if (!books.length) {
    console.error('[structSpike] 未找到任何书籍');
    return null;
  }

  let book: typeof books[number] | undefined;
  if (bookId) {
    book = books.find((b: typeof books[number]) => b.id === bookId);
    if (!book) {
      console.error(`[structSpike] 未找到书籍 ${bookId}`);
      return null;
    }
  } else {
    // 取第一本可搜索的书
    for (const b of books) {
      if (await isBookSearchable(b.id)) {
        book = b;
        break;
      }
    }
    if (!book) {
      console.error('[structSpike] 无可搜索的书籍');
      return null;
    }
  }

  return {
    bookId: book.id,
    title: book.title,
    author: book.author || '',
    currentChapter: '',
  };
}

// ──────────────────────────────────────────────────────────────────
// 主 runner
// ──────────────────────────────────────────────────────────────────

/**
 * 主 runner：跑所有题目/通道。
 */
export async function runStructSpike(opts: SpikeRunOpts = {}): Promise<void> {
  // eslint-disable-next-line no-console
  console.log('%c[structSpike] 开始 spike 运行', 'color:#2450E6;font-weight:600');

  // 预先调用一次 chatComplete 以触发 Keychain 打开（可能弹框）
  try {
    await chatComplete('research', [{ role: 'system', content: 'test' }], { maxTokens: 1 });
  } catch {
    // 这里只是试探，不需要处理错误；真正的调用会重试
  }

  const ctx = await resolveBookCtx(opts.bookId);
  if (!ctx) return;

  const channels: Array<'text' | 'tool'> = opts.channels ?? ['text', 'tool'];
  const questions = opts.only
    ? SPIKE_QUESTIONS.filter(q => q.id === opts.only)
    : SPIKE_QUESTIONS;

  const allRecords: Array<RoundRecord | QuestionRecord | SummaryRecord> = [];
  let totalTokens = 0;
  let abortCount = 0;

  for (const qDef of questions) {
    for (const channel of channels) {
      try {
        // eslint-disable-next-line no-console
        console.log(`  跑 ${qDef.id} (${channel})`);

        const result = await runSingleQuestion(
          channel,
          qDef.id,
          qDef.text,
          qDef.shape,
          ctx,
          opts.thinkingOff,
        );

        // 落盘轮记录
        for (const record of result.records) {
          allRecords.push(record);
          totalTokens += record.usage?.totalTokens ?? 0;
          await appendSpikeResult(record);
        }

        if (result.endReason === 'abort') {
          abortCount++;
        }

        // 落盘题汇总
        const questionRecord: QuestionRecord = {
          kind: 'question',
          channel,
          questionId: qDef.id,
          shape: qDef.shape,
          rounds: result.rounds,
          endReason: result.endReason,
          successRate: result.successRate,
          toolChoiceUsed: result.toolChoiceUsed,
          error: result.error,
          requiredFallbackError: result.requiredFallbackError,
          stateRounds: result.stateRounds,
          searchRounds: result.searchRounds,
          invalidRounds: result.invalidRounds,
          finalStateDone: result.finalStateDone,
        };
        allRecords.push(questionRecord);
        await appendSpikeResult(questionRecord);
      } catch (e) {
        console.error(`[structSpike] 跑 ${qDef.id} (${channel}) 失败:`, e);
        abortCount++;
      }
    }
  }

  // 汇总统计（按通道分别聚合）
  const roundRecords = allRecords.filter((r): r is RoundRecord => r.kind === 'round');
  const questionRecords = allRecords.filter((r): r is QuestionRecord => r.kind === 'question');

  // 按通道分别计算并落 summary
  for (const ch of channels) {
    const channelRounds = roundRecords.filter(r => r.channel === ch);
    if (channelRounds.length === 0) continue;

    const channelQuestions = questionRecords.filter(r => r.channel === ch);
    const metrics = calculateChannelMetrics(channelRounds, channelQuestions);

    const summary: SummaryRecord = {
      kind: 'summary',
      channel: ch,
      totalQuestions: questions.length,
      totalRounds: channelRounds.length,
      stateRounds: metrics.stateRounds,
      searchRounds: metrics.searchRounds,
      invalidRounds: metrics.invalidRounds,
      parseSuccessRate: metrics.parseSuccessRate,
      verbatimPassRate: metrics.verbatimPassRate,
      dupIdCount: metrics.dupIdCount,
      danglingRefCount: metrics.danglingRefCount,
      statusIllegalCount: metrics.statusIllegalCount,
      finalDoneCount: metrics.finalDoneCount,
      abortCount: metrics.abortCount,
      totalTokens: metrics.totalTokens,
    };
    allRecords.push(summary);
    await appendSpikeResult(summary);
  }

  // 汇总表输出
  // eslint-disable-next-line no-console
  console.table(
    questionRecords.map(r => ({
      题: r.questionId,
      通道: r.channel,
      轮数: r.rounds,
      结束: r.endReason,
      成功率: `${(r.successRate * 100).toFixed(0)}%`,
    })),
  );

  // 分通道对比打印
  // eslint-disable-next-line no-console
  console.log('%c[structSpike] 完成 · 分通道对比：', 'color:#227C4C;font-weight:600');
  for (const ch of channels) {
    const channelRounds = roundRecords.filter(r => r.channel === ch);
    if (channelRounds.length === 0) continue;

    const channelQuestions = questionRecords.filter(r => r.channel === ch);
    const metrics = calculateChannelMetrics(channelRounds, channelQuestions);
    printChannelMetrics(ch, metrics, questions.length);
  }
}

// ──────────────────────────────────────────────────────────────────
// 注册 + Auto-run
// ──────────────────────────────────────────────────────────────────

declare global {
  interface Window {
    /** 开发态 structSpike runner（BEV-319）；生产不注册。 */
    __runStructSpike?: (opts?: SpikeRunOpts) => Promise<void>;
  }
}

/** dev-only：把 runner 挂到 window，供控制台调用。生产不调用此函数（tree-shake）。 */
export function registerStructSpike(): void {
  if (typeof window === 'undefined') return;
  window.__runStructSpike = runStructSpike;
  // eslint-disable-next-line no-console
  console.log(
    '%c[structSpike] 已就绪：await window.__runStructSpike()',
    'color:#79818F',
  );

  // Auto-run：若环境变量启用
  // VITE_STRUCT_SPIKE_BOOK：指定书（否则自动挑第一本可检索的）
  // VITE_STRUCT_SPIKE_ONLY：单题探针（如 Q1，便于验证后再全量跑）
  if (import.meta.env.VITE_STRUCT_SPIKE === '1') {
    setTimeout(async () => {
      try {
        await runStructSpike({
          bookId: import.meta.env.VITE_STRUCT_SPIKE_BOOK || undefined,
          only: import.meta.env.VITE_STRUCT_SPIKE_ONLY || undefined,
          thinkingOff: import.meta.env.VITE_STRUCT_SPIKE_NOTHINK === '1',
          channels: import.meta.env.VITE_STRUCT_SPIKE_NOTHINK === '1' ? ['tool'] : undefined,
        });
      } catch (e) {
        console.error('[structSpike] auto-run 失败:', e);
      }
    }, 15_000); // 延迟 15 秒启动
  }
}
