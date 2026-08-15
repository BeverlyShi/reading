import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ArrowRight, Check, Loader2, Undo2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useCanvasStore } from '@/stores/canvasStore';
import { loadChangeSet } from '@/services/canvas/changeSetStore';
import { confirmChangeSet, discardChangeSet, undoChangeSet } from '@/services/canvas/changeSetExecutor';
import type { CanvasChangeSetStatus } from '@/services/canvasService';
import type { OutlineChangeCard as OutlineChangeCardData, OutlineChangeItem } from '@/services/agentV2/protocol';

/**
 * Agent 大纲变更的结果卡（PRD 八章 / 12.6，结构参照 outline-2-0-canvas-demo 的 agent-change-card）。
 *
 * 两种活态、三种终态：
 *   已直接执行（applied）  → 「撤销本次」
 *   待确认（awaiting_confirm）→ 「全部应用」/「保留原状」，每条操作内联预览
 *   已确认执行 / 已保留原状 / 已撤销 → 只剩结果文案，不再出按钮
 *
 * **卡片载荷不是状态的事实源**：它落库时记的是提交那一刻的结局，用户此后可能确认过、
 * 撤销过，也可能是在另一台设备上。所以挂载时按 planId 回查 ChangeSet 现状——这条查询
 * 独立于任务恢复链（PRD 13.8：待确认方案的存活不依赖 recovery）。
 *
 * 三个动作都是确定性命令，不调模型（PRD 13.8）。
 */
export function OutlineChangeCard({ card }: { card: OutlineChangeCardData }) {
  // null = 还没查 / 查不到这份变更；查到即以库里的 status 为准
  const [live, setLive] = useState<CanvasChangeSetStatus | null>(null);
  const [summary, setSummary] = useState<string | null>(null);
  const [found, setFound] = useState(false);
  const [busy, setBusy] = useState<'confirm' | 'discard' | 'undo' | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    loadChangeSet(card.planId)
      .then(set => {
        if (!alive || !set) return;
        setFound(true);
        setLive(set.status);
        setSummary(set.summaryJson);
      })
      .catch(e => console.warn('[outline] 读取变更现状失败:', e));
    return () => { alive = false; };
  }, [card.planId]);

  /** 大纲/画布跟着翻新：走现有装载链路重读本主题的镜头，不在这里手搓内存补丁。 */
  const refreshCanvas = useCallback(async () => {
    const store = useCanvasStore.getState();
    const scope = store.scope;
    if (scope?.kind !== 'project' || scope.id !== card.topicId) return;
    await store.loadScope(scope).catch(e => console.warn('[outline] 变更后重载画布失败:', e));
  }, [card.topicId]);

  const run = useCallback(async (
    action: 'confirm' | 'discard' | 'undo',
    command: (planId: string) => Promise<{ status: CanvasChangeSetStatus | 'rejected'; summary: string }>,
  ) => {
    if (busy) return;
    setBusy(action);
    setError(null);
    try {
      const result = await command(card.planId);
      // rejected 不是本卡可能的结局（这三条命令只在已落库的 ChangeSet 上走），
      // 真出现时按「状态没变」处理，宁可让用户再点一次也不谎报成功
      if (result.status !== 'rejected') {
        setLive(result.status);
        setSummary(result.summary);
      }
      await refreshCanvas();
    } catch (e) {
      // 失败必须看得见：静默失败会让用户以为撤销成功了，而大纲里的内容还在
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }, [busy, card.planId, refreshCanvas]);

  const status = live ?? card.status;
  const awaiting = status === 'awaiting_confirm' || status === 'pending';
  const done = status === 'rolled_back';
  // 已撤销 / 已保留原状都落在 rolled_back 上，靠执行器写下的那句摘要分辨（它是唯一的区分证据）
  const doneLabel = summary?.startsWith('已撤销') ? '已撤销' : '已保留原状';
  // 用户已经就这份变更做过一次决定（确认 / 保留 / 撤销）→ 卡片只剩结果文案。
  // 「已确认执行」也算终态：这张卡讲的是那次确认本身，再挂一个撤销按钮就是把它当成另一件事了
  const confirmed = status === 'applied' && card.status === 'awaiting_confirm';
  const terminal = done || confirmed;
  const tone = terminal ? 'done' : awaiting ? 'confirm' : 'auto';
  const title = done ? doneLabel : confirmed ? '已确认执行' : awaiting ? '需要你的确认' : '已直接执行';

  return (
    // w-full + min-w-0：同 ImportedBookCards，宿主气泡是 items-start 列 flex，
    // 不给定宽就按内容固有宽度算，长陈述句会把整张卡顶出面板
    <div
      data-testid="outline-change-card"
      data-status={status}
      className={cn(
        'mt-2 flex w-full min-w-0 max-w-full flex-col overflow-hidden rounded-xl border bg-card p-2.5 shadow-sm',
        tone === 'auto' && 'border-[#cce4d7]',
        tone === 'confirm' && 'border-[#ead3ae]',
        tone === 'done' && 'border-border',
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {tone === 'confirm'
          ? <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#94601a]" />
          : <Check className={cn('h-3.5 w-3.5 shrink-0', tone === 'auto' ? 'text-[#28734b]' : 'text-muted-foreground')} />}
        <span className={cn(
          'min-w-0 truncate text-[12px] font-semibold',
          tone === 'auto' && 'text-[#28734b]',
          tone === 'confirm' && 'text-[#94601a]',
          tone === 'done' && 'text-muted-foreground',
        )}>
          {title}
        </span>
        <span className={cn(
          'ml-auto shrink-0 rounded-md px-1.5 py-0.5 text-[10px]',
          tone === 'auto' && 'bg-[#eaf6ef] text-[#28734b]',
          tone === 'confirm' && 'bg-[#fff4df] text-[#94601a]',
          tone === 'done' && 'bg-muted text-muted-foreground',
        )}>
          {card.groups.map(g => `${g.label} ${g.count} 项`).join(' · ')}
        </span>
      </div>

      {card.duplicate && (
        <div className="mt-1.5 text-[10px] leading-relaxed text-muted-foreground">
          与已有计划相同，未重复写入
        </div>
      )}

      <ul className="mt-2 flex min-w-0 flex-col gap-1.5">
        {card.items.map(item => (
          <li key={item.seq} className="min-w-0">
            <ChangeItemRow item={item} preview={awaiting} />
          </li>
        ))}
      </ul>

      {terminal && summary && (
        <div className="mt-2 rounded-lg bg-muted/60 px-2 py-1.5 text-[11px] leading-relaxed text-muted-foreground">
          {summary}
        </div>
      )}

      {error && (
        <div className="mt-2 text-[11px] leading-relaxed text-destructive">
          操作没成功：{error}。大纲保持原样，可以再试一次。
        </div>
      )}

      {found && !terminal && (
        <div className="mt-2 flex items-center justify-end gap-1.5 border-t border-border pt-2">
          {awaiting ? (
            <>
              <CardButton
                kind="secondary"
                busy={busy === 'discard'}
                disabled={busy !== null}
                onClick={() => void run('discard', async planId => discardChangeSet(planId))}
              >
                保留原状
              </CardButton>
              <CardButton
                kind="primary"
                busy={busy === 'confirm'}
                disabled={busy !== null}
                onClick={() => void run('confirm', async planId => confirmChangeSet(planId))}
              >
                全部应用
              </CardButton>
            </>
          ) : (
            <>
              {/* 承诺边界写在卡上：撤销只回滚这一次 Agent 写入的内容，
                  用户后来手改的、别的批次改的都不在射程内 */}
              <span className="mr-auto min-w-0 truncate text-[10px] text-muted-foreground">
                本次撤销只覆盖 Agent 这次写入的内容
              </span>
              <CardButton
                kind="secondary"
                busy={busy === 'undo'}
                disabled={busy !== null}
                onClick={() => void run('undo', async planId => undoChangeSet(planId))}
              >
                <Undo2 className="h-3 w-3" />
                撤销本次
              </CardButton>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** 一条操作：摘要档只出「类型 + 对象」，待确认档展开预览（位置 / 差异 / 删除内容 / 理由）。 */
function ChangeItemRow({ item, preview }: { item: OutlineChangeItem; preview: boolean }) {
  return (
    <div className="min-w-0">
      <div className="flex min-w-0 items-baseline gap-1.5 text-[11px] leading-relaxed">
        <span className="shrink-0 text-muted-foreground">{item.label}</span>
        <span title={item.target} className="min-w-0 flex-1 truncate text-foreground">{item.target}</span>
      </div>
      {preview && (
        <div className="mt-1 flex min-w-0 flex-col gap-1">
          {item.fromPosition && (
            <DiffRow from={item.fromPosition} to={item.toPosition ?? ''} fromLabel="当前位置" toLabel="建议位置" />
          )}
          {(item.before || item.after) && (
            <DiffRow from={item.before ?? ''} to={item.after ?? ''} fromLabel="改动前" toLabel="改动后" />
          )}
          {item.removed && (
            <div className="min-w-0 rounded-lg bg-muted/60 px-2 py-1.5 text-[11px] leading-relaxed text-foreground">
              <span className="text-[10px] text-muted-foreground">将被删除　</span>
              {item.removed}
            </div>
          )}
          {item.reason && (
            <div className="min-w-0 text-[10px] leading-relaxed text-[#8b6a3d]">{item.reason}</div>
          )}
          {item.riskNote && (
            <div className="min-w-0 text-[10px] leading-relaxed text-muted-foreground">风险判定：{item.riskNote}</div>
          )}
        </div>
      )}
    </div>
  );
}

/** 前后差异两栏（原型 agent-diff）：左右各一个灰底框，中间一个箭头。 */
function DiffRow({ from, to, fromLabel, toLabel }: {
  from: string; to: string; fromLabel: string; toLabel: string;
}) {
  return (
    <div className="grid min-w-0 grid-cols-[1fr_14px_1fr] items-stretch gap-1">
      <DiffBox label={fromLabel} text={from} />
      <ArrowRight className="h-3 w-3 self-center text-[#ad7a35]" />
      <DiffBox label={toLabel} text={to} />
    </div>
  );
}

function DiffBox({ label, text }: { label: string; text: string }) {
  return (
    <div className="min-w-0 rounded-lg bg-muted/60 px-2 py-1.5">
      <span className="block text-[10px] text-muted-foreground">{label}</span>
      <span className="block break-words text-[11px] leading-relaxed text-foreground">{text}</span>
    </div>
  );
}

function CardButton({ kind, busy, disabled, onClick, children }: {
  kind: 'primary' | 'secondary';
  busy: boolean;
  disabled: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'inline-flex h-7 shrink-0 items-center gap-1 rounded-lg px-2.5 text-[11px] transition-colors',
        'disabled:cursor-not-allowed disabled:opacity-50',
        kind === 'primary'
          ? 'bg-[#a66d23] font-semibold text-white hover:bg-[#885717]'
          : 'border border-border bg-card text-muted-foreground hover:text-foreground',
      )}
    >
      {busy && <Loader2 className="h-3 w-3 animate-spin" />}
      {children}
    </button>
  );
}
