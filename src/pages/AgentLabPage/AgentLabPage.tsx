/**
 * AgentLabPage/AgentLabPage.tsx — 【dev-only】Skill Lab：两个 skill 的编辑台 + 试跑台
 *
 * 这里没有任何平行实现：循环、护栏、工具执行、出口软校验、收尾链全是 `src/services/agentV2/`
 * 下的生产模块（装配见 labRuntime.ts），本页只负责收集面板输入、把驱动器事件渲成时间线、
 * 导出 trace。与生产的差异只有三处，且都写在页面上：登记簿走内存桩、写大纲走演练桩、
 * 对话是合成的（消息归属不验真）。
 *
 * 「生产口径」总开关（默认开）管的是 thinking 与 limits：开着时这两项锁死在生产值上，
 * Lab 里问出来的东西逐字等于用户在生产里问出来的东西；关掉才是实验台，此时答案区顶部
 * 逐项列出偏离，防止拿着一份改过参数的结果当生产表现汇报。
 *
 * skill 文本的编辑默认是**试穿式**的（见 SkillEditorPanel）：只影响本次试跑；存成预设并
 * 【应用】后才覆盖实际链路，定稿仍靠把文本写回 `src/services/prompts/skills/`。
 *
 * 写作 tab 单独一块（ArticleWritingPanel）：它不跑 agent 循环，直接跑生产写作执行器，
 * 顶部那几个 agent 参数与它无关；主题选择与大纲骨架两 tab 共用本页这一份状态。
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getAllBooks } from '@/services/bookService';
import { getBookIndexStates, type BookIndexState } from '@/services/bookAnalysisService';
import { listProjectRefs } from '@/services/projectService';
import type { Book } from '@/types/book';
import { isTauri } from '@/services/env';
import { hasDeepseekKey } from '@/services/llm/llmClient';
import { isWebSearchAvailable } from '@/services/webSearchService';
import {
  loadOutlineDigest,
  loadOutlineSkeleton,
  type OutlineDigest,
  type OutlineSkeleton,
  type OutlineSkeletonNode,
} from '@/services/canvas/outlineRead';
import { formatCurrentDateLine } from '@/services/agentV2/currentDate';
import type { AgentRunEvent, AgentRunResult } from '@/services/agentV2/agent/agentDriver';
import { buildAgentSystemPrompt } from '@/services/agentV2/agent/agentSystemPrompt';
import { buildAgentTools } from '@/services/agentV2/agent/tools';
import { DEFAULT_AGENT_LIMITS } from '@/services/agentV2/agent/limits';
import { AGENT_MODEL_STREAM_CONFIG } from '@/services/agentV2/agent/modelConfig';
import type { AgentBookRef } from '@/services/agentV2/agent/contextAssembly';
import type { AgentEvidence } from '@/services/agentV2/agent/types';
import type { FinalizeAgentAnswerOutcome } from '@/services/agentV2/answer/finalizeAgentAnswer';
import { isAbortError } from '@/services/llm/types';
import { OUTLINE_WORKFLOW_SECTION } from '@/services/prompts/skills/outlineExtraction';
import { cn } from '@/lib/utils';
import {
  LAB_PRODUCTION_PARITY,
  LAB_SAMPLE_MESSAGE_ID,
  buildLabExtractionPlan,
  runLabAgent,
} from './labRuntime';
import { ArticleWritingPanel } from './ArticleWritingPanel';
import { FinalAnswerPanel } from './FinalAnswerPanel';
import { SkillEditorPanel } from './SkillEditorPanel';
import { TimelinePanel } from './TimelinePanel';

const PARITY_STORAGE_KEY = 'agentLab.productionParity';

/** 本页的合成会话 id（登记簿是内存桩，这个 id 不落任何一张真表） */
const LAB_CONVERSATION_ID = 'agent-lab';

type SkillTab = 'extraction' | 'writing';

const SKILL_TABS: { value: SkillTab; label: string }[] = [
  { value: 'extraction', label: '提炼到画布' },
  { value: 'writing', label: '文章写作' },
];

/** 索引态 → 能否检索 + 置灰原因（口径同 resourceResolver 的 AVAILABILITY） */
const INDEX_STATE_REASON: Record<BookIndexState, string> = {
  ready: '',
  indexing: '索引构建中',
  none: '未建索引',
  no_key: '缺 embedding key',
};

function KeyBadge({ label, ok }: { label: string; ok: boolean | null }) {
  return (
    <span
      className={cn(
        'rounded px-1.5 py-0.5 text-[11px] font-medium',
        ok === null ? 'bg-muted text-muted-foreground' : ok ? 'bg-success/15 text-success' : 'bg-destructive/15 text-destructive',
      )}
    >
      {label} {ok === null ? '…' : ok ? '✓' : '✗'}
    </span>
  );
}

/** 生产口径下被锁死的控件旁边那行小字 */
function LockedNote({ children }: { children: ReactNode }) {
  return <span className="text-[11px] text-muted-foreground">{children}</span>;
}

/** 骨架里的节点总数（含各级子节点与待整理区）：概况那一行只报两个数，取数就地算 */
function countNodes(nodes: OutlineSkeletonNode[]): number {
  return nodes.reduce((sum, node) => sum + 1 + countNodes(node.children ?? []), 0);
}

export function AgentLabPage() {
  const [tab, setTab] = useState<SkillTab>('extraction');
  const [parityMode, setParityMode] = useState(
    () => localStorage.getItem(PARITY_STORAGE_KEY) !== '0',
  );
  const [books, setBooks] = useState<Book[]>([]);
  const [indexStates, setIndexStates] = useState<Map<string, BookIndexState>>(new Map());
  const [selectedBookIds, setSelectedBookIds] = useState<string[]>([]);
  const [thinking, setThinking] = useState<boolean>(AGENT_MODEL_STREAM_CONFIG.thinking);
  const [maxRounds, setMaxRounds] = useState(DEFAULT_AGENT_LIMITS.maxRounds);
  const [maxSearchCalls, setMaxSearchCalls] = useState(DEFAULT_AGENT_LIMITS.maxSearchCalls);
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [webAvailable, setWebAvailable] = useState<boolean | null>(null);

  // 提炼 skill：试穿式，只活在本次会话里（刷新即回生产版）
  const [skillText, setSkillText] = useState(OUTLINE_WORKFLOW_SECTION);
  const [topics, setTopics] = useState<Array<{ id: string; name: string }>>([]);
  const [topicId, setTopicId] = useState('');
  const [digest, setDigest] = useState<OutlineDigest | undefined>(undefined);
  const [skeleton, setSkeleton] = useState<OutlineSkeleton | undefined>(undefined);
  const [sample, setSample] = useState('');

  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [timeline, setTimeline] = useState<AgentRunEvent[]>([]);
  const [evidence, setEvidence] = useState<AgentEvidence[]>([]);
  const [finalAnswer, setFinalAnswer] = useState('');
  const [lastResult, setLastResult] = useState<AgentRunResult | null>(null);
  const [finalize, setFinalize] = useState<FinalizeAgentAnswerOutcome | null>(null);
  const [lastPrompt, setLastPrompt] = useState('');
  const [highlightedEvidenceId, setHighlightedEvidenceId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const tauri = isTauri();

  useEffect(() => {
    getAllBooks().then(async bs => {
      setBooks(bs);
      setIndexStates(await getBookIndexStates(bs.map(b => b.id)));
    });
    listProjectRefs().then(setTopics);
    hasDeepseekKey().then(setHasKey);
    isWebSearchAvailable().then(setWebAvailable);
  }, []);

  useEffect(() => {
    localStorage.setItem(PARITY_STORAGE_KEY, parityMode ? '1' : '0');
  }, [parityMode]);

  // 选中主题即现场读一次大纲（只读，与生产 outlineContextFor 同两个读函数）；
  // 读失败一律降级为缺省，不打断试跑——那正是生产的降级口径
  useEffect(() => {
    if (!topicId) {
      setDigest(undefined);
      setSkeleton(undefined);
      return;
    }
    let stale = false;
    void Promise.all([
      loadOutlineDigest(topicId).catch(() => undefined),
      loadOutlineSkeleton(topicId).catch(() => undefined),
    ]).then(([d, s]) => {
      if (stale) return;
      setDigest(d);
      setSkeleton(s);
    });
    return () => { stale = true; };
  }, [topicId]);

  // 生产口径下这两项锁死在生产值（唯一定义在 labRuntime.LAB_PRODUCTION_PARITY），不跟随面板遗留状态
  const effectiveThinking = parityMode ? LAB_PRODUCTION_PARITY.thinking : thinking;
  const effectiveLimits = useMemo(
    () => (parityMode
      ? LAB_PRODUCTION_PARITY.limits
      : { ...DEFAULT_AGENT_LIMITS, maxRounds, maxSearchCalls }),
    [parityMode, maxRounds, maxSearchCalls],
  );

  const availableIds = useMemo(
    () => new Set(books.filter(b => (indexStates.get(b.id) ?? 'none') === 'ready').map(b => b.id)),
    [books, indexStates],
  );
  // 书目形状对齐生产 booksFor：全库清单那一段是带作者的（listLibraryResources），
  // 不传作者会让 {{libraryContext}} 每一行都少一个作者括号，与生产逐字有差
  const selectedBooks = useMemo<AgentBookRef[]>(
    () => books
      .filter(b => selectedBookIds.includes(b.id) && availableIds.has(b.id))
      .map(b => ({ bookId: b.id, title: b.title, ...(b.author ? { author: b.author } : {}) })),
    [books, selectedBookIds, availableIds],
  );

  const topicName = topics.find(t => t.id === topicId)?.name ?? '';

  /** 本次提炼试跑的运行计划 */
  const planFor = (researchSessionId: string) => buildLabExtractionPlan({
    topicId,
    topicName,
    sample,
    books: selectedBooks,
    ...(digest ? { digest } : {}),
    ...(skeleton ? { skeleton } : {}),
    researchSessionId,
    conversationId: LAB_CONVERSATION_ID,
  });

  // 预览用的计划：与真正跑的那次同一条装配路径，只是样本可能还没填完
  const previewPlan = planFor('agent-lab:preview');
  const resolvedPreview = useMemo(() => buildAgentSystemPrompt(previewPlan.packet, {
    currentDateLine: formatCurrentDateLine(),
    softBookPreference: previewPlan.softBookPreference,
    outlineSection: skillText,
  }), [previewPlan, skillText]);
  const toolsPreview = useMemo(
    () => JSON.stringify(buildAgentTools(previewPlan.packet.policy), null, 2),
    [previewPlan],
  );

  /** 关掉生产口径后相对生产的偏离项，逐条列给用户看 */
  const deviations = useMemo(() => {
    if (parityMode) return [];
    const items: string[] = [];
    if (thinking !== AGENT_MODEL_STREAM_CONFIG.thinking) {
      items.push(`thinking=${thinking ? 'on' : 'off'}（生产 ${AGENT_MODEL_STREAM_CONFIG.thinking ? 'on' : 'off'}）`);
    }
    if (maxRounds !== DEFAULT_AGENT_LIMITS.maxRounds || maxSearchCalls !== DEFAULT_AGENT_LIMITS.maxSearchCalls) {
      items.push(`limits 已改（maxRounds=${maxRounds}、maxSearchCalls=${maxSearchCalls}）`);
    }
    return items;
  }, [parityMode, thinking, maxRounds, maxSearchCalls]);

  function toggleBook(bookId: string) {
    setSelectedBookIds(prev => (prev.includes(bookId) ? prev.filter(id => id !== bookId) : [...prev, bookId]));
  }

  async function run() {
    if (!topicId || !sample.trim() || running || !tauri) return;
    setRunning(true);
    setError('');
    setTimeline([]);
    setEvidence([]);
    setFinalAnswer('');
    setLastResult(null);
    setFinalize(null);
    setHighlightedEvidenceId(null);

    const controller = new AbortController();
    abortRef.current = controller;
    const plan = planFor(`agent-lab:${Date.now()}`);
    try {
      const output = await runLabAgent({
        plan,
        promptOutlineSection: skillText,
        // 演练模式：写大纲只跑校验与风险重算，一个字节都不落库
        outlineDryRun: { sessionMessageIds: [LAB_SAMPLE_MESSAGE_ID] },
        thinking: effectiveThinking,
        limits: effectiveLimits,
        // 提炼轮没有来源约束，收尾链的 contract 与装配那一份同源
        sourceConstraintMode: 'none',
        onEvent: event => setTimeline(prev => [...prev, event]),
        // 流式增量边到边上屏；终局以 result.answerText 覆盖，避免探测缓冲的边界差异
        onAnswerDelta: text => setFinalAnswer(prev => prev + text),
        onEvidence: setEvidence,
        signal: controller.signal,
      });
      setFinalAnswer(output.result.answerText);
      setEvidence(output.result.evidence);
      setLastResult(output.result);
      setFinalize(output.finalize ?? null);
      // 运行结束才快照：跑的是哪份 prompt 以驱动器实际收到的为准
      setLastPrompt(output.systemPrompt);
      if (output.result.kind === 'error') setError(output.result.message ?? '检索中断');
    } catch (e) {
      setError(isAbortError(e) ? '已停止（用户中止）' : String(e));
    } finally {
      abortRef.current = null;
      setRunning(false);
    }
  }

  function stop() {
    abortRef.current?.abort();
  }

  function exportTrace() {
    if (!lastResult) return;
    const data = {
      exportedAt: new Date().toISOString(),
      skill: 'outlineExtraction',
      parityMode,
      books: selectedBooks,
      topicId,
      topicName,
      sample,
      environment: previewPlan.packet.environment,
      limits: effectiveLimits,
      policy: previewPlan.packet.policy,
      thinking: effectiveThinking,
      deviations,
      skillText,
      skillDirty: skillText !== OUTLINE_WORKFLOW_SECTION,
      systemPrompt: lastPrompt,
      messages: lastResult.messages,
      timeline,
      evidence: lastResult.evidence,
      answerText: lastResult.answerText,
      exitCheck: lastResult.exitCheck,
      guardEvents: lastResult.guardEvents,
      promotion: finalize?.promotion ?? null,
      finalAnswer: finalize?.finalAnswer ?? null,
      usageTotal: lastResult.usageTotal,
      rounds: lastResult.rounds,
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `skill-lab-trace-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="h-full flex flex-col overflow-y-auto bg-background">
      {/* 顶部控制条 */}
      <div className="shrink-0 border-b border-border px-4 py-2.5 flex flex-wrap items-center gap-3">
        <h1 className="text-sm font-semibold shrink-0">Skill Lab</h1>
        <label
          className={cn(
            'text-xs flex items-center gap-1.5 rounded px-2 py-1',
            parityMode ? 'bg-success/15 text-success' : 'bg-warning/15 text-warning',
          )}
          title="开启时思考模式与 limits 锁在生产值上"
        >
          <input type="checkbox" checked={parityMode} onChange={e => setParityMode(e.target.checked)} />
          生产口径
        </label>
        <span
          className={cn(
            'rounded px-1.5 py-0.5 text-[11px] font-medium',
            tauri ? 'bg-success/15 text-success' : 'bg-destructive/15 text-destructive',
          )}
          title="读大纲与书内检索走本地 SQLite/向量库，浏览器里跑不起来"
        >
          运行环境：{tauri ? 'Tauri ✓' : '浏览器 ✗'}
        </span>
        <label className="text-xs flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={effectiveThinking}
            disabled={parityMode}
            onChange={e => setThinking(e.target.checked)}
          />
          思考模式
          {parityMode && <LockedNote>= 生产</LockedNote>}
        </label>
        <label className="text-xs flex items-center gap-1.5">
          maxRounds
          <input
            type="number"
            min={1}
            max={30}
            value={effectiveLimits.maxRounds}
            disabled={parityMode}
            onChange={e => setMaxRounds(Math.max(1, Number(e.target.value) || 1))}
            className="w-14 border rounded px-1.5 py-1 bg-background text-xs disabled:opacity-50"
          />
        </label>
        <label className="text-xs flex items-center gap-1.5">
          maxSearchCalls
          <input
            type="number"
            min={1}
            max={50}
            value={effectiveLimits.maxSearchCalls}
            disabled={parityMode}
            onChange={e => setMaxSearchCalls(Math.max(1, Number(e.target.value) || 1))}
            className="w-14 border rounded px-1.5 py-1 bg-background text-xs disabled:opacity-50"
          />
        </label>
        {parityMode && <LockedNote>limits = 生产默认</LockedNote>}
        <div className="flex items-center gap-1.5">
          <KeyBadge label="DeepSeek" ok={hasKey} />
          <KeyBadge label="联网搜索" ok={webAvailable} />
        </div>
        <button
          onClick={exportTrace}
          disabled={!lastResult}
          className="ml-auto text-xs px-3 py-1.5 rounded border border-border disabled:opacity-40 hover:bg-accent"
        >
          导出 Trace JSON
        </button>
      </div>

      {/* skill 切换 */}
      <div className="shrink-0 border-b border-border px-4 flex items-center gap-1">
        {SKILL_TABS.map(item => (
          <button
            key={item.value}
            onClick={() => setTab(item.value)}
            className={cn(
              'px-3 py-2 text-xs border-b-2 -mb-px',
              tab === item.value
                ? 'border-primary text-foreground font-medium'
                : 'border-transparent text-muted-foreground hover:text-foreground',
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      {tab === 'writing' ? (
        // 主题选择与骨架读取两 tab 共用（同一份状态、同一次加载）
        <ArticleWritingPanel
          topics={topics}
          topicId={topicId}
          onTopicChange={setTopicId}
          {...(skeleton ? { skeleton } : {})}
          tauri={tauri}
        />
      ) : (
        <>
          {/* 提炼 skill 文本 */}
          <SkillEditorPanel
            label={`提炼 skill（${'{{outlineWorkflow}}'} 注入；提炼轮才出完整这一段）`}
            skillId="outlineExtraction"
            placeholderName="src/services/prompts/skills/outlineExtraction.ts"
            text={skillText}
            productionText={OUTLINE_WORKFLOW_SECTION}
            onChange={setSkillText}
            onRestore={() => setSkillText(OUTLINE_WORKFLOW_SECTION)}
            resolvedPreview={resolvedPreview}
            toolsPreview={toolsPreview}
          />

          {/* 可检索的书：提炼轮里模型仍可能回书里取证，取值域就是这几本 */}
          <details className="shrink-0 border-b border-border">
            <summary className="cursor-pointer select-none px-4 py-2 text-xs font-medium text-muted-foreground hover:bg-accent">
              可检索的书（已选 {selectedBooks.length} 本）
            </summary>
            <div className="px-4 pb-4">
              <div className="flex flex-wrap gap-2">
                {books.length === 0 && <span className="text-xs text-muted-foreground">书架为空。</span>}
                {books.map(book => {
                  const state = indexStates.get(book.id) ?? 'none';
                  const reason = INDEX_STATE_REASON[state];
                  return (
                    <label
                      key={book.id}
                      title={reason || book.title}
                      className={cn(
                        'text-xs flex items-center gap-1.5 rounded border border-border px-2 py-1',
                        reason && 'opacity-40',
                      )}
                    >
                      <input
                        type="checkbox"
                        disabled={!!reason}
                        checked={selectedBookIds.includes(book.id)}
                        onChange={() => toggleBook(book.id)}
                      />
                      {book.title}
                      {reason && <span className="text-muted-foreground">（{reason}）</span>}
                    </label>
                  );
                })}
              </div>
            </div>
          </details>

          {/* 左右双栏：左试跑台 + 答案，右时间线 */}
          <div className="flex-1 min-h-[60vh] flex">
            <div className="w-1/2 min-w-0 border-r border-border flex flex-col">
              <div className="shrink-0 p-3 border-b border-border space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="text-xs flex items-center gap-1.5">
                    研究主题
                    <select
                      className="border rounded px-2 py-1 bg-background text-xs"
                      value={topicId}
                      onChange={e => setTopicId(e.target.value)}
                    >
                      <option value="">（选一个主题）</option>
                      {topics.map(topic => (
                        <option key={topic.id} value={topic.id}>{topic.name}</option>
                      ))}
                    </select>
                  </label>
                  <span className="text-[11px] text-muted-foreground">
                    {!topicId
                      ? '没选主题就没有大纲可写，两件大纲工具都不会下发。'
                      : skeleton
                        ? `当前大纲：${skeleton.chapters.length} 章 · `
                          + `${skeleton.chapters.reduce((n, c) => n + countNodes(c.nodes), 0) + countNodes(skeleton.inbox)} 个节点`
                          + ` · outlineVersion=${skeleton.outlineVersion}`
                        : '大纲读取中 / 读不到（本轮不预载骨架，模型改为自行 read_outline）。'}
                  </span>
                </div>
                <textarea
                  className="w-full border rounded px-3 py-2 bg-background text-sm resize-y"
                  rows={6}
                  placeholder="粘一段要提炼的对话（问答内容原样贴进来）…"
                  value={sample}
                  onChange={e => setSample(e.target.value)}
                />
                <div className="flex items-center gap-2">
                  <button
                    onClick={run}
                    disabled={running || !topicId || !sample.trim() || !tauri}
                    className="px-4 py-1.5 rounded bg-primary text-primary-foreground text-sm disabled:opacity-50"
                  >
                    {running ? '试跑中…' : '试跑'}
                  </button>
                  {running && (
                    <button
                      onClick={stop}
                      className="px-3 py-1.5 rounded border border-border text-sm hover:bg-accent"
                    >
                      停止
                    </button>
                  )}
                  {running && <span className="text-xs text-muted-foreground">模型正在决策中，右栏实时追加</span>}
                  {!tauri && (
                    <span className="text-xs text-destructive">当前是浏览器环境，读大纲依赖本地库，无法运行。</span>
                  )}
                </div>
              </div>
              <div className="flex-1 min-h-0 overflow-auto p-3 space-y-3">
                {/* 常驻横幅：这一页永远不写画布，看到「已更新大纲」的回执也一样 */}
                <div className="rounded border border-warning/40 bg-warning/10 p-2.5 text-[11px] text-warning space-y-0.5">
                  <div className="font-medium">演练模式：变更未写入画布。</div>
                  <div>
                    提交变更计划只跑校验与风险重算两步，不落库、不执行——模型收到的回执与生产同形状
                    （里面的「已更新大纲」是给它看的措辞，不是事实）。
                  </div>
                  <div>对话样本是合成的，消息归属未验真（生产会按本会话消息 id 全集整批驳回）。</div>
                </div>
                {deviations.length > 0 && (
                  <div className="rounded border border-warning/40 bg-warning/10 p-2.5 text-[11px] text-warning space-y-0.5">
                    <div className="font-medium">已关闭生产口径，本次结果不代表生产表现：</div>
                    <ul className="list-disc pl-4">
                      {deviations.map(item => <li key={item}>{item}</li>)}
                    </ul>
                  </div>
                )}
                {error && <div className="text-sm text-destructive whitespace-pre-wrap">{error}</div>}
                {finalAnswer || finalize ? (
                  <FinalAnswerPanel
                    answerText={finalAnswer}
                    evidence={evidence}
                    {...(finalize ? { finalize } : {})}
                    {...(lastResult ? { exitCheck: lastResult.exitCheck } : {})}
                    onCiteClick={alias => setHighlightedEvidenceId(alias)}
                  />
                ) : (
                  !running && <div className="text-sm text-muted-foreground">最终答案会显示在这里。</div>
                )}
              </div>
            </div>

            {/* 右栏：时间线，可观测性主体 */}
            <div className="w-1/2 min-w-0 overflow-auto">
              <TimelinePanel timeline={timeline} evidence={evidence} highlightedEvidenceId={highlightedEvidenceId} />
            </div>
          </div>
        </>
      )}
    </div>
  );
}
