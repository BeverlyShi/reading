import { useEffect, useState } from 'react';
import { ChevronLeft, Trash2, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';
import { useTranslationStore } from '@/stores/translationStore';
import { useBookStore } from '@/stores/bookStore';
import type { Translation } from '@/types/translation';

interface VocabularyPageProps {
  onClose: () => void;
}

function TranslationCard({
  translation,
  bookTitle,
}: {
  translation: Translation;
  bookTitle?: string;
}) {
  const { remove } = useTranslationStore();
  const [flipped, setFlipped] = useState(false);

  return (
    <div
      className={cn(
        'rounded-xl border border-border/40 p-3.5 cursor-pointer transition-colors select-none',
        'hover:bg-muted/30 active:bg-muted/50',
      )}
      onClick={() => setFlipped(f => !f)}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex-1 min-w-0 space-y-1">
          {flipped ? (
            <p className="text-sm font-medium text-primary animate-in fade-in duration-150">
              {translation.targetText}
            </p>
          ) : (
            <p className="text-sm font-medium leading-snug">{translation.sourceText}</p>
          )}

          {!flipped && translation.contextSentence && translation.highlightType === 'word' && (
            <p className="text-[11px] text-muted-foreground leading-snug line-clamp-2">
              {translation.contextSentence.slice(0, 100)}
            </p>
          )}

          <div className="flex items-center gap-1.5 pt-0.5">
            {bookTitle && (
              <span className="text-[10px] text-muted-foreground/60 truncate max-w-[160px]">
                {bookTitle}
              </span>
            )}
            <span className="text-[10px] text-muted-foreground/40 ml-auto shrink-0">
              {flipped ? (
                <span className="flex items-center gap-1">
                  <RotateCcw className="h-2.5 w-2.5" /> 点击查看原文
                </span>
              ) : '点击查看译文'}
            </span>
          </div>
        </div>

        <Button
          variant="ghost"
          size="icon"
          className="h-6 w-6 shrink-0 text-muted-foreground/50 hover:text-destructive"
          onClick={e => { e.stopPropagation(); remove(translation.id); }}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}

export function VocabularyPage({ onClose }: VocabularyPageProps) {
  const { allTranslations, loadAllTranslations } = useTranslationStore();
  const { books } = useBookStore();

  useEffect(() => { loadAllTranslations(); }, [loadAllTranslations]);

  const bookMap = Object.fromEntries(books.map(b => [b.id, b.title]));

  return (
    <div className="flex flex-col h-screen bg-background select-none">
      {/* Title bar */}
      <div
        data-tauri-drag-region
        className="h-11 flex items-center relative shrink-0 border-b border-border/40 px-3"
      >
        <div className="flex gap-1.5 items-center shrink-0">
          <div className="w-3 h-3 rounded-full bg-[#ff5f57]" />
          <div className="w-3 h-3 rounded-full bg-[#febc2e]" />
          <div className="w-3 h-3 rounded-full bg-[#28c840]" />
        </div>
        <Button variant="ghost" size="icon" className="h-7 w-7 ml-1 shrink-0" onClick={onClose}>
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="absolute inset-x-0 flex items-center justify-center pointer-events-none">
          <span className="text-sm font-medium text-foreground/80">词库</span>
        </div>
        <span className="absolute right-3 text-xs text-muted-foreground">
          {allTranslations.length} 条
        </span>
      </div>

      {/* List */}
      <ScrollArea className="flex-1 min-h-0">
        {allTranslations.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 mt-32 text-muted-foreground">
            <p className="text-sm">还没有保存的翻译</p>
            <p className="text-xs opacity-60">阅读时划选文本并点击「收藏」</p>
          </div>
        ) : (
          <div className="p-4 space-y-2">
            {allTranslations.map(t => (
              <TranslationCard
                key={t.id}
                translation={t}
                bookTitle={bookMap[t.bookId]}
              />
            ))}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}
