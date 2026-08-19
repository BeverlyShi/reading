/**
 * ArticleDraftEntry — 画布右上工具行的「生成文章」入口。
 *
 * 左栏大纲下线后，整纲草稿生成从侧栏搬到画布右上角（与「框选」按钮成套）。
 * 自包含：自己读 store、自己算大纲可用性，CanvasInner 只负责摆位置。
 * 单书镜头没有大纲，直接不渲染。
 */

import { useMemo, useState } from 'react';
import { FileText } from 'lucide-react';
import { useCanvasStore } from '@/stores/canvasStore';
import { ArticleDraftPanel } from './ArticleDraftPanel';
import { canDraftOutline, EMPTY_DRAFT_HINT } from './articleDraft';
import { buildSidebarOutline } from './canvasOutline';

export function ArticleDraftEntry() {
  const scope = useCanvasStore(s => s.scope);
  const islands = useCanvasStore(s => s.islands);
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);
  const [open, setOpen] = useState(false);

  const outline = useMemo(() => buildSidebarOutline(islands, clusters, nodes), [islands, clusters, nodes]);
  const topicId = scope?.kind === 'project' ? scope.id : null;
  if (!topicId) return null;

  const canDraft = canDraftOutline(outline);

  return (
    <>
      <button
        type="button"
        data-testid="outline-draft-entry"
        disabled={!canDraft}
        title={canDraft ? '按大纲结构生成整篇文章草稿' : EMPTY_DRAFT_HINT}
        onClick={() => setOpen(true)}
        className="flex items-center gap-1.5 rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 px-3 py-1.5 text-xs font-medium text-foreground shadow-sm backdrop-blur transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-background/90"
      >
        <FileText className="h-3.5 w-3.5" strokeWidth={1.75} /> 生成文章
      </button>

      {open && (
        <ArticleDraftPanel
          open
          onOpenChange={o => { if (!o) setOpen(false); }}
          scope={{ topicId }}
          title="整份大纲"
        />
      )}
    </>
  );
}
