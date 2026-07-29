import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import {
  getEvalRunStatus,
  subscribeEvalRunStatus,
  type EvalQuestionRow,
} from '@/services/__evals__/evalRunStatus';
import type { InvestmentAgentVersion } from '@/services/__evals__/runInvestmentCoverageEvals';

const BADGE_CLASS =
  'fixed bottom-1.5 right-20 z-[9999] cursor-pointer select-none rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] leading-none text-white/90 hover:bg-black/85';

interface SetInfo {
  source: 'builtin' | 'override';
  count: number;
  error?: string;
}

function rowIcon(row: EvalQuestionRow): { glyph: string; cls: string } {
  switch (row.status) {
    case 'pending': return { glyph: '·', cls: 'text-muted-foreground' };
    case 'running': return { glyph: '▶', cls: 'text-blue-500 animate-pulse' };
    case 'ok': return { glyph: '✓', cls: row.passed === false ? 'text-amber-500' : 'text-green-600' };
    case 'skipped': return { glyph: '−', cls: 'text-muted-foreground' };
    default: return { glyph: '✗', cls: 'text-destructive' };
  }
}

/**
 * Dev-only 投资覆盖评测面板（与 BranchSwitcher 同款角标形态）。
 * 一键触发 window 同款 runner，进度经 evalRunStatus store 实时上屏；
 * 题目集支持 AppData override JSON（外部改文件 → 点"重载题目"即生效，不碰 src 不触发 HMR）。
 * 结果落盘与旁路观测：run 文件（investmentCoverageFileSink）+ run-status.json（evalRunStatus）。
 */
export function EvalPanel() {
  const status = useSyncExternalStore(subscribeEvalRunStatus, getEvalRunStatus);
  const [open, setOpen] = useState(false);
  const [agent, setAgent] = useState<InvestmentAgentVersion>('v2');
  const [only, setOnly] = useState('');
  const [skipJudge, setSkipJudge] = useState(false);
  const [setInfo, setSetInfo] = useState<SetInfo | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const running = status.state === 'running';

  const refreshSet = useCallback(async () => {
    try {
      const m = await import('@/services/__evals__/investmentQuestionOverride');
      const active = await m.resolveActiveQuestionSet();
      setSetInfo({ source: active.source, count: active.questions.length });
    } catch (error) {
      setSetInfo({
        source: 'override',
        count: 0,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }, []);

  useEffect(() => {
    if (open) void refreshSet();
  }, [open, refreshSet]);

  useEffect(() => {
    if (!open) return;
    const onClickOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, [open]);

  const startRun = async () => {
    try {
      const m = await import('@/services/__evals__/runInvestmentCoverageEvals');
      void m
        .runInvestmentCoverageEvals({
          agent,
          only: only.trim() || undefined,
          skipJudge,
        })
        .catch(error => {
          toast.error(`评测失败：${error instanceof Error ? error.message : String(error)}`);
        });
    } catch (error) {
      toast.error(`评测启动失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const exportTemplate = async () => {
    try {
      const m = await import('@/services/__evals__/investmentQuestionOverride');
      const written = await m.exportQuestionOverrideTemplate();
      toast.message(
        written
          ? `模板已写入 AppData/${m.QUESTION_OVERRIDE_FILE}`
          : 'override 已存在，未覆盖（改完后点"重载题目"）',
      );
      void refreshSet();
    } catch (error) {
      toast.error(`导出失败：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const doneRows = status.rows.filter(row => row.status !== 'pending' && row.status !== 'running');
  const scored = status.rows.filter(row => typeof row.score === 'number');
  const avgScore = scored.length
    ? Math.round(scored.reduce((sum, row) => sum + (row.score ?? 0), 0) / scored.length)
    : null;

  if (!open) {
    return (
      <div className={BADGE_CLASS} onClick={() => setOpen(true)} title="投资覆盖评测">
        评测{running ? ` ${doneRows.length}/${status.rows.length}` : ''}
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      className="fixed bottom-8 right-2 z-[9999] flex max-h-[70vh] w-96 select-none flex-col overflow-hidden rounded-lg border border-border bg-background text-xs shadow-xl"
    >
      <div className="flex items-center justify-between border-b border-border/60 px-3 py-2">
        <span className="font-medium">投资覆盖评测</span>
        <span className="text-muted-foreground">
          {setInfo
            ? setInfo.error
              ? '题目 override 非法'
              : `${setInfo.source === 'override' ? 'override' : '内置'} · ${setInfo.count} 题`
            : '…'}
        </span>
      </div>

      {setInfo?.error && (
        <div className="border-b border-border/60 bg-destructive/10 px-3 py-1.5 text-destructive">
          {setInfo.error}
        </div>
      )}

      <div className="flex items-center gap-2 border-b border-border/60 px-3 py-2">
        <select
          className="rounded border border-border bg-background px-1 py-0.5"
          value={agent}
          onChange={e => setAgent(e.target.value as InvestmentAgentVersion)}
          disabled={running}
        >
          <option value="v2">v2</option>
          <option value="legacy">legacy</option>
        </select>
        <input
          className="min-w-0 flex-1 rounded border border-border bg-background px-1.5 py-0.5"
          placeholder="全部；或 Q08,Q11"
          value={only}
          onChange={e => setOnly(e.target.value)}
          disabled={running}
        />
        <label className="flex items-center gap-1 whitespace-nowrap text-muted-foreground">
          <input
            type="checkbox"
            checked={skipJudge}
            onChange={e => setSkipJudge(e.target.checked)}
            disabled={running}
          />
          免判官
        </label>
        <button
          className="rounded bg-primary px-2 py-0.5 text-primary-foreground disabled:opacity-50"
          onClick={() => void startRun()}
          disabled={running || !!setInfo?.error}
        >
          {running ? '运行中' : '运行'}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-1.5">
        {status.rows.length === 0 ? (
          <div className="py-3 text-center text-muted-foreground">
            {status.state === 'error' ? `上次运行失败：${status.error}` : '尚未运行'}
          </div>
        ) : (
          <table className="w-full">
            <tbody>
              {status.rows.map(row => {
                const icon = rowIcon(row);
                return (
                  <tr key={row.id} className="border-b border-border/30 last:border-0">
                    <td className={`w-5 py-1 ${icon.cls}`}>{icon.glyph}</td>
                    <td className="py-1 font-mono">{row.id}</td>
                    <td className="max-w-40 truncate py-1 text-muted-foreground" title={row.testPoint}>
                      {row.testPoint}
                    </td>
                    <td className="py-1 text-right font-mono">
                      {typeof row.score === 'number' ? row.score : row.status === 'running' ? '…' : '—'}
                    </td>
                    <td className="w-14 py-1 text-right text-muted-foreground">
                      {row.elapsedMs ? `${(row.elapsedMs / 1000).toFixed(0)}s` : ''}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {status.state === 'error' && status.rows.length > 0 && (
          <div className="py-1.5 text-destructive">运行失败：{status.error}</div>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-border/60 px-3 py-2 text-muted-foreground">
        <span>
          {status.state === 'done' && avgScore !== null
            ? `均分 ${avgScore} · 通过 ${scored.filter(row => row.passed).length}/${scored.length}`
            : status.state === 'running'
              ? `进度 ${doneRows.length}/${status.rows.length}`
              : ''}
        </span>
        <button className="underline-offset-2 hover:underline" onClick={() => void exportTemplate()}>
          导出题目模板
        </button>
      </div>
    </div>
  );
}
