import { useState } from 'react';
import './App.css';
import { BookshelfPage } from './pages/BookshelfPage';
import { CanvasWorkspacePage } from './pages/CanvasWorkspacePage';
import { useNavigationStack } from './hooks/useNavigationStack';
import { ReaderPage } from './pages/ReaderPage';
import { VocabularyPage } from './pages/VocabularyPage';
import { ProjectsPage } from './pages/ProjectsPage';
import { ProjectWorkspacePage } from './pages/ProjectWorkspacePage';
import { DevSearchPage } from './pages/__DevSearchPage'; // 临时：BEV-41 验收，验收后删
import { Toaster } from '@/components/ui/sonner';
import { Library, BookMarked, Search, Settings, FolderKanban } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ApiKeySettingsDialog } from '@/components/ApiKeySettingsDialog';

// 临时：BEV-41 验收入口，仅开发环境显示，验收后连同 __DevSearchPage 一起删除
const DEV_SEARCH = import.meta.env.DEV;

// reader.from = 返回去向来源（BEV-160）：'topics' 内容库主题 ｜ 'projects' 项目页 ｜ 'bookshelf' 内容库列表
type ReaderOrigin = 'topics' | 'projects' | 'bookshelf';
type AppView =
  | { page: 'bookshelf'; lens?: 'list' | 'topics' }
  | { page: 'reader'; bookId: string; projectId?: string; panorama?: boolean; from?: ReaderOrigin }
  // BEV-190：画布主壳。阶段一主题入口；阶段二单书入口（bookId = 进入即打开该书阅读面板）。
  // 进出走导航栈，返回回「来时那一屏」（评审决策 B）
  | { page: 'canvasWorkspace'; projectId: string; bookId?: string }
  | { page: 'projectWorkspace'; projectId: string }
  | { page: 'vocabulary' }
  | { page: 'projects' }
  | { page: 'devsearch' };

type TabbedPage = 'bookshelf' | 'vocabulary' | 'projects' | 'devsearch';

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
  // 轻量导航栈（BEV-190 / P0-3）：reset=切根 Tab、push=进入新屏、replace=原屏换参、back=回来时那一屏。
  // 阶段一：canvasWorkspace 全程走栈；reader 的 from 参数旧逻辑保持不动（阶段四清理时并入）。
  const nav = useNavigationStack<AppView>({ page: 'bookshelf' });
  const view = nav.current;
  const [apiSettingsOpen, setApiSettingsOpen] = useState(false);

  const isTabbed =
    view.page === 'bookshelf' ||
    view.page === 'vocabulary' ||
    view.page === 'projects' ||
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
                onClick={() => nav.reset({ page: 'bookshelf' })}
                label="书架"
              />
              <NavItem
                icon={<FolderKanban className="h-[18px] w-[18px]" />}
                active={activePage === 'projects'}
                onClick={() => nav.reset({ page: 'projects' })}
                label="项目"
              />
              <NavItem
                icon={<BookMarked className="h-[18px] w-[18px]" />}
                active={activePage === 'vocabulary'}
                onClick={() => nav.reset({ page: 'vocabulary' })}
                label="词库"
              />
              {DEV_SEARCH && (
                <NavItem
                  icon={<Search className="h-[18px] w-[18px]" />}
                  active={activePage === 'devsearch'}
                  onClick={() => nav.reset({ page: 'devsearch' })}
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
                initialLens={view.lens}
                // 内容库开书：带 projectId（从主题「进入项目」）→ 返回主题视图；普通开书 → 返回内容库列表
                onOpenBook={(id, projectId) => nav.push({ page: 'reader', bookId: id, projectId, panorama: !!projectId, from: projectId ? 'topics' : 'bookshelf' })}
                // BEV-190：主题「深入研究」→ 画布主壳（项目已由 TopicsView ensure）。
                // 先把栈里的内容库屏标记为主题视图，返回时停回主题分组（决策 B：回来时那一屏）
                onOpenTopicCanvas={projectId => {
                  nav.replace({ page: 'bookshelf', lens: 'topics' });
                  nav.push({ page: 'canvasWorkspace', projectId });
                }}
                // BEV-190 阶段二：点单本书 → 画布主壳 + 阅读面板已打开；返回停回来时的列表/主题视图
                onOpenBookCanvas={(projectId, bookId, lens) => {
                  nav.replace({ page: 'bookshelf', lens });
                  nav.push({ page: 'canvasWorkspace', projectId, bookId });
                }}
              />
            )}
            {view.page === 'vocabulary' && (
              <VocabularyPage />
            )}
            {view.page === 'projects' && (
              <ProjectsPage
                onOpenBook={(id, projectId) => nav.push({ page: 'reader', bookId: id, projectId, panorama: !!projectId, from: 'projects' })}
                onOpenProjectWorkspace={id => nav.push({ page: 'projectWorkspace', projectId: id })}
              />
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
          projectId={view.projectId}
          openPanorama={view.panorama}
          // 返回按来源去向（BEV-160）：主题进入 → 回内容库主题视图；项目页进入 → 回项目页；普通开书 → 回内容库列表
          onClose={() => nav.reset(
            view.from === 'topics' ? { page: 'bookshelf', lens: 'topics' }
              : view.from === 'projects' ? { page: 'projects' }
                : { page: 'bookshelf' }
          )}
          onSwitchBook={id => nav.replace({ page: 'reader', bookId: id, projectId: view.projectId, from: view.from })}
          onPromoted={pid => nav.replace({ page: 'reader', bookId: view.bookId, projectId: pid, from: view.from })}
        />
      )}
      {/* BEV-190 阶段一：主题 → 研究画布主壳。返回 = 弹栈回来时那一屏（评审决策 B） */}
      {view.page === 'canvasWorkspace' && (
        <CanvasWorkspacePage
          projectId={view.projectId}
          initialBookId={view.bookId}
          onBack={nav.back}
        />
      )}
      {view.page === 'projectWorkspace' && (
        <ProjectWorkspacePage
          projectId={view.projectId}
          onClose={() => nav.reset({ page: 'projects' })}
          onOpenBook={(id, projectId) => nav.push({ page: 'reader', bookId: id, projectId, from: 'projects' })}
        />
      )}
      <Toaster />
      {/* Dev-only 分支角标：多 worktree 并行开发时区分当前窗口属于哪个分支；生产构建不渲染 */}
      {import.meta.env.DEV && (
        <div
          className="fixed bottom-1.5 right-2 z-[9999] pointer-events-none select-none rounded bg-black/70 px-1.5 py-0.5 font-mono text-[10px] leading-none text-white/90"
          title="开发分支（仅 dev 显示）"
        >
          {import.meta.env.VITE_GIT_BRANCH || 'dev'}
        </div>
      )}
    </>
  );
}

export default App;
