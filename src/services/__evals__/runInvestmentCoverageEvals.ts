import { sendMessage, type BookContext, type Citation, type CitationCandidate } from '../aiChatService';
import { sendMessageV2 } from '../agentV2/appEntry';
import type { WebCitation } from '../citationLocator';
import type { EvidenceEntry } from '../aiChatLedger';
import { getAllBooks, getAllTopics } from '../bookService';
import { getKeychainKey } from '../apiKeyStore';
import { TASK_MODELS } from '../llm/models';
import type { InvestmentCoverageQuestion } from './investmentCoverageEvalSet';
import { judgeInvestmentAnswer, type InvestmentJudgeResult } from './investmentCoverageJudge';
import { resetInvestmentCoverageSink, writeInvestmentCoverageRun } from './investmentCoverageFileSink';
import {
  createInvestmentTraceCollector,
  type InvestmentTraceMetrics,
} from './investmentCoverageTrace';
import {
  INVESTMENT_EVAL_ISOLATION,
  runSequentiallyWithoutStopping,
  summarizeInvestmentCoverage,
} from './investmentCoverageMetrics';
import { getEvalRunStatus, patchEvalRunRow, updateEvalRunStatus } from './evalRunStatus';
import { resolveActiveQuestionSet } from './investmentQuestionOverride';

export type InvestmentAgentVersion = 'legacy' | 'v2';

export interface InvestmentCoverageRunOpts {
  only?: string;
  skipJudge?: boolean;
  agent?: InvestmentAgentVersion;
}

export interface InvestmentCoverageQuestionResult {
  id: string;
  testPoint: string;
  question: string;
  gradingFocus: string;
  status: 'ok' | 'skipped' | 'answer_error' | 'judge_error';
  answer: string;
  elapsedMs: number;
  phaseElapsedMs: InvestmentTraceMetrics['phaseElapsedMs'];
  toolCalls: number;
  researchRounds: number;
  sourceCount: number;
  tokenUsage: InvestmentTraceMetrics['tokenUsage'];
  exitStatus: 'completed' | 'partial' | 'blocked' | 'error' | 'skipped';
  exitReason: string;
  traceEventCount: number;
  evidence: EvidenceEntry[];
  score?: InvestmentJudgeResult;
  error?: string;
}

export interface InvestmentCoverageRunFile {
  meta: {
    topicName: string;
    runId: string;
    startedAt: string;
    finishedAt?: string;
    codeVersion: string;
    agentVersion: InvestmentAgentVersion;
    models: {
      probe: string;
      research: string;
      answer: string;
      review: string;
      judge: string;
    };
    promptVersion: string;
    protocolVersion: string;
    thinking: {
      probe: boolean;
      research: boolean;
      answer: boolean;
      review: boolean;
    };
    isolation: {
      history: 'empty';
      persistentLedger: false;
      userSessionWrites: false;
    };
    requestedQuestions: number;
    completedQuestions: number;
    reportPath?: string;
  };
  results: InvestmentCoverageQuestionResult[];
  summary?: ReturnType<typeof summarizeInvestmentCoverage>;
}

declare global {
  interface Window {
    __runInvestmentCoverageEvals?: (
      opts?: InvestmentCoverageRunOpts,
    ) => Promise<InvestmentCoverageQuestionResult[]>;
  }
}

interface TopicContext {
  books: Awaited<ReturnType<typeof getAllBooks>>;
  base: BookContext;
}

async function resolveTopicContext(topicName: string): Promise<TopicContext> {
  const [topics, allBooks] = await Promise.all([getAllTopics(), getAllBooks()]);
  const topic = topics.find(item => item.name === topicName);
  if (!topic) throw new Error(`未找到主题“${topicName}”`);

  const books = allBooks.filter(book => book.topicId === topic.id);
  // 单本主题也算合法（不再要求 ≥2 本）；只拦 0 本——否则下面 books[0] 为 undefined。
  if (books.length < 1) throw new Error(`主题“${topicName}”下没有入库的书`);
  const first = books[0];
  return {
    books,
    base: {
      bookId: first.id,
      title: first.title,
      author: first.author || '',
      currentChapter: '',
      scope: {
        topicName: topic.name,
        // BEV-368：evals 走内容库「主题」而非研究项目，无真实 projectId，借用 topic.id 占位——
        // 仅供本地 evals 跑通用，不接生产会话键归并逻辑。
        projectId: topic.id,
        books: books.map(book => ({
          id: book.id,
          title: book.title,
          author: book.author || '',
        })),
        focusBookId: null,
      },
    },
  };
}

function contextForQuestion(topic: TopicContext, question: InvestmentCoverageQuestion): BookContext {
  const focus = question.focusTitle
    ? topic.books.find(book => book.title === question.focusTitle)
    : undefined;
  if (question.focusTitle && !focus) {
    throw new Error(`题目 ${question.id} 所需书籍不存在：${question.focusTitle}`);
  }
  const anchor = focus ?? topic.books[0];
  return {
    ...topic.base,
    bookId: anchor.id,
    title: anchor.title,
    author: anchor.author || '',
    scope: {
      ...topic.base.scope!,
      focusBookId: focus?.id ?? null,
    },
  };
}

/**
 * BEV-360 修复：V2 只交付 onCitations(Citation[], WebCitation[])（appEntry.ts:337），
 * 从不调用 V1 的 onSources/onLedger——之前这里没接 onCitations，导致 v2 评测的 evidence/
 * sources 永远是初始化的空数组，citationValidity/Precision 因此恒为 0（judge 拿不到任何
 * 证据去核对回答里的引用角标）。
 *
 * Citation.no / WebCitation.id 都是「按 FinalAnswer.evidence 顺序」派发的 1-based 位置号
 * （appEntry.ts buildV1Citations：`const no = index + 1`），与正文角标 [C n] 的编号同源
 * （renderAnswerV2.ts aliasToDisplayNumber），故按 no/id 直接写回对应位置即可无损还原成
 * 一个按位置排列的 EvidenceEntry[]，供 investmentCoverageJudge.ts 的 [C n] 解析分支使用。
 */
function evidenceFromV2Citations(citations: Citation[], webCitations: WebCitation[]): EvidenceEntry[] {
  const merged: EvidenceEntry[] = [];
  for (const c of citations) {
    merged[c.no - 1] = {
      id: c.no,
      quote: c.quote,
      source: 'book',
      sourceIndex: c.chunkIndex,
      chunkId: '',
      bookId: c.bookId,
      bookTitle: c.bookTitle,
      cfiStart: c.jumpCfi,
      cfiEnd: '',
      supports: [],
    };
  }
  for (const w of webCitations) {
    merged[w.id - 1] = {
      id: w.id,
      quote: w.quote,
      source: 'web',
      sourceIndex: 0,
      chunkId: '',
      cfiStart: '',
      cfiEnd: '',
      web: { url: w.url, pageTitle: w.pageTitle, publishedAt: w.publishedAt, fetchedAt: w.fetchedAt },
      supports: [],
    };
  }
  return merged;
}

async function runQuestion(
  runId: string,
  agentVersion: InvestmentAgentVersion,
  topic: TopicContext,
  question: InvestmentCoverageQuestion,
  webAvailable: boolean,
  skipJudge: boolean,
): Promise<InvestmentCoverageQuestionResult> {
  const testPoint = [
    question.sourceMode,
    question.operation,
    question.trap ?? '正常',
  ].join('·');

  if (question.needsWeb && !webAvailable) {
    return {
      id: question.id,
      testPoint,
      question: question.question,
      gradingFocus: question.gradingFocus,
      status: 'skipped',
      answer: '',
      elapsedMs: 0,
      phaseElapsedMs: { probe: 0, research: 0, answer: 0, review: 0 },
      toolCalls: 0,
      researchRounds: 0,
      sourceCount: 0,
      tokenUsage: { prompt: 0, completion: 0, total: 0 },
      exitStatus: 'skipped',
      exitReason: '未配置 Tavily 或博查 API Key',
      traceEventCount: 0,
      evidence: [],
      error: '未配置 Tavily 或博查 API Key',
    };
  }

  const started = performance.now();
  let answer = '';
  let error: string | undefined;
  let toolCalls = 0;
  let sources: CitationCandidate[] = [];
  let evidence: EvidenceEntry[] = [];
  const traceCollector = createInvestmentTraceCollector(runId, question.id, agentVersion);
  traceCollector.start();

  let traceMetrics: InvestmentTraceMetrics;
  try {
    const callbacks = {
      onToolCall: () => { toolCalls++; },
      onToken: () => {},
      onDone: (full: string) => { answer = full; },
      onError: (err: Error) => { error = err.message; },
      onSources: (value: CitationCandidate[]) => { sources = value; },
      onLedger: (value: EvidenceEntry[]) => { evidence = value; },
      // v1 从不调用这个回调（它走 onSources/onLedger）；v2 只调用这个（appEntry.ts:337），
      // 两条路径互斥，写在同一个 callbacks 对象里互不干扰。
      onCitations: (citations: Citation[], webCitations: WebCitation[]) => {
        evidence = evidenceFromV2Citations(citations, webCitations);
      },
    };
    if (agentVersion === 'v2') {
      // BEV-366：V2 走同一 Runner 同一口径。persistTurns: false 隔离用户会话记忆，
      // 与 V1 的 persistLedger: false 同责——评测不读写用户真实数据。
      await sendMessageV2(contextForQuestion(topic, question), [], question.question, callbacks, {
        persistTurns: false,
        decisionMode: 'cancel',
      });
    } else {
      await sendMessage(contextForQuestion(topic, question), [], question.question, callbacks, {
        // 评测必须隔离用户真实会话账本；不读取、不写入 chat_evidence。
        persistLedger: false,
      });
    }
  } catch (runError) {
    error = runError instanceof Error ? runError.message : String(runError);
  } finally {
    traceMetrics = traceCollector.stop();
  }

  const base: InvestmentCoverageQuestionResult = {
    id: question.id,
    testPoint,
    question: question.question,
    gradingFocus: question.gradingFocus,
    status: error || !answer.trim() ? 'answer_error' : 'ok',
    answer,
    elapsedMs: Math.round(performance.now() - started),
    phaseElapsedMs: traceMetrics.phaseElapsedMs,
    toolCalls: Math.max(toolCalls, traceMetrics.toolCalls),
    researchRounds: traceMetrics.researchRounds,
    sourceCount: new Set([
      ...sources.map(source => source.bookTitle || source.chunkId),
      ...evidence.map(item => item.web?.url || item.bookTitle || item.chunkId),
    ].filter(Boolean)).size,
    tokenUsage: traceMetrics.tokenUsage,
    exitStatus: error || !answer.trim()
      ? 'error'
      : traceMetrics.sufficiencyLevel === 'none'
        ? 'blocked'
        : traceMetrics.sufficiencyLevel === 'partial'
          ? 'partial'
          : 'completed',
    exitReason: error || traceMetrics.exitReason || '回答链路正常结束',
    traceEventCount: traceMetrics.traceEventCount,
    evidence,
    ...(error ? { error } : {}),
  };
  if (base.status !== 'ok' || skipJudge) return base;

  try {
    base.score = await judgeInvestmentAnswer(question, answer, evidence, sources);
    return base;
  } catch (judgeError) {
    return {
      ...base,
      status: 'judge_error',
      error: judgeError instanceof Error ? judgeError.message : String(judgeError),
    };
  }
}

// 题间停止：置位后当前题跑完即不再开下一题（不打断题中）。每次 run 开始时复位。
let stopRequested = false;

/**
 * 真实代码版本：命令行跑批经 VITE_EVAL_CODE_VERSION 注入；应用内触发（面板/平台指令）
 * 时该变量为空，从 preview_git_state 取 HEAD sha（dirty 时带后缀），都取不到才落 unknown。
 */
async function resolveCodeVersion(): Promise<string> {
  const injected = import.meta.env.VITE_EVAL_CODE_VERSION;
  if (injected) return injected;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const git = await invoke<{ headSha: string; dirty: boolean }>('preview_git_state');
    if (git?.headSha) return git.headSha.slice(0, 12) + (git.dirty ? '-dirty' : '');
  } catch {
    // 非 Tauri 环境（单测等）
  }
  return 'unknown';
}

export function requestEvalStop(): void {
  if (getEvalRunStatus().state === 'running') stopRequested = true;
}

export async function runInvestmentCoverageEvals(
  opts: InvestmentCoverageRunOpts = {},
): Promise<InvestmentCoverageQuestionResult[]> {
  // EvalPanel 与控制台可能并发触发；评测串行占模型额度，重入只会互相争抢并污染 trace 关联。
  if (getEvalRunStatus().state === 'running') {
    throw new Error('已有评测在运行中，请等当前批次结束');
  }
  stopRequested = false;
  // 先占坑再做异步准备，堵住 resolveActiveQuestionSet 等待期间的二次触发。
  updateEvalRunStatus({ state: 'running', startedAt: new Date().toISOString(), rows: [] });
  try {
    return await runInvestmentCoverageEvalsInner(opts);
  } catch (error) {
    updateEvalRunStatus(prev => ({
      ...prev,
      state: 'error',
      finishedAt: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
    }));
    throw error;
  }
}

async function runInvestmentCoverageEvalsInner(
  opts: InvestmentCoverageRunOpts = {},
): Promise<InvestmentCoverageQuestionResult[]> {
  resetInvestmentCoverageSink();
  const runId = crypto.randomUUID();
  const startedAt = new Date().toISOString();
  const agentVersion = opts.agent ?? 'legacy';
  const activeSet = await resolveActiveQuestionSet();
  // 逗号分隔多题号（如 "Q08,Q11,Q14,Q15"），单题写法不变
  const onlyIds = opts.only
    ? new Set(opts.only.toUpperCase().split(',').map(s => s.trim()).filter(Boolean))
    : null;
  const questions = onlyIds
    ? activeSet.questions.filter(question => onlyIds.has(question.id))
    : activeSet.questions;
  if (questions.length === 0) throw new Error(`未知题号：${opts.only}`);
  if (onlyIds && questions.length !== onlyIds.size) {
    const known = new Set(questions.map(q => q.id));
    throw new Error(`未知题号：${[...onlyIds].filter(id => !known.has(id)).join(',')}`);
  }

  updateEvalRunStatus({
    state: 'running',
    runId,
    agent: agentVersion,
    questionSource: activeSet.source,
    startedAt,
    rows: questions.map(question => ({
      id: question.id,
      testPoint: [question.sourceMode, question.operation, question.trap ?? '正常'].join('·'),
      status: 'pending',
    })),
  });

  const topic = await resolveTopicContext(activeSet.topicName);
  const [tavilyKey, bochaKey] = await Promise.all([
    getKeychainKey('tavily').catch(() => null),
    getKeychainKey('bocha').catch(() => null),
  ]);
  const webAvailable = !!tavilyKey || !!bochaKey;
  const results: InvestmentCoverageQuestionResult[] = [];
  const runFile: InvestmentCoverageRunFile = {
    meta: {
      topicName: activeSet.topicName,
      runId,
      startedAt,
      codeVersion: await resolveCodeVersion(),
      agentVersion,
      models: agentVersion === 'v2'
        ? {
            probe: `${TASK_MODELS.probe.provider}/${TASK_MODELS.probe.model}`,
            research: `${TASK_MODELS.researcher.provider}/${TASK_MODELS.researcher.model}`,
            answer: `${TASK_MODELS.answerComposer.provider}/${TASK_MODELS.answerComposer.model}`,
            review: `${TASK_MODELS.answerReviewer.provider}/${TASK_MODELS.answerReviewer.model}`,
            judge: `${TASK_MODELS.research.provider}/${TASK_MODELS.research.model}`,
          }
        : {
            probe: `${TASK_MODELS.chat.provider}/${TASK_MODELS.chat.model}`,
            research: `${TASK_MODELS.research.provider}/${TASK_MODELS.research.model}`,
            answer: `${TASK_MODELS.chat.provider}/${TASK_MODELS.chat.model}`,
            review: `${TASK_MODELS.chat.provider}/${TASK_MODELS.chat.model}`,
            judge: `${TASK_MODELS.research.provider}/${TASK_MODELS.research.model}`,
          },
      promptVersion: 'legacy-current',
      protocolVersion: 'bev-365-v1',
      thinking: {
        probe: false,
        research: true,
        answer: false,
        review: false,
      },
      isolation: INVESTMENT_EVAL_ISOLATION,
      requestedQuestions: questions.length,
      completedQuestions: 0,
    },
    results,
  };

  console.log(`[Investment Coverage] 开始：${questions.length}题 · agent=${agentVersion} · runId=${runId}`);
  await runSequentiallyWithoutStopping<InvestmentCoverageQuestion, InvestmentCoverageQuestionResult>(
    questions,
    async question => {
      if (stopRequested) {
        patchEvalRunRow(question.id, { status: 'skipped', exitStatus: 'skipped' });
        return {
          id: question.id,
          testPoint: [question.sourceMode, question.operation, question.trap ?? '正常'].join('·'),
          question: question.question,
          gradingFocus: question.gradingFocus,
          status: 'skipped',
          answer: '',
          elapsedMs: 0,
          phaseElapsedMs: { probe: 0, research: 0, answer: 0, review: 0 },
          toolCalls: 0,
          researchRounds: 0,
          sourceCount: 0,
          tokenUsage: { prompt: 0, completion: 0, total: 0 },
          exitStatus: 'skipped',
          exitReason: '手动停止：题间中止',
          traceEventCount: 0,
          evidence: [],
        } satisfies InvestmentCoverageQuestionResult;
      }
      console.log(`[Investment Coverage] ${question.id} ${question.sourceMode}·${question.operation}`);
      patchEvalRunRow(question.id, { status: 'running', startedAt: new Date().toISOString() });
      return runQuestion(
        runId,
        agentVersion,
        topic,
        question,
        webAvailable,
        opts.skipJudge === true,
      );
    },
    (question, questionError) => {
      const message = questionError instanceof Error ? questionError.message : String(questionError);
      return {
        id: question.id,
        testPoint: [question.sourceMode, question.operation, question.trap ?? '正常'].join('·'),
        question: question.question,
        gradingFocus: question.gradingFocus,
        status: 'answer_error',
        answer: '',
        elapsedMs: 0,
        phaseElapsedMs: { probe: 0, research: 0, answer: 0, review: 0 },
        toolCalls: 0,
        researchRounds: 0,
        sourceCount: 0,
        tokenUsage: { prompt: 0, completion: 0, total: 0 },
        exitStatus: 'error',
        exitReason: message,
        traceEventCount: 0,
        evidence: [],
        error: message,
      };
    },
    async result => {
      results.push(result);
      runFile.meta.completedQuestions = results.length;
      runFile.summary = summarizeInvestmentCoverage(results);
      runFile.meta.reportPath = await writeInvestmentCoverageRun(runFile) ?? undefined;
      patchEvalRunRow(result.id, {
        status: result.status,
        score: result.score?.qualityScore,
        passed: result.score?.passed,
        elapsedMs: result.elapsedMs,
        exitStatus: result.exitStatus,
        error: result.error,
      });
      console.table([{
        题号: result.id,
        状态: result.status,
        得分: result.score?.qualityScore ?? '—',
        通过: result.score ? (result.score.passed ? '是' : '否') : '—',
        耗时秒: (result.elapsedMs / 1000).toFixed(1),
      }]);
    },
  );

  runFile.meta.finishedAt = new Date().toISOString();
  runFile.summary = summarizeInvestmentCoverage(results);
  runFile.meta.reportPath = await writeInvestmentCoverageRun(runFile) ?? runFile.meta.reportPath;
  console.log('[Investment Coverage] 完成', runFile.summary);
  if (runFile.meta.reportPath) console.log(`[Investment Coverage] 报告：${runFile.meta.reportPath}`);
  updateEvalRunStatus(prev => ({
    ...prev,
    state: 'done',
    finishedAt: runFile.meta.finishedAt,
    reportPath: runFile.meta.reportPath,
  }));
  return results;
}

export function registerInvestmentCoverageEvalRunner(): void {
  if (typeof window === 'undefined') return;
  window.__runInvestmentCoverageEvals = runInvestmentCoverageEvals;
  console.log('%c[Investment Coverage] 已就绪：await window.__runInvestmentCoverageEvals()', 'color:#79818F');

  if (import.meta.env.VITE_INVESTMENT_COVERAGE_EVALS === '1') {
    setTimeout(() => {
      void runInvestmentCoverageEvals({
        only: import.meta.env.VITE_EVAL_ONLY || undefined,
        skipJudge: import.meta.env.VITE_EVAL_SKIP_JUDGE === '1',
        agent: (import.meta.env.VITE_EVAL_AGENT || 'legacy') as InvestmentAgentVersion,
      }).catch(error => {
        console.error('[Investment Coverage] 自动运行失败:', error);
      });
    }, 15_000);
  }
}
