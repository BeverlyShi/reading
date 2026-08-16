/**
 * AgentLabPage/AgentLabPage.tsx — 【dev-only】Agent Lab：生产 agent 循环的观测壳
 *
 * 这里没有任何平行实现：循环、护栏、工具执行、出口软校验、收尾链全是 `src/services/agentV2/`
 * 下的生产模块（装配见 labRuntime.ts），本页只负责收集面板输入、把驱动器事件渲成时间线、
 * 导出 trace。与生产的唯一差异是登记簿走内存桩——实验台不往真 DB 写研究会话。
 *
 * 「生产口径」总开关（默认开）是这一页的立身之本：开着时每一个配置项都锁死在生产值上，
 * Lab 里问出来的东西**逐字**等于用户在生产里问出来的东西，测评结论才迁得回去；关掉才是
 * 实验台，此时答案区顶部逐项列出偏离，防止拿着一份改过 prompt 的结果当生产表现汇报。
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { getAllBooks } from '@/services/bookService';
import { getBookIndexStates, type BookIndexState } from '@/services/bookAnalysisService';
import type { Book } from '@/types/book';
import { isTauri } from '@/services/env';
import { hasDeepseekKey } from '@/services/llm/llmClient';
import { isWebSearchAvailable } from '@/services/webSearchService';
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
import type { SourceConstraint } from '@/services/agentV2/protocol';
import { cn } from '@/lib/utils';
import {
  LAB_PRODUCTION_PARITY,
  buildLabFocus,
  buildLabFreePlan,
  buildLabProductionPlan,
  runLabAgent,
  type LabFocusSelection,
} from './labRuntime';
import {
  DEFAULT_OUTLINE_SECTION,
  DEFAULT_PRESET_NAME,
  DEFAULT_SYSTEM_PROMPT_TEMPLATE,
  deletePreset,
  listPresets,
  productionTemplateHash,
  savePreset,
  type PromptPreset,
} from './systemPrompt';
import {
  clearActivePromptOverride,
  getActivePromptOverride,
  getLastRealRunPrompt,
  setActivePromptOverride,
  type LastRealRunPrompt,
} from '@/services/agentV2/agent/promptOverride';
import { FinalAnswerPanel } from './FinalAnswerPanel';
import { SystemPromptPanel } from './SystemPromptPanel';
import { TimelinePanel } from './TimelinePanel';

interface PromptSnapshot {
  finalText: string;
  template: string;
  presetLabel: string;
}

const PARITY_STORAGE_KEY = 'agentLab.productionParity';

/** Agent Lab 当前展示的三档来源约束。 */
const SOURCE_CONSTRAINT_MODES: { value: SourceConstraint['mode']; label: string }[] = [
  { value: 'none', label: 'none（无约束）' },
  { value: 'book_only', label: 'book_only（只读书）' },
  { value: 'web_required', label: 'web_required（必须联网）' },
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

export function AgentLabPage() {
  const [parityMode, setParityMode] = useState(
    () => localStorage.getItem(PARITY_STORAGE_KEY) !== '0',
  );
  const [books, setBooks] = useState<Book[]>([]);
  const [indexStates, setIndexStates] = useState<Map<string, BookIndexState>>(new Map());
  const [selectedBookIds, setSelectedBookIds] = useState<string[]>([]);
  const [sourceConstraintMode, setSourceConstraintMode] = useState<SourceConstraint['mode']>('none');
  const [envKind, setEnvKind] = useState<LabFocusSelection['kind']>('bookshelf');
  const [focusBookId, setFocusBookId] = useState('');
  const [chapterName, setChapterName] = useState('');
  const [topicName, setTopicName] = useState('');
  const [openBookId, setOpenBookId] = useState('');
  const [lastQuestion, setLastQuestion] = useState('');
  const [lastAnswer, setLastAnswer] = useState('');
  const [thinking, setThinking] = useState<boolean>(AGENT_MODEL_STREAM_CONFIG.thinking);
  const [webAllowed, setWebAllowed] = useState(true);
  const [softBookPreference, setSoftBookPreference] = useState(false);
  const [maxRounds, setMaxRounds] = useState(DEFAULT_AGENT_LIMITS.maxRounds);
  const [maxSearchCalls, setMaxSearchCalls] = useState(DEFAULT_AGENT_LIMITS.maxSearchCalls);
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [webAvailable, setWebAvailable] = useState<boolean | null>(null);

  const [presets, setPresets] = useState<PromptPreset[]>(() => listPresets());
  const [presetName, setPresetName] = useState(DEFAULT_PRESET_NAME);
  const [promptTemplate, setPromptTemplate] = useState(DEFAULT_SYSTEM_PROMPT_TEMPLATE);
  const [outlineSection, setOutlineSection] = useState(DEFAULT_OUTLINE_SECTION);
  // 真实 app 的生效预设 / 最近一次真实运行：两者都存在 localStorage，本页只做读写与展示
  const [activePresetName, setActivePresetName] = useState<string | null>(
    () => getActivePromptOverride()?.presetName ?? null,
  );
  const [lastRealRun, setLastRealRun] = useState<LastRealRunPrompt | null>(() => getLastRealRunPrompt());

  const [question, setQuestion] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [timeline, setTimeline] = useState<AgentRunEvent[]>([]);
  const [evidence, setEvidence] = useState<AgentEvidence[]>([]);
  const [finalAnswer, setFinalAnswer] = useState('');
  const [lastResult, setLastResult] = useState<AgentRunResult | null>(null);
  const [finalize, setFinalize] = useState<FinalizeAgentAnswerOutcome | null>(null);
  const [lastPromptSnapshot, setLastPromptSnapshot] = useState<PromptSnapshot | null>(null);
  const [highlightedEvidenceId, setHighlightedEvidenceId] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const tauri = isTauri();

  useEffect(() => {
    getAllBooks().then(async bs => {
      setBooks(bs);
      setIndexStates(await getBookIndexStates(bs.map(b => b.id)));
    });
    hasDeepseekKey().then(setHasKey);
    isWebSearchAvailable().then(setWebAvailable);
  }, []);

  useEffect(() => {
    localStorage.setItem(PARITY_STORAGE_KEY, parityMode ? '1' : '0');
  }, [parityMode]);

  // 生产口径下 prompt 强制回到「默认」预设：跑的必须是生产模板本身
  useEffect(() => {
    if (!parityMode) return;
    setPresetName(DEFAULT_PRESET_NAME);
    setPromptTemplate(DEFAULT_SYSTEM_PROMPT_TEMPLATE);
    setOutlineSection(DEFAULT_OUTLINE_SECTION);
  }, [parityMode]);

  // 生产口径下这三项锁死在生产值（唯一定义在 labRuntime.LAB_PRODUCTION_PARITY），不跟随面板遗留状态
  const effectiveThinking = parityMode ? LAB_PRODUCTION_PARITY.thinking : thinking;
  const effectiveLimits = useMemo(
    () => (parityMode
      ? LAB_PRODUCTION_PARITY.limits
      : { ...DEFAULT_AGENT_LIMITS, maxRounds, maxSearchCalls }),
    [parityMode, maxRounds, maxSearchCalls],
  );
  const effectiveTemplate = parityMode ? LAB_PRODUCTION_PARITY.promptTemplate : promptTemplate;
  const effectiveOutlineSection = parityMode ? DEFAULT_OUTLINE_SECTION : outlineSection;
  // 自由模式没有来源约束下拉，收尾链的 contract 按「联网开关」反推回等价的 mode
  const effectiveSourceConstraintMode: SourceConstraint['mode'] = parityMode
    ? sourceConstraintMode
    : (webAllowed ? 'none' : 'book_only');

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

  const lastQaPair = useMemo(
    () => (lastQuestion.trim() && lastAnswer.trim()
      ? { question: lastQuestion, answer: lastAnswer }
      : undefined),
    [lastQuestion, lastAnswer],
  );

  /** 环境选择 → 生产同款冻结焦点；环境文案由 buildAgentRunPlan 内的 environmentFromFocus 派生 */
  const focus = useMemo(() => {
    if (envKind === 'reader') {
      const book = selectedBooks.find(b => b.bookId === focusBookId) ?? selectedBooks[0];
      return buildLabFocus({ kind: 'reader', ...(book ? { book } : {}), ...(chapterName.trim() ? { chapter: chapterName } : {}) });
    }
    if (envKind === 'workspace') {
      const openBook = selectedBooks.find(b => b.bookId === openBookId);
      return buildLabFocus({ kind: 'workspace', topicName, books: selectedBooks, ...(openBook ? { openBook } : {}) });
    }
    return buildLabFocus({ kind: 'bookshelf' });
  }, [envKind, focusBookId, chapterName, topicName, openBookId, selectedBooks]);

  /** 本次运行计划：生产口径走生产的 buildAgentRunPlan，自由模式才用面板直给的政策位 */
  const planFor = (researchSessionId: string) => (parityMode
    ? buildLabProductionPlan({
        question,
        books: selectedBooks,
        ...(focus ? { focus } : {}),
        ...(lastQaPair ? { lastQaPair } : {}),
        sourceConstraintMode,
        researchSessionId,
        conversationId: 'agent-lab',
      })
    : buildLabFreePlan({
        question,
        books: selectedBooks,
        ...(lastQaPair ? { lastQaPair } : {}),
        webAllowed,
        softBookPreference,
        researchSessionId,
        conversationId: 'agent-lab',
      }));

  // 预览用的计划：与真正跑的那次同一条装配路径，只是问题可能还没填完
  const previewPlan = planFor('agent-lab:preview');
  const resolvedPreview = useMemo(() => buildAgentSystemPrompt(previewPlan.packet, {
    currentDateLine: formatCurrentDateLine(),
    softBookPreference: previewPlan.softBookPreference,
    template: effectiveTemplate,
    outlineSection: effectiveOutlineSection,
  }), [previewPlan, effectiveTemplate, effectiveOutlineSection]);
  const toolsPreview = useMemo(
    () => JSON.stringify(buildAgentTools(previewPlan.packet.policy), null, 2),
    [previewPlan],
  );

  /** 自由模式下相对生产的偏离项，逐条列给用户看 */
  const deviations = useMemo(() => {
    if (parityMode) return [];
    const items: string[] = [];
    if (thinking !== AGENT_MODEL_STREAM_CONFIG.thinking) items.push(`thinking=${thinking ? 'on' : 'off'}（生产 ${AGENT_MODEL_STREAM_CONFIG.thinking ? 'on' : 'off'}）`);
    if (promptTemplate !== DEFAULT_SYSTEM_PROMPT_TEMPLATE) items.push(`自定义 system prompt（预设「${presetName}」）`);
    if (outlineSection !== DEFAULT_OUTLINE_SECTION) items.push(`自定义提炼纪律段（预设「${presetName}」）`);
    if (maxRounds !== DEFAULT_AGENT_LIMITS.maxRounds || maxSearchCalls !== DEFAULT_AGENT_LIMITS.maxSearchCalls) {
      items.push(`limits 已改（maxRounds=${maxRounds}、maxSearchCalls=${maxSearchCalls}）`);
    }
    if (softBookPreference) items.push('softBookPreference=true（生产恒 false，范围判断已内化）');
    items.push(`webAllowed=${webAllowed} 由开关直给，未经 buildAgentRunPlan 派生`);
    items.push('环境线索按单书阅读器伪造（生产由冻结焦点经 environmentFromFocus 派生）');
    return items;
  }, [parityMode, thinking, promptTemplate, outlineSection, presetName, maxRounds, maxSearchCalls, softBookPreference, webAllowed]);

  const selectedPreset = presets.find(p => p.name === presetName);
  const selectedPresetTemplate = selectedPreset?.template ?? DEFAULT_SYSTEM_PROMPT_TEMPLATE;
  // 预设不存纪律段 = 用生产那一段（旧数据同理），所以缺省一律回落到生产常量
  const selectedPresetSection = selectedPreset?.outlineSection ?? DEFAULT_OUTLINE_SECTION;
  const promptDirty = promptTemplate !== selectedPresetTemplate || outlineSection !== selectedPresetSection;

  function toggleBook(bookId: string) {
    setSelectedBookIds(prev => (prev.includes(bookId) ? prev.filter(id => id !== bookId) : [...prev, bookId]));
  }

  function handleSelectPreset(name: string) {
    setPresetName(name);
    const preset = presets.find(p => p.name === name);
    setPromptTemplate(preset?.template ?? DEFAULT_SYSTEM_PROMPT_TEMPLATE);
    setOutlineSection(preset?.outlineSection ?? DEFAULT_OUTLINE_SECTION);
  }

  function handleRestorePrompt() {
    setPromptTemplate(selectedPresetTemplate);
    setOutlineSection(selectedPresetSection);
  }

  /** 把编辑区里这一份交给真实 app 的下一次运行（Lab 沙盒跑什么与它无关） */
  function handleActivatePrompt() {
    setActivePromptOverride({
      // 未保存修改照实标出来：画布横幅上写着的名字必须对得上真正生效的内容
      presetName: promptDirty ? `${presetName}（未保存修改）` : presetName,
      template: promptTemplate,
      outlineSection,
      baseTemplateHash: productionTemplateHash(),
    });
    setActivePresetName(getActivePromptOverride()?.presetName ?? null);
  }

  function handleDeactivatePrompt() {
    clearActivePromptOverride();
    setActivePresetName(null);
  }

  function handleSaveAsPreset() {
    const input = window.prompt('预设名称', presetName === DEFAULT_PRESET_NAME ? '' : presetName);
    if (!input) return;
    const name = input.trim();
    if (!name) return;
    if (name === DEFAULT_PRESET_NAME) {
      window.alert('「默认」预设不可覆盖，请换个名字。');
      return;
    }
    const exists = presets.some(p => p.name === name);
    if (exists && !window.confirm(`预设「${name}」已存在，是否覆盖？`)) return;
    savePreset(name, promptTemplate, outlineSection);
    setPresets(listPresets());
    setPresetName(name);
  }

  function handleDeletePreset() {
    if (presetName === DEFAULT_PRESET_NAME) return;
    if (!window.confirm(`确定删除预设「${presetName}」？`)) return;
    deletePreset(presetName);
    setPresets(listPresets());
    setPresetName(DEFAULT_PRESET_NAME);
    setPromptTemplate(DEFAULT_SYSTEM_PROMPT_TEMPLATE);
    setOutlineSection(DEFAULT_OUTLINE_SECTION);
  }

  async function run() {
    if (!question.trim() || running || !tauri) return;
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
        promptTemplate: effectiveTemplate,
        promptOutlineSection: effectiveOutlineSection,
        thinking: effectiveThinking,
        limits: effectiveLimits,
        sourceConstraintMode: effectiveSourceConstraintMode,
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
      setLastPromptSnapshot({
        finalText: output.systemPrompt,
        template: effectiveTemplate,
        presetLabel: parityMode ? '默认（生产口径）' : (promptDirty ? '未保存修改' : presetName),
      });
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
      parityMode,
      books: selectedBooks,
      question,
      sourceConstraintMode: effectiveSourceConstraintMode,
      focus: parityMode ? (focus ?? null) : null,
      environment: previewPlan.packet.environment,
      lastQaPair: lastQaPair ?? null,
      limits: effectiveLimits,
      policy: { webAllowed: previewPlan.packet.policy.webAllowed, softBookPreference: previewPlan.softBookPreference },
      thinking: effectiveThinking,
      deviations,
      systemPrompt: {
        finalText: lastPromptSnapshot?.finalText ?? '',
        template: lastPromptSnapshot?.template ?? '',
        preset: lastPromptSnapshot?.presetLabel ?? '',
      },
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
    a.download = `agent-lab-trace-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="h-full flex flex-col overflow-y-auto bg-background">
      {/* 顶部控制条 */}
      <div className="shrink-0 border-b border-border px-4 py-2.5 flex flex-wrap items-center gap-3">
        <h1 className="text-sm font-semibold shrink-0">Agent Lab</h1>
        <label
          className={cn(
            'text-xs flex items-center gap-1.5 rounded px-2 py-1',
            parityMode ? 'bg-success/15 text-success' : 'bg-warning/15 text-warning',
          )}
          title="开启时全部配置锁在生产值上：Lab 与生产同题的请求逐字相同"
        >
          <input type="checkbox" checked={parityMode} onChange={e => setParityMode(e.target.checked)} />
          生产口径
        </label>
        <span
          className={cn(
            'rounded px-1.5 py-0.5 text-[11px] font-medium',
            tauri ? 'bg-success/15 text-success' : 'bg-destructive/15 text-destructive',
          )}
          title="书内检索走本地 SQLite/向量库，浏览器里跑不起来"
        >
          运行环境：{tauri ? 'Tauri ✓' : '浏览器 ✗'}
        </span>
        <label className="text-xs flex items-center gap-1.5">
          来源约束
          <select
            className="border rounded px-2 py-1 bg-background text-xs disabled:opacity-50"
            value={sourceConstraintMode}
            disabled={!parityMode}
            onChange={e => setSourceConstraintMode(e.target.value as SourceConstraint['mode'])}
          >
            {SOURCE_CONSTRAINT_MODES.map(m => (
              <option key={m.value} value={m.value}>{m.label}</option>
            ))}
          </select>
        </label>
        <label
          className="text-xs flex items-center gap-1.5"
          title="生产的三个入口：选择结果构造成 appEntry.focusFor 同款焦点，环境线索由生产的 environmentFromFocus 派生"
        >
          入口环境
          <select
            className="border rounded px-2 py-1 bg-background text-xs disabled:opacity-50"
            value={envKind}
            disabled={!parityMode}
            onChange={e => setEnvKind(e.target.value as LabFocusSelection['kind'])}
          >
            <option value="bookshelf">书架页</option>
            <option value="reader">正在读</option>
            <option value="workspace">主题画布</option>
          </select>
        </label>
        {parityMode && envKind === 'reader' && (
          <>
            <label className="text-xs flex items-center gap-1.5">
              焦点书
              <select
                className="border rounded px-2 py-1 bg-background text-xs"
                value={focusBookId}
                onChange={e => setFocusBookId(e.target.value)}
              >
                <option value="">（选中书里的第一本）</option>
                {selectedBooks.map(b => (
                  <option key={b.bookId} value={b.bookId}>{b.title}</option>
                ))}
              </select>
            </label>
            <label className="text-xs flex items-center gap-1.5">
              章节
              <input
                value={chapterName}
                placeholder="可选"
                onChange={e => setChapterName(e.target.value)}
                className="w-28 border rounded px-1.5 py-1 bg-background text-xs"
              />
            </label>
          </>
        )}
        {parityMode && envKind === 'workspace' && (
          <>
            <label className="text-xs flex items-center gap-1.5">
              主题名
              <input
                value={topicName}
                placeholder="必填，否则退回书架页"
                onChange={e => setTopicName(e.target.value)}
                className="w-32 border rounded px-1.5 py-1 bg-background text-xs"
              />
            </label>
            <label className="text-xs flex items-center gap-1.5">
              正打开
              <select
                className="border rounded px-2 py-1 bg-background text-xs"
                value={openBookId}
                onChange={e => setOpenBookId(e.target.value)}
              >
                <option value="">（无）</option>
                {selectedBooks.map(b => (
                  <option key={b.bookId} value={b.bookId}>{b.title}</option>
                ))}
              </select>
            </label>
          </>
        )}
        {parityMode ? (
          <LockedNote>
            派生：webAllowed={String(previewPlan.packet.policy.webAllowed)} · softBookPreference=false（范围判断已内化）
            · environment={previewPlan.packet.environment.kind}
          </LockedNote>
        ) : (
          <>
            <label className="text-xs flex items-center gap-1.5" title="关掉即模拟用户显式 book_only：联网工具不进工具列表">
              <input type="checkbox" checked={webAllowed} onChange={e => setWebAllowed(e.target.checked)} />
              允许联网
            </label>
            <label className="text-xs flex items-center gap-1.5" title="生产恒 false，只在自由模式做对照测评">
              <input
                type="checkbox"
                checked={softBookPreference}
                onChange={e => setSoftBookPreference(e.target.checked)}
              />
              优先书内
            </label>
          </>
        )}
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

      {/* 书选择（多选，只有 available 的书能选）+ 上一轮问答对 */}
      <details className="shrink-0 border-b border-border">
        <summary className="cursor-pointer select-none px-4 py-2 text-xs font-medium text-muted-foreground hover:bg-accent">
          可检索的书（已选 {selectedBooks.length} 本）· 上一轮问答对{lastQaPair ? '（已填）' : '（首轮）'}
        </summary>
        <div className="px-4 pb-4 space-y-3">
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
          <div className="flex gap-2">
            <label className="flex-1 text-xs space-y-1">
              上一轮问题
              <textarea
                className="w-full border rounded px-2 py-1.5 bg-background text-xs resize-y"
                rows={2}
                value={lastQuestion}
                onChange={e => setLastQuestion(e.target.value)}
              />
            </label>
            <label className="flex-1 text-xs space-y-1">
              上一轮答案
              <textarea
                className="w-full border rounded px-2 py-1.5 bg-background text-xs resize-y"
                rows={2}
                value={lastAnswer}
                onChange={e => setLastAnswer(e.target.value)}
              />
            </label>
          </div>
          <div className="text-[11px] text-muted-foreground">
            两侧都填才注入（任一为空即视为首轮）；生产口径：问题截断 400 字、答案截断 1200 字（组装层按码点截）。
          </div>
        </div>
      </details>

      {/* System Prompt 可编辑面板（默认折叠）：编辑的就是生产模板 */}
      <SystemPromptPanel
        resolvedPreview={resolvedPreview}
        toolsPreview={toolsPreview}
        template={effectiveTemplate}
        onTemplateChange={setPromptTemplate}
        outlineSection={effectiveOutlineSection}
        onOutlineSectionChange={setOutlineSection}
        presetName={presetName}
        presets={presets}
        isDirty={promptDirty}
        locked={parityMode}
        activePresetName={activePresetName}
        lastRealRun={lastRealRun}
        onSelectPreset={handleSelectPreset}
        onRestore={handleRestorePrompt}
        onSaveAs={handleSaveAsPreset}
        onDelete={handleDeletePreset}
        onActivate={handleActivatePrompt}
        onDeactivate={handleDeactivatePrompt}
        onRefreshLastRun={() => setLastRealRun(getLastRealRunPrompt())}
      />

      {/* 左右双栏 */}
      <div className="flex-1 min-h-[60vh] flex">
        {/* 左栏：用户视角 */}
        <div className="w-1/2 min-w-0 border-r border-border flex flex-col">
          <div className="shrink-0 p-3 border-b border-border space-y-2">
            <textarea
              className="w-full border rounded px-3 py-2 bg-background text-sm resize-none"
              rows={3}
              placeholder="问一个和这本书相关、或需要联网核实的问题…"
              value={question}
              onChange={e => setQuestion(e.target.value)}
            />
            <div className="flex items-center gap-2">
              <button
                onClick={run}
                disabled={running || !question.trim() || !tauri}
                className="px-4 py-1.5 rounded bg-primary text-primary-foreground text-sm disabled:opacity-50"
              >
                {running ? '运行中…' : '发送'}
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
                <span className="text-xs text-destructive">当前是浏览器环境，书内检索依赖本地库，无法运行。</span>
              )}
            </div>
          </div>
          <div className="flex-1 min-h-0 overflow-auto p-3 space-y-3">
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
    </div>
  );
}
