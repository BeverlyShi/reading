/**
 * OutputPage — 输出 tab 的文档清单（输出 tab · 批 1）
 *
 * 自己写的长文档，一篇一个磁盘 markdown（wiki 根下的 `输出/`，见 outputService）。
 * 它同样是 wiki 索引里的一页（第五类，type 为 output），所以新建/删除之后要让索引重建一次。
 * 卡片按修改时间倒序：正在写的那篇永远在最前面。点卡片进编辑页，hover 出 ⋯ 删除。
 * 新建不问标题——默认「未命名」直接进编辑页写，标题在页里改（写作时先有内容后有题）。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { MoreHorizontal, Plus } from 'lucide-react';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { useWikiStore } from '@/stores/wikiStore';
import { formatMonthDayFromMs } from '@/services/wiki/pageView';
import {
  createOutputDoc,
  deleteOutputDoc,
  listOutputDocs,
  nextUntitledTitle,
  type OutputDoc,
} from '@/services/output/outputService';
import { ConfirmDeleteDialog } from '@/components/ConfirmDeleteDialog';
import { WikiRootPrompt, useWikiTree } from '@/components/wiki/WikiTabShared';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

function OutputCard({ doc, onOpen, onDelete }: {
  doc: OutputDoc;
  onOpen: (rel: string) => void;
  onDelete: (doc: OutputDoc) => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const edited = formatMonthDayFromMs(doc.mtimeMs);

  return (
    <div
      onClick={() => onOpen(doc.rel)}
      title={doc.rel}
      className="group relative cursor-pointer rounded-xl border border-border bg-card px-3.5 py-3 hover:border-primary/30 hover:bg-muted/40 transition-colors"
    >
      {/* 标题右边让开 ⋯ 的位置 */}
      <div className="text-[13px] font-semibold leading-snug break-words pr-6">{doc.title}</div>
      <div className="mt-2 flex items-center gap-2 min-h-[20px]">
        <div className="flex-1 min-w-0" />
        {edited && (
          <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{edited}修改</span>
        )}
      </div>

      <div
        onClick={e => e.stopPropagation()}
        className={cn(
          'absolute top-1.5 right-1.5 transition-opacity',
          menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
        )}
      >
        <Popover open={menuOpen} onOpenChange={setMenuOpen}>
          <PopoverTrigger
            title="更多"
            className="w-6 h-6 flex items-center justify-center rounded-md bg-background/85 text-muted-foreground hover:text-foreground transition-colors"
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </PopoverTrigger>
          <PopoverContent align="end" className="w-36 p-1.5">
            <button
              onClick={() => { setMenuOpen(false); onDelete(doc); }}
              className="w-full text-left px-2 py-1.5 rounded-md text-[13px] text-destructive hover:bg-destructive/10 transition-colors"
            >
              删除
            </button>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}

export function OutputPage({ onOpenDoc }: { onOpenDoc: (rel: string) => void }) {
  const { root, tree } = useWikiTree();
  const refreshTree = useWikiStore(s => s.refreshTree);
  // 输出文档也在 wiki 索引里（第五类），新建/删除都是结构性变化，索引得跟着重建
  const { refreshSoon } = useWikiIndex();
  const [creating, setCreating] = useState(false);
  /** 待确认删除的文档；非空即弹二次确认 */
  const [pending, setPending] = useState<OutputDoc | null>(null);

  const docs = useMemo(() => listOutputDocs(tree), [tree]);

  // 全局 Agent 环境：没有锚点书，与问题/资料两个 tab 同一档
  useEffect(() => {
    useAgentShellStore.getState().publishEnv({ kind: 'bookshelf' });
    return () => useAgentShellStore.getState().clearEnv();
  }, []);

  const create = useCallback(async () => {
    if (!root || creating) return;
    setCreating(true);
    try {
      const rel = await createOutputDoc(root, nextUntitledTitle(docs.map(d => d.title)));
      await refreshTree();
      refreshSoon();
      onOpenDoc(rel);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '新建文档失败，请重试');
    } finally {
      setCreating(false);
    }
  }, [root, creating, docs, refreshTree, refreshSoon, onOpenDoc]);

  const doDelete = useCallback(async (doc: OutputDoc) => {
    if (!root) return;
    try {
      await deleteOutputDoc(root, doc.rel);
      await refreshTree();
      refreshSoon();
      toast.success(`已删除「${doc.title}」`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除文档失败，请重试');
    }
  }, [root, refreshTree, refreshSoon]);

  return (
    <div className="flex flex-col h-full bg-background">
      {/* pt-8 让开 macOS overlay 标题栏的红绿灯 */}
      <div data-tauri-drag-region className="px-6 pt-8 pb-3 shrink-0 flex items-center gap-3">
        <h1 className="text-base font-bold flex-1">输出</h1>
        {root && (
          <button
            onClick={() => void create()}
            disabled={creating}
            className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-primary text-primary-foreground text-[13px] font-semibold hover:bg-primary/90 disabled:opacity-60 transition-colors"
          >
            <Plus className="h-3.5 w-3.5" />
            新建
          </button>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto px-6 pb-10">
        {!root ? (
          <WikiRootPrompt hint="输出文档是磁盘上的 markdown 文件，选一个目录当 wiki 根，写出来的文章就落在它的「输出」文件夹里。" />
        ) : docs.length === 0 ? (
          <div className="text-[13px] text-muted-foreground/70 px-1 py-2">还没有输出文档，点右上角新建一篇</div>
        ) : (
          <div className="grid gap-2" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))' }}>
            {docs.map(doc => (
              <OutputCard key={doc.rel} doc={doc} onOpen={onOpenDoc} onDelete={setPending} />
            ))}
          </div>
        )}
      </div>

      <ConfirmDeleteDialog
        open={pending !== null}
        title={`删除「${pending?.title ?? ''}」？`}
        description="会删除磁盘上的 markdown 文件（wiki 根的 git 历史里可找回）。"
        onOpenChange={v => { if (!v) setPending(null); }}
        onConfirm={() => { const d = pending; setPending(null); if (d) void doDelete(d); }}
      />
    </div>
  );
}
