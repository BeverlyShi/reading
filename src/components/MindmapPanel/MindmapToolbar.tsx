import { ChevronsDownUp, ChevronsUpDown, Loader2, Maximize2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useMindmapStore } from '@/stores/mindmapStore';
import type { OutlineExpandMode } from './MindmapOutline';

interface MindmapToolbarProps {
  activePanel: 'mindmap' | 'chat';
  outlineExpandMode: OutlineExpandMode;
  onOutlineExpandModeChange: (mode: OutlineExpandMode) => void;
  onClose: () => void;
  onExpandFullscreen: () => void;
}

export function MindmapToolbar({
  activePanel,
  outlineExpandMode,
  onOutlineExpandModeChange,
  onClose,
  onExpandFullscreen,
}: MindmapToolbarProps) {
  const isAnalysisRunning = useMindmapStore((s) => s.isAnalysisRunning);
  const phase1Progress    = useMindmapStore((s) => s.phase1Progress);
  const phase2Progress    = useMindmapStore((s) => s.phase2Progress);
  const bookStatus        = useMindmapStore((s) => s.bookStatus);

  // 进度文本
  let progressText: string | null = null;
  if (phase1Progress && !bookStatus?.phase1Done) {
    progressText = `标注句子 ${phase1Progress.done}/${phase1Progress.total} 章`;
  } else if (phase2Progress && !bookStatus?.phase2Done) {
    progressText = `分析论点 ${phase2Progress.done}/${phase2Progress.total} 章`;
  }

  return (
    <div className="flex flex-col shrink-0 border-b border-border/40">
      {/* Main toolbar row */}
      <div className="h-10 flex items-center px-3 gap-2">
        <span className="text-xs font-medium text-foreground/70 truncate">
          {activePanel === 'mindmap' ? (progressText ?? '大纲') : '问答'}
        </span>

        {activePanel === 'mindmap' && (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0"
            title={outlineExpandMode === 'all' ? '折叠全部' : '展开全部'}
            onClick={() =>
              onOutlineExpandModeChange(outlineExpandMode === 'all' ? 'level1' : 'all')
            }
          >
            {outlineExpandMode === 'all'
              ? <ChevronsDownUp className="h-3.5 w-3.5" />
              : <ChevronsUpDown className="h-3.5 w-3.5" />}
          </Button>
        )}

        <span className="flex-1" />

        {/* AI 运行指示器 */}
        {isAnalysisRunning && (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground shrink-0" />
        )}

        {/* Expand fullscreen */}
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          title="展开全屏"
          disabled={activePanel !== 'mindmap'}
          onClick={onExpandFullscreen}
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </Button>

        {/* Close panel */}
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          onClick={onClose}
        >
          <span className="text-sm leading-none">✕</span>
        </Button>
      </div>

      {/* 进度条（处理中时显示）*/}
      {(phase1Progress || phase2Progress) &&
        !(bookStatus?.phase1Done && bookStatus?.phase2Done) && (
          <div className="px-3 pb-2">
            <div className="h-0.5 w-full rounded-full bg-border overflow-hidden">
              <div
                className={cn(
                  'h-full rounded-full bg-primary/60 transition-all duration-500',
                )}
                style={{
                  width: phase2Progress
                    ? `${Math.round((phase2Progress.done / Math.max(phase2Progress.total, 1)) * 100)}%`
                    : phase1Progress
                    ? `${Math.round((phase1Progress.done / Math.max(phase1Progress.total, 1)) * 100)}%`
                    : '0%',
                }}
              />
            </div>
          </div>
        )}
    </div>
  );
}
