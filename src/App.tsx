import { useEffect, useState } from 'react';
import './App.css';
import { BookshelfPage } from './pages/BookshelfPage';
import { CanvasWorkspacePage } from './pages/CanvasWorkspacePage';
import { useNavigationStack } from './hooks/useNavigationStack';
import { ReaderPage } from './pages/ReaderPage';
import { TranscriptReaderPage } from './pages/TranscriptReaderPage';
import { useBookStore } from './stores/bookStore';
import { ensureBookProject } from './services/projectService';
import { VocabularyPage } from './pages/VocabularyPage';
import { DevSearchPage } from './pages/__DevSearchPage'; // 临时：BEV-41 验收，验收后删
import { AgentLabPage } from './pages/AgentLabPage/AgentLabPage'; // dev-only：模型在环 agent 可观测 demo
import { Toaster } from '@/components/ui/sonner';
import { Library, BookMarked, Search, FlaskConical, Settings } from 'lucide-react';
import { cn } from '@/lib/utils';
import { ApiKeySettingsDialog } from '@/components/ApiKeySettingsDialog';
import { BranchSwitcher } from '@/components/dev/BranchSwitcher';
import { EvalPanel } from '@/components/dev/EvalPanel';
import { resumeUnfinishedAgentTasks } from '@/services/agentV2/appResume';
import { setResumeToastHandler, type ResumeDelivery } from '@/services/agentV2/resumeDelivery';
import { toast } from 'sonner';

// 临时：BEV-41 验收入口，仅开发环境显示，验收后连同 __DevSearchPage 一起删除
const DEV_SEARCH = import.meta.env.DEV;

type AppView =
  | { page: 'bookshelf'; lens?: 'list' | 'topics' }
  | { page: 'reader'; bookId: string }
  // BEV-190 / BEV-212：画布主壳。projectId 在 = 主题镜头（成员书全景）；projectId 缺、仅 bookId =
  // 单书镜头（未分类书也进工作台，阅读当主角 + 单书画布）。进出走导航栈，返回回「来时那一屏」（评审决策 B）
  | { page: 'canvasWorkspace'; projectId?: string; bookId?: string }
  | { page: 'vocabulary' }
  | { page: 'devsearch' }
  | { page: 'agentLab' };

type TabbedPage = 'bookshelf' | 'vocabulary' | 'devsearch' | 'agentLab';

/**
 * 恢复结果 toast 的跳转目标（P1-5）：conversationId 格式见 conversationKey.ts
 * （`book:<bookId>` / `project:<projectId>`），跳转目标统一为 canvasWorkspace——reader 页
 * 内嵌聊天的适配不在本期范围内。查不到书名不阻塞，toast 退化为通用句。
 */
function parseConversationTarget(conversationId: string): { view: AppView; bookTitle?: string } | null {
  if (conversationId.startsWith('book:')) {
    const bookId = conversationId.slice('book:'.length);
    if (!bookId) return null;
    const bookTitle = useBookStore.getState().books.find(b => b.id === bookId)?.title;
    return { view: { page: 'canvasWorkspace', bookId }, bookTitle };
  }
  if (conversationId.startsWith('project:')) {
    const projectId = conversationId.slice('project:'.length);
    if (!projectId) return null;
    return { view: { page: 'canvasWorkspace', projectId } };
  }
  return null;
}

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
        <span className="absolute left-0 top-1/2 -translate-y-1/2 w-[3px] h-6 rounded-r-full bg-brand" />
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
  // reader / canvasWorkspace 全程走栈：任何入口进入，返回都回「来时那一屏」（评审决策 B）。
  const nav = useNavigationStack<AppView>({ page: 'bookshelf' });
  const view = nav.current;
  const [apiSettingsOpen, setApiSettingsOpen] = useState(false);

  // P2-7 断点恢复编排：应用起来后跑一次（模块级布尔防重入，见 appResume.ts），扫未落终态的
  // agent 任务续跑/弹回挂起决策卡。DB 就绪判断内置在 listUnfinishedTasks 的读降级语义里，
  // 这里不需要额外等待信号。（BEV-379：V1 链路已退役，V2 是唯一链路，不再判链路开关。）
  // BEV-360：评测模式跳过——库里陈年未终态任务会在评测 app 启动时被批量复活，与评测题
  // 并发争抢模型调用、拉高单题耗时，其 trace 还会被记到当前评测题名下污染采集。
  //
  // P1-5：恢复的真实答案（answer）在没有对应会话面板开着时经 toast 上屏——nav 不是全局
  // store，只在本组件内，故把跳转回调注入 resumeDelivery 服务层（同 summaryHealth 的连线
  // 方式）。handler 注册与注销要与 effect 生命周期配对；nav.push 是 useCallback 稳定引用，
  // 直接放依赖数组不会让恢复调用重跑。
  useEffect(() => {
    if (import.meta.env.VITE_INVESTMENT_COVERAGE_EVALS !== '1') {
      setResumeToastHandler((d: ResumeDelivery) => {
        const target = parseConversationTarget(d.conversationId);
        toast('有一条中断的回答已续跑完成', {
          description: target?.bookTitle ? `《${target.bookTitle}》` : undefined,
          duration: 10000,
          action: target ? { label: '查看', onClick: () => nav.push(target.view) } : undefined,
        });
      });
      void resumeUnfinishedAgentTasks();
    }
    return () => setResumeToastHandler(null);
  }, [nav.push]);

  const isTabbed =
    view.page === 'bookshelf' ||
    view.page === 'vocabulary' ||
    view.page === 'devsearch' ||
    view.page === 'agentLab';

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
              {import.meta.env.DEV && (
                <NavItem
                  icon={<FlaskConical className="h-[18px] w-[18px]" />}
                  active={activePage === 'agentLab'}
                  onClick={() => nav.reset({ page: 'agentLab' })}
                  label="Agent Lab"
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
                // BEV-246：内容库开未分类书 → 先确保它「自己的」单成员主题项目，再进统一画布（project 镜头）。
                // 散书 = 只含自己一本的主题；老节点经并入闸门实时显示，零迁移。返回弹栈回来时那一屏。
                onOpenBook={async id => {
                  const title = useBookStore.getState().books.find(b => b.id === id)?.title ?? '';
                  const projectId = await ensureBookProject(id, title);
                  nav.push({ page: 'canvasWorkspace', projectId, bookId: id });
                }}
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
            {view.page === 'devsearch' && (
              <DevSearchPage />
            )}
            {view.page === 'agentLab' && (
              <AgentLabPage />
            )}
          </div>
        </div>
      )}
      <ApiKeySettingsDialog open={apiSettingsOpen} onOpenChange={setApiSettingsOpen} />
      {view.page === 'reader' && (
        // BEV-217：全屏阅读按格式分流——transcript 走转写阅读器，其余走 epub/pdf/article 阅读器
        <FullReader bookId={view.bookId} onClose={nav.back} />
      )}
      {/* BEV-190 阶段一：主题 → 研究画布主壳。返回 = 弹栈回来时那一屏（评审决策 B） */}
      {view.page === 'canvasWorkspace' && (
        <CanvasWorkspacePage
          // 切到其他主题用 nav.replace 换 projectId（横跳，不入栈）；key 跟随确保整树重挂、范围/阅读态重置
          key={view.projectId ?? view.bookId ?? 'ws'}
          projectId={view.projectId}
          initialBookId={view.bookId}
          onBack={nav.back}
          onSwitchProject={pid => nav.replace({ page: 'canvasWorkspace', projectId: pid })}
        />
      )}
      <Toaster />
      {/* Dev-only 分支角标：多 worktree 并行开发时区分当前窗口属于哪个分支；预览 app 里可点击切分支；生产构建不渲染 */}
      {import.meta.env.DEV && <BranchSwitcher />}
      {/* Dev-only 评测面板：应用内触发投资覆盖评测、实时进度；题目可经 AppData override 更换 */}
      {import.meta.env.DEV && <EvalPanel />}
    </>
  );
}

/** 全屏阅读路由按内容格式分流（BEV-217）：transcript → 转写阅读器；其余 → 通用阅读器。 */
function FullReader({ bookId, onClose }: { bookId: string; onClose: () => void }) {
  const isTranscript = useBookStore(s => s.books.find(b => b.id === bookId)?.format === 'transcript');
  return isTranscript
    ? <TranscriptReaderPage bookId={bookId} onClose={onClose} />
    : <ReaderPage bookId={bookId} onClose={onClose} />;
}

export default App;
