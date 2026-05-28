import { useState } from 'react';
import './App.css';
import { BookshelfPage } from './pages/BookshelfPage';
import { ReaderPage } from './pages/ReaderPage';
import { VocabularyPage } from './pages/VocabularyPage';
import { Toaster } from '@/components/ui/sonner';
import { Library, BookMarked } from 'lucide-react';
import { cn } from '@/lib/utils';

type AppView =
  | { page: 'bookshelf' }
  | { page: 'reader'; bookId: string }
  | { page: 'vocabulary' };

function App() {
  const [view, setView] = useState<AppView>({ page: 'bookshelf' });

  const isTabbed = view.page === 'bookshelf' || view.page === 'vocabulary';

  return (
    <>
      {isTabbed && (
        <div className="flex flex-col h-screen bg-background select-none">
          <div className="flex-1 min-h-0 overflow-hidden">
            {view.page === 'bookshelf' && (
              <BookshelfPage
                onOpenBook={id => setView({ page: 'reader', bookId: id })}
              />
            )}
            {view.page === 'vocabulary' && (
              <VocabularyPage />
            )}
          </div>
          {/* Bottom tab bar */}
          <div className="h-12 flex items-center shrink-0 border-t border-border/40 bg-background">
            <button
              onClick={() => setView({ page: 'bookshelf' })}
              className={cn(
                'flex-1 h-full flex flex-col items-center justify-center gap-0.5 transition-colors',
                view.page === 'bookshelf' ? 'text-primary' : 'text-muted-foreground hover:text-foreground/70'
              )}
            >
              <Library className="h-[18px] w-[18px]" />
              <span className="text-[10px] font-medium">书架</span>
            </button>
            <button
              onClick={() => setView({ page: 'vocabulary' })}
              className={cn(
                'flex-1 h-full flex flex-col items-center justify-center gap-0.5 transition-colors',
                view.page === 'vocabulary' ? 'text-primary' : 'text-muted-foreground hover:text-foreground/70'
              )}
            >
              <BookMarked className="h-[18px] w-[18px]" />
              <span className="text-[10px] font-medium">词库</span>
            </button>
          </div>
        </div>
      )}
      {view.page === 'reader' && (
        <ReaderPage
          bookId={view.bookId}
          onClose={() => setView({ page: 'bookshelf' })}
        />
      )}
      <Toaster />
    </>
  );
}

export default App;
