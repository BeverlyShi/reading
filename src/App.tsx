import { useState } from 'react';
import './App.css';
import { BookshelfPage } from './pages/BookshelfPage';
import { ReaderPage } from './pages/ReaderPage';
import { VocabularyPage } from './pages/VocabularyPage';
import { KnowledgeGraphPage } from './pages/KnowledgeGraphPage';
import { DevSearchPage } from './pages/__DevSearchPage'; // 临时：BEV-41 验收，验收后删
import { Toaster } from '@/components/ui/sonner';
import { Library, BookMarked, Network, Search, Settings } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ApiKeySettingsDialog } from '@/components/ApiKeySettingsDialog';

// 临时：BEV-41 验收入口，仅开发环境显示，验收后连同 __DevSearchPage 一起删除
const DEV_SEARCH = import.meta.env.DEV;

type AppView =
  | { page: 'bookshelf' }
  | { page: 'reader'; bookId: string }
  | { page: 'vocabulary' }
  | { page: 'knowledgegraph' }
  | { page: 'devsearch' };

type TabbedPage = 'bookshelf' | 'vocabulary' | 'knowledgegraph' | 'devsearch';

function NavItem({
  icon,
  active,
  onClick,
  label,
}: {
  icon: React.ReactNode;
  active: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <div className="relative w-full flex justify-center py-0.5">
      {active && (
        <span className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-6 rounded-r-full bg-amber-500" />
      )}
      <button
        onClick={onClick}
        aria-label={label}
        className={cn(
          'w-9 h-9 flex items-center justify-center rounded-lg transition-colors duration-150',
          active
            ? 'bg-sidebar-accent text-sidebar-accent-foreground'
            : 'text-muted-foreground hover:bg-sidebar-accent/60 hover:text-sidebar-foreground'
        )}
      >
        {icon}
      </button>
    </div>
  );
}

function App() {
  const [view, setView] = useState<AppView>({ page: 'bookshelf' });
  const [apiSettingsOpen, setApiSettingsOpen] = useState(false);

  const isTabbed =
    view.page === 'bookshelf' ||
    view.page === 'vocabulary' ||
    view.page === 'knowledgegraph' ||
    view.page === 'devsearch';

  const activePage = isTabbed ? (view.page as TabbedPage) : null;

  return (
    <>
      {isTabbed && (
        <div className="flex flex-row h-screen bg-background select-none">
          {/* Left sidebar */}
          <nav className="w-[52px] h-full flex flex-col items-center pt-3 pb-3 shrink-0 border-r border-border/40 bg-sidebar">
            <div className="flex flex-col items-center gap-0.5 w-full px-1.5">
              <NavItem
                icon={<Library className="h-[18px] w-[18px]" />}
                active={activePage === 'bookshelf'}
                onClick={() => setView({ page: 'bookshelf' })}
                label="书架"
              />
              <NavItem
                icon={<BookMarked className="h-[18px] w-[18px]" />}
                active={activePage === 'vocabulary'}
                onClick={() => setView({ page: 'vocabulary' })}
                label="词库"
              />
              <NavItem
                icon={<Network className="h-[18px] w-[18px]" />}
                active={activePage === 'knowledgegraph'}
                onClick={() => setView({ page: 'knowledgegraph' })}
                label="知识图谱"
              />
              {DEV_SEARCH && (
                <NavItem
                  icon={<Search className="h-[18px] w-[18px]" />}
                  active={activePage === 'devsearch'}
                  onClick={() => setView({ page: 'devsearch' })}
                  label="检索验收"
                />
              )}
            </div>
            <div className="mt-auto w-full px-1.5">
              <NavItem
                icon={<Settings className="h-[18px] w-[18px]" />}
                active={apiSettingsOpen}
                onClick={() => setApiSettingsOpen(true)}
                label="API 设置"
              />
            </div>
          </nav>
          {/* Page content */}
          <div className="flex-1 min-w-0 overflow-hidden">
            {view.page === 'bookshelf' && (
              <BookshelfPage
                onOpenBook={id => setView({ page: 'reader', bookId: id })}
              />
            )}
            {view.page === 'vocabulary' && (
              <VocabularyPage />
            )}
            {view.page === 'knowledgegraph' && (
              <KnowledgeGraphPage />
            )}
            {view.page === 'devsearch' && (
              <DevSearchPage />
            )}
          </div>
        </div>
      )}
      <ApiKeySettingsDialog open={apiSettingsOpen} onOpenChange={setApiSettingsOpen} />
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
