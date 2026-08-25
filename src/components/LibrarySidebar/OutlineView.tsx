/**
 * OutlineView — 侧栏里的主题大纲页（大纲页 · 批 4）
 *
 * 侧栏整体切成这一屏（同「主题树 ↔ 书籍列表」的切法，带返回），内容自上而下：
 * 主题名与最新版本一行小字 → 议题/观点两级树 → 底部版本历史折叠区。
 *
 * **V1 只读**：人看，改走 agent（Claude/DSH 里的 revise_outline）。所以这里没有逐条编辑入口，
 * 只有两个整份粒度的写操作——版本回滚与整份删除，都是「agent 直改不审批」的安全绳。
 *
 * 数据：进来读一次 + 手动刷新按钮；另外听 outlineEvents，agent 刚写完同一个主题就自己重读
 * （没听到也不影响正确性，刷新按钮兜底）。回滚/删除后必须重投影一次，画布才跟着退回去。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  ChevronLeft, ChevronRight, History, Link2, RefreshCw, RotateCcw, Trash2,
} from 'lucide-react';
import {
  listOutlineVersions, outlineDeletionStatements, prepareOutlineRollback, readOutlineTree,
  type OutlineVersionMeta,
} from '@reading/core/commands/outline';
import type { OutlineSnapshot } from '@reading/core/outline';
import { executeBatchAtomic, getDb } from '@/services/db';
import { isTauri } from '@/services/env';
import { onOutlineChanged } from '@/services/outline/outlineEvents';
import { projectOutline } from '@/services/outline/projectionHook';
import { resolveSourceCitation } from '@/services/outline/sourceJump';
import {
  bodyPreview, buildOutlineView, CONFIDENCE_MARKS, LINK_KIND_LABELS, truncate,
  type OutlineClaimView, type OutlineMaterialView,
} from '@/services/outline/outlineViewModel';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { useCitationJumpStore } from '@/stores/citationJumpStore';
import { relativeTime } from '@/components/ChatPanel/sessionUiHelpers';
import { ConfirmDeleteDialog } from './ConfirmDeleteDialog';
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

/** 版本历史一次给几版（再往前的靠不上大纲页，去库里翻） */
const VERSION_LIMIT = 20;

const EMPTY_SNAPSHOT: OutlineSnapshot = { nodes: [], links: [] };

interface OutlineData {
  snapshot: OutlineSnapshot;
  latest: OutlineVersionMeta | null;
  versions: OutlineVersionMeta[];
}

const EMPTY_DATA: OutlineData = { snapshot: EMPTY_SNAPSHOT, latest: null, versions: [] };

/** 一条材料：引文首行 + 出处（chunk 锚的出处可点，跳回阅读器原文）。 */
function MaterialRow({ material, onJump }: {
  material: OutlineMaterialView;
  onJump: (chunkId: string) => void;
}) {
  const anchored = material.sourceKind === 'chunk' && !!material.sourceChunkId;
  return (
    <div className="pl-6 pr-2 py-1 text-[11px] leading-relaxed text-muted-foreground">
      <div className="line-clamp-2 text-foreground/70">{material.text}</div>
      {material.sourceLabel && (
        anchored
          ? (
            <button
              onClick={() => onJump(material.sourceChunkId as string)}
              title="跳到原文"
              className="mt-0.5 max-w-full truncate text-left text-primary/80 hover:text-primary hover:underline"
            >
              出处：{material.sourceLabel}
            </button>
          )
          : <div className="mt-0.5 truncate">出处：{material.sourceLabel}</div>
      )}
    </div>
  );
}

/** 一条观点：确信度标记 + 观点句（+ 链接记号）；点整行原地展开 body 预览与材料。 */
function ClaimRow({ claim, expanded, linksOpen, onToggle, onToggleLinks, onJump }: {
  claim: OutlineClaimView;
  expanded: boolean;
  linksOpen: boolean;
  onToggle: () => void;
  onToggleLinks: () => void;
  onJump: (chunkId: string) => void;
}) {
  const mark = CONFIDENCE_MARKS[claim.confidence];
  const preview = expanded ? bodyPreview(claim.body) : '';
  return (
    <div className="pl-5">
      <div
        onClick={onToggle}
        title={claim.text}
        className="flex items-start gap-1.5 min-h-[26px] px-2 py-1 rounded-md cursor-pointer text-xs text-foreground hover:bg-muted"
      >
        <span className={cn('shrink-0 leading-5 w-3 text-center', mark.className)} title={mark.label}>
          {mark.symbol}
        </span>
        <span className="flex-1 min-w-0 leading-5">{claim.text}</span>
        {claim.links.length > 0 && (
          <button
            onClick={e => { e.stopPropagation(); onToggleLinks(); }}
            title={`有 ${claim.links.length} 条冲突/对比关联`}
            className={cn(
              'shrink-0 mt-0.5 w-4 h-4 flex items-center justify-center rounded text-muted-foreground/70 hover:text-foreground hover:bg-muted',
              linksOpen && 'text-primary',
            )}
          >
            <Link2 className="h-3 w-3" />
          </button>
        )}
      </div>

      {linksOpen && claim.links.map(link => (
        <div key={link.id} className="pl-6 pr-2 pb-1 text-[11px] leading-relaxed text-muted-foreground">
          与〔{truncate(link.peerText, 12)}〕{LINK_KIND_LABELS[link.kind]}
          {link.note ? `：${link.note}` : ''}
        </div>
      ))}

      {expanded && (
        <div className="pb-1">
          {preview && (
            <div className="pl-6 pr-2 pb-1 text-[11px] leading-relaxed text-muted-foreground/80 line-clamp-2">
              {preview}
            </div>
          )}
          {claim.materials.length === 0
            ? <div className="pl-6 pr-2 text-[11px] text-muted-foreground/70">暂无材料</div>
            : claim.materials.map(m => <MaterialRow key={m.id} material={m} onJump={onJump} />)}
        </div>
      )}
    </div>
  );
}

export function OutlineView({ topicId, topicName, onBack }: {
  topicId: string;
  topicName: string;
  onBack: () => void;
}) {
  const [data, setData] = useState<OutlineData>(EMPTY_DATA);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  // 缺省全展开：大纲的价值是一眼看全局，收起的是「被折过的那些」
  const [closedIssues, setClosedIssues] = useState<Set<string>>(new Set());
  const [openClaims, setOpenClaims] = useState<Set<string>>(new Set());
  const [openLinks, setOpenLinks] = useState<Set<string>>(new Set());
  const [historyOpen, setHistoryOpen] = useState(false);
  const [pendingSeq, setPendingSeq] = useState<number | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const load = useCallback(async () => {
    if (!isTauri()) { setLoading(false); return; }
    setLoading(true);
    try {
      const db = await getDb();
      const [tree, versions] = await Promise.all([
        readOutlineTree(db, topicId),
        listOutlineVersions(db, topicId, VERSION_LIMIT),
      ]);
      setData({ snapshot: tree.snapshot, latest: tree.latestVersion, versions });
      setFailed(false);
    } catch {
      setData(EMPTY_DATA);
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [topicId]);

  useEffect(() => { void load(); }, [load]);
  // agent 刚改完同一个主题：自己重读一遍
  useEffect(
    () => onOutlineChanged(changed => { if (changed === topicId) void load(); }),
    [topicId, load],
  );

  const issues = useMemo(() => buildOutlineView(data.snapshot), [data.snapshot]);

  const toggleIn = (setter: React.Dispatch<React.SetStateAction<Set<string>>>) => (id: string) => {
    setter(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  const toggleIssue = toggleIn(setClosedIssues);
  const toggleClaim = toggleIn(setOpenClaims);
  const toggleLinks = toggleIn(setOpenLinks);

  // 跳原文与画布上点材料出处同一条链路（见 CanvasInner.handleSourceRefClick）
  const handleJump = useCallback((chunkId: string) => {
    void (async () => {
      const citation = await resolveSourceCitation(chunkId).catch(() => null);
      if (!citation) {
        toast.error('出处已失效：这条材料指向的原文找不到了');
        return;
      }
      const jump = useAgentShellStore.getState().citationJump;
      if (jump) jump(citation);
      else useCitationJumpStore.getState().requestCitationJump(citation);
    })();
  }, []);

  const doRollback = useCallback(async (targetSeq: number) => {
    try {
      const db = await getDb();
      // 语句在事务外算好，落库交给 Rust 的原子批执行（前端 db 是连接池，见 executeBatchAtomic）
      const prepared = await prepareOutlineRollback(db, topicId, targetSeq);
      await executeBatchAtomic(prepared.statements);
      toast.success(`已回滚到版本 ${targetSeq}`);
      // 大纲退回去了，画布得跟着退：投影失败不算回滚失败，照实说
      await projectOutline(topicId).catch(() => {
        toast.warning('大纲已回滚，画布没跟上，稍后可再改一次触发重画');
      });
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '回滚失败，请重试');
    }
  }, [topicId, load]);

  /** 整份删除：三表一起清（含版本历史），画布上由大纲生成的分区随投影一并收走。不可回滚。 */
  const doDelete = useCallback(async () => {
    try {
      // 纯拼语句，同回滚那条一样交给 Rust 的原子批执行（前端 db 是连接池）
      await executeBatchAtomic(outlineDeletionStatements(topicId));
      toast.success('大纲已删除');
      await projectOutline(topicId).catch(() => {
        toast.warning('大纲已删除，画布上的分区没收干净，稍后可再触发一次投影');
      });
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除失败，请重试');
    }
  }, [topicId, load]);

  const empty = !loading && !failed && issues.length === 0;
  /** 没大纲也没版本历史时不摆删除键——没有可删的东西，摆着只会误点 */
  const deletable = issues.length > 0 || data.versions.length > 0;

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      {/* 顶部：返回 + 主题名 + 删除 + 刷新 */}
      <div className="flex items-center gap-1 px-2 shrink-0">
        <button
          onClick={onBack}
          title="返回内容库"
          className="w-6 h-6 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <div className="flex-1 min-w-0 text-[13px] font-semibold truncate" title={topicName}>
          {topicName}
        </div>
        {deletable && (
          <button
            onClick={() => setDeleteOpen(true)}
            title="删除整份大纲"
            className="w-6 h-6 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          onClick={() => void load()}
          title="刷新"
          className="w-6 h-6 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
        </button>
      </div>
      <div className="px-2 pl-8 pb-2 shrink-0 text-[11px] text-muted-foreground truncate">
        {data.latest ? `v${data.latest.seq}·${data.latest.note}` : '大纲'}
      </div>

      {/* 树：议题（可折叠）→ 观点（点开看材料） */}
      <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-3">
        {failed && <div className="px-2 py-1 text-xs text-muted-foreground">读大纲失败，点右上角刷新重试</div>}
        {empty && (
          <div className="px-2 py-1 text-xs leading-relaxed text-muted-foreground/80">
            该主题尚无大纲，可在 Claude/DSH 里让 agent 用 revise_outline 创建
          </div>
        )}
        {issues.map(issue => {
          const open = !closedIssues.has(issue.id);
          return (
            <div key={issue.id} className="mb-0.5">
              <div
                onClick={() => toggleIssue(issue.id)}
                title={issue.text}
                className="flex items-center gap-1.5 min-h-[30px] px-2 py-1 rounded-md cursor-pointer text-[13px] text-foreground hover:bg-muted"
              >
                <span className="w-2.5 h-2.5 shrink-0 flex items-center justify-center text-muted-foreground/70">
                  <ChevronRight className={cn('h-2.5 w-2.5 transition-transform', open && 'rotate-90')} />
                </span>
                <span className="flex-1 min-w-0 leading-5">{issue.text}</span>
              </div>
              {open && (
                issue.claims.length === 0
                  ? <div className="pl-7 pr-2 py-1 text-[11px] text-muted-foreground/70">暂无观点</div>
                  : issue.claims.map(claim => (
                    <ClaimRow
                      key={claim.id}
                      claim={claim}
                      expanded={openClaims.has(claim.id)}
                      linksOpen={openLinks.has(claim.id)}
                      onToggle={() => toggleClaim(claim.id)}
                      onToggleLinks={() => toggleLinks(claim.id)}
                      onJump={handleJump}
                    />
                  ))
              )}
            </div>
          );
        })}
      </div>

      {/* 版本历史：折叠区，非最新版可一键整版回滚 */}
      <div className="shrink-0 border-t border-border">
        <button
          onClick={() => setHistoryOpen(v => !v)}
          className="w-full flex items-center gap-1.5 h-8 px-3 text-xs text-muted-foreground hover:text-foreground"
        >
          <ChevronRight className={cn('h-2.5 w-2.5 transition-transform', historyOpen && 'rotate-90')} />
          <History className="h-3.5 w-3.5" />
          <span>版本历史</span>
          {data.versions.length > 0 && <span className="ml-auto">{data.versions.length}</span>}
        </button>
        {historyOpen && (
          <div className="max-h-40 overflow-y-auto px-2 pb-2">
            {data.versions.length === 0
              ? <div className="px-2 py-1 text-[11px] text-muted-foreground/70">还没有任何版本</div>
              : data.versions.map((v, i) => (
                <div
                  key={v.seq}
                  className="group flex items-start gap-1.5 px-2 py-1 rounded-md text-[11px] hover:bg-muted"
                >
                  <span className="shrink-0 w-7 leading-4 text-muted-foreground">v{v.seq}</span>
                  <div className="flex-1 min-w-0">
                    <div className="leading-4 text-foreground/80 line-clamp-2" title={v.note}>{v.note}</div>
                    <div className="leading-4 text-muted-foreground/70">
                      {v.author} · {relativeTime(new Date(v.createdAt).toISOString())}
                    </div>
                  </div>
                  {i > 0 && (
                    <button
                      onClick={() => setPendingSeq(v.seq)}
                      title="回滚到此版"
                      className="shrink-0 w-5 h-5 flex items-center justify-center rounded text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-background hover:text-foreground"
                    >
                      <RotateCcw className="h-3 w-3" />
                    </button>
                  )}
                </div>
              ))}
          </div>
        )}
      </div>

      {/* 删除确认：这一下连版本历史一起没，找不回来，文案得把话说死 */}
      <ConfirmDeleteDialog
        open={deleteOpen}
        title="删除整份大纲？"
        description={`「${topicName}」的议题、观点、材料与全部版本历史都会删掉，画布上由大纲生成的分区随之收走。删除之后无法回滚找回，下次让 agent 整理会从空白重新建起。`}
        onOpenChange={setDeleteOpen}
        onConfirm={() => { setDeleteOpen(false); void doDelete(); }}
      />

      {/* 回滚确认：形态照 ConfirmDeleteDialog（图标徽章 + 居中文案 + 两键），但不是删除，主键走常规色 */}
      <Dialog open={pendingSeq !== null} onOpenChange={v => { if (!v) setPendingSeq(null); }}>
        <DialogContent showCloseButton={false} className="gap-0 rounded-2xl p-6 sm:max-w-[400px]">
          <DialogHeader className="items-center gap-3 text-center">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <RotateCcw className="h-[18px] w-[18px]" />
              </span>
              <DialogTitle className="text-base font-semibold">回滚到版本 {pendingSeq}？</DialogTitle>
            </div>
            <DialogDescription className="text-center leading-relaxed">
              大纲会整份退回那一版，画布随后重画。这次回滚本身也会记成一个新版本，回滚之后还能再退。
            </DialogDescription>
          </DialogHeader>
          <div className="mt-6 flex justify-center gap-3">
            <Button variant="outline" size="lg" className="min-w-[96px] rounded-xl" onClick={() => setPendingSeq(null)}>
              取消
            </Button>
            <Button
              size="lg"
              className="min-w-[96px] rounded-xl"
              onClick={() => {
                if (pendingSeq !== null) void doRollback(pendingSeq);
                setPendingSeq(null);
              }}
            >
              回滚
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
