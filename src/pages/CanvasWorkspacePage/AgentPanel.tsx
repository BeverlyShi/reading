/**
 * AgentPanel — 右侧 Agent 栏（ChatPanel + 拖宽手柄，纯视图组件）
 *
 * 从 CanvasWorkspacePage 拆离，接收 state 与 handler 作 props。
 * 无成员书时渲「去导入」引导态（BEV-240）。拖宽落库同 ReaderDrawer：内部持有 ref + savePanelWidthByKey。
 */

import { useRef } from 'react';
import { Sparkles, Plus } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ResizeHandle } from '@/components/ResizeHandle';
import { ChatPanel } from '@/components/ChatPanel/ChatPanel';
import { savePanelWidthByKey } from '@/services/bookService';
import type { CanvasScope } from '@/services/canvasService';
import type { Citation, ResearchScope } from '@/services/aiChatService';
import type { Book } from '@/types/book';

interface AgentPanelProps {
  agentOpen: boolean;
  agentWidth: number;
  agentWidthKey: string;
  agentDefault: number;
  clampAgentWidth: (w: number) => number;
  resizing: boolean;
  /** 对话锚点书；无成员书时 undefined → 渲导入引导态 */
  chatBook: Book | undefined;
  canvasScope: CanvasScope;
  /** 研究范围（喂 Agent 情境感知；单书镜头 undefined） */
  researchScope: ResearchScope | undefined;
  onResize: (w: number) => void;
  onReset: (w: number) => void;
  onActiveChange: (resizing: boolean) => void;
  onJumpToCitation: (c: Citation) => void;
  onImport: () => void;
}

export function AgentPanel({
  agentOpen, agentWidth, agentWidthKey, agentDefault, clampAgentWidth,
  resizing, chatBook, canvasScope, researchScope, onResize, onReset, onActiveChange,
  onJumpToCitation, onImport,
}: AgentPanelProps) {
  const agentWidthRef = useRef(agentWidth);
  agentWidthRef.current = agentWidth;

  return (
    <>
      {/* Agent 栏拖宽手柄（在 Agent 栏左侧，向左拖变宽；优先压画布、不挤阅读面板，松手落库） */}
      {agentOpen && (
        <ResizeHandle
          panel="right"
          // 手柄零占位（w-0）：画布直接贴上面板发丝线，边界不留任何色带；
          // 拖拽靠手柄自带的 ±8px 隐形命中区，悬停显形线正落在发丝线上
          className="w-0"
          width={agentWidth}
          onResize={onResize}
          onCommit={() => savePanelWidthByKey(agentWidthKey, agentWidthRef.current)}
          onReset={() => {
            const w = clampAgentWidth(agentDefault);
            onReset(w);
            savePanelWidthByKey(agentWidthKey, w);
          }}
          onActiveChange={onActiveChange}
          clamp={clampAgentWidth}
        />
      )}

      {/* 右：Agent（ChatPanel，书锚点；无成员书时给占位） */}
      <div
        className={cn(
          // Agent 面板重设计：恢复左侧发丝线立容器感（推翻 BEV-226「不靠线分栏」，产品已批准）
          'shrink-0 bg-background overflow-hidden flex flex-col border-l border-border/60',
          !resizing && 'transition-[width] duration-200 ease-in-out',
        )}
        style={{ width: agentOpen ? clampAgentWidth(agentWidth) : 0 }}
      >
        <div style={{ width: clampAgentWidth(agentWidth) }} className="h-full flex flex-col">
          {chatBook || researchScope ? (
            // 空主题（无成员书）也照常开对话：researchScope 在，会话锚在项目上，
            // Agent 走 search_web / 通用知识作答，导入引导降级进 ChatPanel 空状态。
            <ChatPanel initialContext={null} book={chatBook} currentChapter="" canvasScope={canvasScope} researchScope={researchScope} onJumpToCitation={onJumpToCitation} onImport={onImport} />
          ) : (
            // 既无书也无主题（单书镜头下书还没就位）：保留 BEV-240 的「去导入」引导态。
            <div className="flex-1 flex flex-col items-center justify-center px-7 text-center gap-4">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                <Sparkles className="h-6 w-6" />
              </div>
              <div className="space-y-1.5">
                <p className="text-sm font-medium text-foreground">这个主题还没有素材</p>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  导入一本书或一篇文章，<br />我就能陪你一起把它研究透。
                </p>
              </div>
              <Button size="sm" className="gap-1.5" onClick={onImport}>
                <Plus className="h-4 w-4" /> 去导入内容
              </Button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
