import { RefreshCw, RotateCcw, Loader2, Maximize2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useMindmapStore } from '@/stores/mindmapStore';
import type { Book } from '@/types/book';

interface MindmapToolbarProps {
  book: Book;
  manualSync: () => void;
  onClose: () => void;
  onExpandFullscreen: () => void;
}

export function MindmapToolbar({ book, manualSync, onClose, onExpandFullscreen }: MindmapToolbarProps) {
  const meta                 = useMindmapStore(s => s.meta);
  const syncStatus           = useMindmapStore(s => s.syncStatus);
  const syncErrorMsg         = useMindmapStore(s => s.syncErrorMsg);
  const generationProgress   = useMindmapStore(s => s.generationProgress);
  const isAiRunning          = useMindmapStore(s => s.isAiRunning);
  const pendingRootSuggestion = useMindmapStore(s => s.pendingRootSuggestion);
  const processPendingBatches = useMindmapStore(s => s.processPendingBatches);
  const acceptRootSuggestion  = useMindmapStore(s => s.acceptRootSuggestion);
  const dismissRootSuggestion = useMindmapStore(s => s.dismissRootSuggestion);

  const running = syncStatus === 'running' || isAiRunning;

  function handleSync() {
    if (running) return;
    if (syncStatus === 'error') {
      processPendingBatches(book);
    } else {
      manualSync();
    }
  }

  const syncLabel =
    running ? '同步中…' :
    syncStatus === 'error' ? '重试' :
    '立即生成本章';

  return (
    <div className="flex flex-col shrink-0 border-b border-border/40">
      {/* Main toolbar row */}
      <div className="h-10 flex items-center px-3 gap-2">
        <span className="flex-1 text-xs font-medium text-foreground/70 truncate">
          {generationProgress ?? (meta?.bookType === 'knowledge' ? '知识类' : meta?.bookType === 'narrative' ? '叙事类' : '脑图')}
        </span>

        {/* Reorganize — disabled until full-text extraction is wired */}
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0 opacity-40 cursor-not-allowed"
          disabled
          title="重新整理（即将推出）"
        >
          <RotateCcw className="h-3.5 w-3.5" />
        </Button>

        {/* Expand fullscreen */}
        <Button
          variant="ghost"
          size="icon"
          className="h-7 w-7 shrink-0"
          title="展开全屏"
          onClick={onExpandFullscreen}
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </Button>

        {/* Sync */}
        <Button
          variant="ghost"
          size="icon"
          className={cn('h-7 w-7 shrink-0', syncStatus === 'error' && 'text-destructive')}
          disabled={running}
          title={syncLabel}
          onClick={handleSync}
        >
          {running
            ? <Loader2 className="h-3.5 w-3.5 animate-spin" />
            : <RefreshCw className="h-3.5 w-3.5" />
          }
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

      {/* Error banner */}
      {syncErrorMsg && (
        <div className="px-3 pb-2">
          <p className="text-[11px] text-destructive leading-snug">{syncErrorMsg}</p>
        </div>
      )}

      {/* Root suggestion banner */}
      {pendingRootSuggestion && (
        <div className="mx-3 mb-2 rounded-md border border-primary/30 bg-primary/8 px-3 py-2 text-xs">
          <p className="font-medium text-foreground/80 mb-1">AI 建议更新核心主张：</p>
          <p className="text-foreground/60 italic line-clamp-2">"{pendingRootSuggestion}"</p>
          <div className="flex gap-2 mt-2">
            <button
              className="text-primary font-medium hover:underline"
              onClick={acceptRootSuggestion}
            >
              接受
            </button>
            <button
              className="text-muted-foreground hover:underline"
              onClick={dismissRootSuggestion}
            >
              忽略
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
