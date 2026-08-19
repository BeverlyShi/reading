/**
 * ArticleDraftEntry — 画布右上工具行的「生成文章」入口。
 *
 * 左栏大纲下线后，整纲草稿生成从侧栏搬到画布右上角（与「框选」按钮成套）。
 * 自包含：自己读 store、自己算大纲可用性，CanvasInner 只负责摆位置。
 * 单书镜头没有大纲，直接不渲染。
 *
 * 写作收编为 agent 能力后，本按钮不再自己发起生成，只做快捷方式：开助手面板 + 以用户身份
 * 代发一句「基于当前画布内容帮我生成文章」，剩下的范围判定与执笔都在 agent 那条路上
 *（ChatPanel 消费 pendingAgentMessage）。
 */

import { useMemo } from 'react';
import { FileText } from 'lucide-react';
import { useCanvasStore } from '@/stores/canvasStore';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { canDraftOutline, EMPTY_DRAFT_HINT } from './articleDraft';
import { buildSidebarOutline } from './canvasOutline';

/** 代发的原话：用户视角的一句请求，不是给模型的指令。 */
const DRAFT_REQUEST = '基于当前画布内容帮我生成文章';

export function ArticleDraftEntry() {
  const scope = useCanvasStore(s => s.scope);
  const islands = useCanvasStore(s => s.islands);
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);
  const requestAgentMessage = useCanvasStore(s => s.requestAgentMessage);

  const outline = useMemo(() => buildSidebarOutline(islands, clusters, nodes), [islands, clusters, nodes]);
  const topicId = scope?.kind === 'project' ? scope.id : null;
  if (!topicId) return null;

  const canDraft = canDraftOutline(outline);

  return (
    <button
      type="button"
      data-testid="outline-draft-entry"
      disabled={!canDraft}
      title={canDraft ? '让研究助手基于当前大纲生成文章' : EMPTY_DRAFT_HINT}
      onClick={() => {
        useAgentShellStore.getState().openPanel();
        requestAgentMessage(DRAFT_REQUEST);
      }}
      className="flex items-center gap-1.5 rounded-xl border border-[var(--canvas-node-bd)] bg-background/90 px-3 py-1.5 text-xs font-medium text-foreground shadow-sm backdrop-blur transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-background/90"
    >
      <FileText className="h-3.5 w-3.5" strokeWidth={1.75} /> 生成文章
    </button>
  );
}
