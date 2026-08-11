/**
 * AgentLabPage/AgentLabPage.tsx — 【dev-only】Agent Lab：模型在环 agent 的可观测 demo
 *
 * 与 agent-v2 的 workflow 形态相反：这里模型自己掌握控制流（自主发 tool_use、看
 * tool_result、自己决定继续还是收口），本页只是壳——真正的循环逻辑在 agentLoop.ts
 * （纯模块，不依赖 React，见其单测）。绝不修改 src/services/agentV2/ 下的生产代码。
 */

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { getAllBooks } from '@/services/bookService';
import type { Book } from '@/types/book';
import { chatComplete, hasDeepseekKey } from '@/services/llm/llmClient';
import { isWebSearchAvailable } from '@/services/webSearchService';
import { formatCurrentDateLine } from '@/services/agentV2/currentDate';
import { cn } from '@/lib/utils';
import {
  runAgentLoop,
  DEFAULT_MAX_ROUNDS,
  DEFAULT_MAX_SEARCH_CALLS,
  type AgentLoopResult,
  type EvidenceEntry,
  type TimelineEvent,
} from './agentLoop';
import { createToolExecutor, AGENT_LAB_TOOLS } from './tools';
import {
  DEFAULT_PRESET_NAME,
  DEFAULT_SYSTEM_PROMPT_TEMPLATE,
  deletePreset,
  listPresets,
  resolvePrompt,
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
  evidence: EvidenceEntry[];
  onCiteClick: (id: string) => void;
}) {
  const validIds = useMemo(() => new Set(evidence.map(e => e.id)), [evidence]);
  const parts: ReactNode[] = [];
  let lastIndex = 0;
  let key = 0;
  let match: RegExpExecArray | null;
  CITE_RE.lastIndex = 0;
  while ((match = CITE_RE.exec(answer)) !== null) {
    if (match.index > lastIndex) parts.push(<span key={key++}>{answer.slice(lastIndex, match.index)}</span>);
    const id = match[1];
    const valid = validIds.has(id);
    parts.push(
      <button
        key={key++}
        onClick={() => onCiteClick(id)}
        title={valid ? id : `${id}（引用了不存在的证据）`}
        className={cn(
          'mx-0.5 -translate-y-1.5 inline-block rounded px-1 text-[10px] font-medium align-top',
          valid ? 'bg-brand/15 text-brand hover:bg-brand/25' : 'bg-destructive/15 text-destructive hover:bg-destructive/25',
        )}
      >
        {id.replace('src_', '')}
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
  const [maxRounds, setMaxRounds] = useState(DEFAULT_MAX_ROUNDS);
  const [maxSearchCalls, setMaxSearchCalls] = useState(DEFAULT_MAX_SEARCH_CALLS);
  const [hasKey, setHasKey] = useState<boolean | null>(null);
  const [webAvailable, setWebAvailable] = useState<boolean | null>(null);

  const [presets, setPresets] = useState<PromptPreset[]>(() => listPresets());
  const [presetName, setPresetName] = useState(DEFAULT_PRESET_NAME);
  const [promptTemplate, setPromptTemplate] = useState(DEFAULT_SYSTEM_PROMPT_TEMPLATE);

  const [question, setQuestion] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [timeline, setTimeline] = useState<TimelineEvent[]>([]);
  const [evidence, setEvidence] = useState<EvidenceEntry[]>([]);
  const [finalAnswer, setFinalAnswer] = useState('');
  const [lastResult, setLastResult] = useState<AgentLoopResult | null>(null);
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
    if (!bookId || !question.trim() || running) return;
    setRunning(true);
    setError('');
    setTimeline([]);
    setEvidence([]);
    setFinalAnswer('');
    setLastResult(null);
    setHighlightedEvidenceId(null);

    const executor = createToolExecutor({ bookId });
    const systemPrompt = resolvePrompt(promptTemplate, {
      currentDate: formatCurrentDateLine(),
      bookTitle: selectedBook?.title ?? '未知书籍',
    });
    // 运行开始时快照：用户后续再改编辑框不影响本次已产生的 trace
    setLastPromptSnapshot({
      finalText: systemPrompt,
      template: promptTemplate,
      presetLabel: promptDirty ? '未保存修改' : presetName,
    });

    try {
      const result = await runAgentLoop(
        { systemPrompt, userQuestion: question, maxRounds, maxSearchCalls, thinking },
        {
          callModel: (messages, opts) =>
            chatComplete('agentLab', messages, {
              tools: AGENT_LAB_TOOLS,
              toolChoice: opts.toolChoice,
              thinking: opts.thinking,
            }),
          executeTool: (name, args) => executor.executeTool(name, args),
          onEvent: event => {
            setTimeline(prev => [...prev, event]);
            if (event.type === 'tool_result') setEvidence([...executor.evidence]);
          },
        },
      );
      setFinalAnswer(result.finalAnswer);
      setLastResult(result);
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
      maxRounds,
      maxSearchCalls,
      thinking,
      systemPrompt: {
        finalText: lastPromptSnapshot?.finalText ?? '',
        template: lastPromptSnapshot?.template ?? '',
        preset: lastPromptSnapshot?.presetLabel ?? '',
      },
      messages: lastResult.messages,
      timeline: lastResult.timeline,
      evidence: lastResult.evidence,
      finalAnswer: lastResult.finalAnswer,
      citations: lastResult.citations,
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

      {/* System Prompt 可编辑面板（默认折叠） */}
      <SystemPromptPanel
        currentDateLine={formatCurrentDateLine()}
        bookTitle={selectedBook?.title ?? '未知书籍'}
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
                disabled={running || !bookId || !question.trim()}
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
                onCiteClick={id => setHighlightedEvidenceId(id)}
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
