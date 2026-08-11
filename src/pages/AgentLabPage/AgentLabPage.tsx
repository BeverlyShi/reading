/**
 * AgentLabPage/AgentLabPage.tsx — 【dev-only】Agent Lab：生产 agent 循环的观测壳
 *
 * 这里没有任何平行实现：循环、护栏、工具执行、出口软校验全是 `src/services/agentV2/agent/`
 * 下的生产模块（装配见 labRuntime.ts），本页只负责收集面板输入、把驱动器事件渲成时间线、
 * 导出 trace。与生产的唯一差异是登记簿走内存桩——实验台不往真 DB 写研究会话。
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { getAllBooks } from '@/services/bookService';
import type { Book } from '@/types/book';
import { hasDeepseekKey } from '@/services/llm/llmClient';
import { isWebSearchAvailable } from '@/services/webSearchService';
import { formatCurrentDateLine } from '@/services/agentV2/currentDate';
import type { AgentRunEvent, AgentRunResult } from '@/services/agentV2/agent/agentDriver';
import { assembleTaskPacket } from '@/services/agentV2/agent/contextAssembly';
import { buildAgentSystemPrompt } from '@/services/agentV2/agent/agentSystemPrompt';
import { buildAgentTools } from '@/services/agentV2/agent/tools';
import { DEFAULT_AGENT_LIMITS } from '@/services/agentV2/agent/limits';
import type { AgentEvidence } from '@/services/agentV2/agent/types';
import { cn } from '@/lib/utils';
import { runLabAgent } from './labRuntime';
import {
  DEFAULT_PRESET_NAME,
  DEFAULT_SYSTEM_PROMPT_TEMPLATE,
  deletePreset,
  listPresets,
  savePreset,
  type PromptPreset,
} from './systemPrompt';
import { SystemPromptPanel } from './SystemPromptPanel';
import { TimelinePanel } from './TimelinePanel';

interface PromptSnapshot {
  finalText: string;
  template: string;
  presetLabel: string;
}

const CITE_RE = /\[\[cite:(src_\d+)\]\]/g;

/** 把最终答案里的 [[cite:src_N]] 渲染成可点击上标；点击回调交给外层做滚动/高亮联动 */
function AnswerView({
  answer,
  evidence,
  onCiteClick,
}: {
  answer: string;
  evidence: AgentEvidence[];
  onCiteClick: (alias: string) => void;
}) {
  const validAliases = useMemo(() => new Set(evidence.map(e => e.alias)), [evidence]);
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;
  let match: RegExpExecArray | null;
  CITE_RE.lastIndex = 0;
  while ((match = CITE_RE.exec(answer)) !== null) {
    if (match.index > lastIndex) parts.push(<span key={key++}>{answer.slice(lastIndex, match.index)}</span>);
    const alias = match[1];
    const valid = validAliases.has(alias);
    parts.push(
      <button
        key={key++}
        onClick={() => onCiteClick(alias)}
        title={valid ? alias : `${alias}（引用了不存在的证据）`}
        className={cn(
          'mx-0.5 -translate-y-1.5 inline-block rounded px-1 text-[10px] font-medium align-top',
          valid ? 'bg-brand/15 text-brand hover:bg-brand/25' : 'bg-destructive/15 text-destructive hover:bg-destructive/25',
        )}
      >
        {alias.replace('src_', '')}
      </button>,
    );
    lastIndex = CITE_RE.lastIndex;
  }
  if (lastIndex < answer.length) parts.push(<span key={key++}>{answer.slice(lastIndex)}</span>);
  return <p className="whitespace-pre-wrap leading-relaxed text-sm">{parts}</p>;
}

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

export function AgentLabPage() {
  const [books, setBooks] = useState<Book[]>([]);
  const [bookId, setBookId] = useState('');
  const [thinking, setThinking] = useState(false);
  const [webAllowed, setWebAllowed] = useState(true);
  const [softBookPreference, setSoftBookPreference] = useState(false);
  const [maxRounds, setMaxRounds] = useState(DEFAULT_AGENT_LIMITS.maxRounds);
  const [maxSearchCalls, setMaxSearchCalls] = useState(DEFAULT_AGENT_LIMITS.maxSearchCalls);
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [webAvailable, setWebAvailable] = useState<boolean | null>(null);

  const [presets, setPresets] = useState<PromptPreset[]>(() => listPresets());
  const [presetName, setPresetName] = useState(DEFAULT_PRESET_NAME);
  const [promptTemplate, setPromptTemplate] = useState(DEFAULT_SYSTEM_PROMPT_TEMPLATE);

  const [question, setQuestion] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [timeline, setTimeline] = useState<AgentRunEvent[]>([]);
  const [evidence, setEvidence] = useState<AgentEvidence[]>([]);
  const [finalAnswer, setFinalAnswer] = useState('');
  const [lastResult, setLastResult] = useState<AgentRunResult | null>(null);
  const [lastPromptSnapshot, setLastPromptSnapshot] = useState<PromptSnapshot | null>(null);
  const [highlightedEvidenceId, setHighlightedEvidenceId] = useState<string | null>(null);

  useEffect(() => {
    getAllBooks().then(bs => {
      setBooks(bs);
      if (bs.length > 0) setBookId(bs[0].id);
    });
    hasDeepseekKey().then(setHasKey);
    isWebSearchAvailable().then(setWebAvailable);
  }, []);

  const selectedBook = books.find(b => b.id === bookId);
  const selectedBooks = useMemo(
    () => selectedBook
      ? [{ bookId: selectedBook.id, title: selectedBook.title, ...(selectedBook.author ? { author: selectedBook.author } : {}) }]
      : [],
    [selectedBook],
  );

  // 预览用的任务包：与真正跑的那次同一条组装路径，只是问题可能还没填完
  const previewPacket = useMemo(() => assembleTaskPacket({
    resolvedQuestion: question,
    books: selectedBooks,
    policy: { webAllowed },
    researchSessionId: 'agent-lab:preview',
    conversationId: 'agent-lab',
  }), [question, selectedBooks, webAllowed]);
  const resolvedPreview = useMemo(() => buildAgentSystemPrompt(previewPacket, {
    currentDateLine: formatCurrentDateLine(),
    softBookPreference,
    template: promptTemplate,
  }), [previewPacket, softBookPreference, promptTemplate]);
  const toolsPreview = useMemo(
    () => JSON.stringify(buildAgentTools(previewPacket.policy), null, 2),
    [previewPacket],
  );

  const selectedPresetTemplate = presets.find(p => p.name === presetName)?.template ?? DEFAULT_SYSTEM_PROMPT_TEMPLATE;
  const promptDirty = promptTemplate !== selectedPresetTemplate;

  function handleSelectPreset(name: string) {
    setPresetName(name);
    const preset = presets.find(p => p.name === name);
    setPromptTemplate(preset?.template ?? DEFAULT_SYSTEM_PROMPT_TEMPLATE);
  }

  function handleRestorePrompt() {
    setPromptTemplate(selectedPresetTemplate);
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
    savePreset(name, promptTemplate);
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
  }

  async function run() {
    if (!question.trim() || running) return;
    setRunning(true);
    setError('');
    setTimeline([]);
    setEvidence([]);
    setFinalAnswer('');
    setLastResult(null);
    setHighlightedEvidenceId(null);

    try {
      const { result, systemPrompt } = await runLabAgent({
        question,
        books: selectedBooks,
        webAllowed,
        softBookPreference,
        promptTemplate,
        thinking,
        limits: { ...DEFAULT_AGENT_LIMITS, maxRounds, maxSearchCalls },
        onEvent: event => setTimeline(prev => [...prev, event]),
        // 流式增量边到边上屏；终局以 result.answerText 覆盖，避免探测缓冲的边界差异
        onAnswerDelta: text => setFinalAnswer(prev => prev + text),
        onEvidence: setEvidence,
      });
      setFinalAnswer(result.answerText);
      setEvidence(result.evidence);
      setLastResult(result);
      // 运行结束才快照：跑的是哪份 prompt 以驱动器实际收到的为准
      setLastPromptSnapshot({
        finalText: systemPrompt,
        template: promptTemplate,
        presetLabel: promptDirty ? '未保存修改' : presetName,
      });
      if (result.kind === 'error') setError(result.message ?? '检索中断');
    } catch (e) {
      setError(String(e));
    } finally {
      setRunning(false);
    }
  }

  function exportTrace() {
    if (!lastResult) return;
    const data = {
      exportedAt: new Date().toISOString(),
      book: selectedBook?.title,
      question,
      limits: { ...DEFAULT_AGENT_LIMITS, maxRounds, maxSearchCalls },
      policy: { webAllowed, softBookPreference },
      thinking,
      systemPrompt: {
        finalText: lastPromptSnapshot?.finalText ?? '',
        template: lastPromptSnapshot?.template ?? '',
        preset: lastPromptSnapshot?.presetLabel ?? '',
      },
      messages: lastResult.messages,
      timeline,
      evidence: lastResult.evidence,
      finalAnswer: lastResult.answerText,
      exitCheck: lastResult.exitCheck,
      guardEvents: lastResult.guardEvents,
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
    <div className="h-full flex flex-col bg-background">
      {/* 顶部控制条 */}
      <div className="shrink-0 border-b border-border px-4 py-2.5 flex flex-wrap items-center gap-3">
        <h1 className="text-sm font-semibold shrink-0">Agent Lab</h1>
        <label className="text-xs flex items-center gap-1.5">
          书籍
          <select
            className="border rounded px-2 py-1 bg-background text-xs"
            value={bookId}
            onChange={e => setBookId(e.target.value)}
          >
            {books.map(b => (
              <option key={b.id} value={b.id}>{b.title}</option>
            ))}
          </select>
        </label>
        <label className="text-xs flex items-center gap-1.5">
          <input type="checkbox" checked={thinking} onChange={e => setThinking(e.target.checked)} />
          思考模式
        </label>
        <label className="text-xs flex items-center gap-1.5" title="关掉即模拟用户显式 book_only：联网工具不进工具列表">
          <input type="checkbox" checked={webAllowed} onChange={e => setWebAllowed(e.target.checked)} />
          允许联网
        </label>
        <label className="text-xs flex items-center gap-1.5" title="Probe 推断的软偏好「优先书内」，只改 prompt 措辞，不删工具">
          <input
            type="checkbox"
            checked={softBookPreference}
            onChange={e => setSoftBookPreference(e.target.checked)}
          />
          优先书内
        </label>
        <label className="text-xs flex items-center gap-1.5">
          maxRounds
          <input
            type="number"
            min={1}
            max={30}
            value={maxRounds}
            onChange={e => setMaxRounds(Math.max(1, Number(e.target.value) || 1))}
            className="w-14 border rounded px-1.5 py-1 bg-background text-xs"
          />
        </label>
        <label className="text-xs flex items-center gap-1.5">
          maxSearchCalls
          <input
            type="number"
            min={1}
            max={50}
            value={maxSearchCalls}
            onChange={e => setMaxSearchCalls(Math.max(1, Number(e.target.value) || 1))}
            className="w-14 border rounded px-1.5 py-1 bg-background text-xs"
          />
        </label>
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

      {/* System Prompt 可编辑面板（默认折叠）：编辑的就是生产模板 */}
      <SystemPromptPanel
        resolvedPreview={resolvedPreview}
        toolsPreview={toolsPreview}
        template={promptTemplate}
        onTemplateChange={setPromptTemplate}
        presetName={presetName}
        presets={presets}
        isDirty={promptDirty}
        onSelectPreset={handleSelectPreset}
        onRestore={handleRestorePrompt}
        onSaveAs={handleSaveAsPreset}
        onDelete={handleDeletePreset}
      />

      {/* 左右双栏 */}
      <div className="flex-1 min-h-0 flex">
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
                disabled={running || !question.trim()}
                className="px-4 py-1.5 rounded bg-primary text-primary-foreground text-sm disabled:opacity-50"
              >
                {running ? '运行中…' : '发送'}
              </button>
              {running && <span className="text-xs text-muted-foreground">模型正在决策中，右栏实时追加</span>}
            </div>
          </div>
          <div className="flex-1 min-h-0 overflow-auto p-3">
            {error && <div className="text-sm text-destructive whitespace-pre-wrap mb-2">{error}</div>}
            {finalAnswer ? (
              <AnswerView
                answer={finalAnswer}
                evidence={evidence}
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
