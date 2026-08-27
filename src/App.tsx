import { useCallback, useEffect, useRef, useState } from 'react';
import './App.css';
import { CanvasWorkspacePage } from './pages/CanvasWorkspacePage';
import { WikiPage } from './pages/WikiPage';
import { useNavigationStack } from './hooks/useNavigationStack';
import { useBookStore } from './stores/bookStore';
import { useWikiStore } from './stores/wikiStore';
import { ensureBookProject, promoteTopicToProject } from './services/projectService';
import { PanelLeftOpen } from 'lucide-react';
import { Toaster } from '@/components/ui/sonner';
import { Button } from '@/components/ui/button';
import { ApiKeySettingsDialog } from '@/components/ApiKeySettingsDialog';
import { ImportModal } from '@/components/ImportModal';
import { LibrarySidebar } from '@/components/LibrarySidebar';
import { BranchSwitcher } from '@/components/dev/BranchSwitcher';
import { EvalPanel } from '@/components/dev/EvalPanel';
import { GlobalAgentDock } from '@/components/ChatPanel/GlobalAgentDock';
import { GlobalAgentLauncher } from '@/components/ChatPanel/GlobalAgentLauncher';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { resumeUnfinishedAgentTasks } from '@/services/agentV2/appResume';
import { setResumeToastHandler, type ResumeDelivery } from '@/services/agentV2/resumeDelivery';
import { initExtensionImportListener } from '@/services/extensionImportService';
import { initMcpBridgeListener } from '@/services/mcpBridgeService';
import { toast } from 'sonner';

// 界面重构 · 批1：单界面壳——常驻内容库侧栏 + 主舞台。主舞台默认空白，
// 点主题开主题画布、点书开「主题画布 + 阅读栏」；多 tab（书架/词库/检索验收/Skill Lab）整体退役。
type AppView =
  | { page: 'home' }
  // BEV-190 / BEV-212：画布主壳。projectId 在 = 主题镜头（成员书全景）；projectId 缺、仅 bookId =
  // 单书镜头（未分类书也进工作台，阅读当主角 + 单书画布）。进出走导航栈，返回回「来时那一屏」（评审决策 B）
  // 阅读栏改版：独立整屏阅读路由已退役——书一律在画布工作台里以阅读栏形态打开。
  | { page: 'canvasWorkspace'; projectId?: string; bookId?: string; readerSeq?: number }
  // wiki 区域 · 批1：自选磁盘目录里的一页 markdown（rel = 相对 wiki 根的路径）。
  // 同样走导航栈：从哪进来返回哪去。
  | { page: 'wiki'; rel: string };

const SIDEBAR_COLLAPSED_KEY = 'librarySidebar.collapsed';

/** 主舞台空白态：素净占位 + 导入入口。全局 Agent 环境沿用旧内容库页的 bookshelf 语义 */
function HomeStage({ onImport }: { onImport: () => void }) {
  useEffect(() => {
    useAgentShellStore.getState().publishEnv({ kind: 'bookshelf' });
    return () => useAgentShellStore.getState().clearEnv();
  }, []);
  return (
    <div data-tauri-drag-region className="flex h-full flex-col items-center justify-center gap-4 bg-background">
      <p className="text-sm text-muted-foreground">从左侧选择一个主题进入画布，或点选一本书开始阅读</p>
      <Button variant="outline" size="sm" onClick={onImport}>导入内容</Button>
    </div>
  );
}

function App() {
  // 轻量导航栈（BEV-190 / P0-3）：push=进入新屏、replace=原屏换参、back=回来时那一屏。
  // 栈底恒为空白主舞台；canvasWorkspace 全程走栈，返回都回「来时那一屏」（评审决策 B）。
  const nav = useNavigationStack<AppView>({ page: 'home' });
  const view = nav.current;
  // 点书序号（见 openBookFromSidebar）：只用来把「又点了一次同一本书」变成一次真实的 view 变化
  const readerSeqRef = useRef(0);
  const [apiSettingsOpen, setApiSettingsOpen] = useState(false);
  // 导入面板：侧栏「＋」与空白态「导入内容」共用同一个实例
  const [importOpen, setImportOpen] = useState(false);
  // 侧栏收起态（跨会话记住）：收起后主舞台左侧只留一条容展开按钮的窄边
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1',
  );
  const collapseSidebar = useCallback((v: boolean) => {
    setSidebarCollapsed(v);
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, v ? '1' : '0');
  }, []);

  // P2-7 断点恢复编排：应用起来后跑一次（模块级布尔防重入，见 appResume.ts），扫未落终态的
  // agent 任务续跑/弹回挂起决策卡。DB 就绪判断内置在 listUnfinishedTasks 的读降级语义里，
  // 这里不需要额外等待信号。（BEV-379：V1 链路已退役，V2 是唯一链路，不再判链路开关。）
  // BEV-360：评测模式跳过——库里陈年未终态任务会在评测 app 启动时被批量复活，与评测题
  // 并发争抢模型调用、拉高单题耗时，其 trace 还会被记到当前评测题名下污染采集。
  //
  // P1-5：恢复的真实答案（answer）在没有对应会话面板开着时经 toast 上屏。
  // 跨主题连续时间线（B 块）后会话不按书/主题分片（默认 Session 即 DEFAULT_SESSION_ID），conversationId 里
  // 不再含书/主题信息，「查看」也就无处可跳——只把助手浮层打开，回答就在面板的时间线里。
  useEffect(() => {
    if (import.meta.env.VITE_INVESTMENT_COVERAGE_EVALS !== '1') {
      setResumeToastHandler((_d: ResumeDelivery) => {
        toast('有一条中断的回答已续跑完成', {
          duration: 10000,
          action: {
            label: '查看',
            onClick: () => useAgentShellStore.getState().openPanel(),
          },
        });
      });
      void resumeUnfinishedAgentTasks();
    }
    return () => setResumeToastHandler(null);
  }, []);

  // 浏览器插件导入：全局只挂一次监听（模块级防重，见 extensionImportService），
  // 收到正文即走既有文章导入链路入库，与当前在哪一屏无关。
  useEffect(() => { initExtensionImportListener(); }, []);

  // MCP 工具调用：同上，全局只挂一次监听（模块级防重，见 mcpBridgeService），
  // 收到调用即执行对应工具并把结果回传 Rust，由它写回薄桥的 HTTP 应答。
  useEffect(() => { initMcpBridgeListener(); }, []);

  // 书架打开一本书的那条路（ensure project → 画布工作台 + 阅读面板已打开）复用给
  // 助手浮层里的「对话内导入」书卡片：面板挂在导航栈外面，只能由这里回调注入。
  const openBookFromChat = useCallback(async (bookId: string) => {
    const title = useBookStore.getState().books.find(b => b.id === bookId)?.title ?? '';
    const projectId = await ensureBookProject(bookId, title);
    nav.push({ page: 'canvasWorkspace', projectId, bookId });
  }, [nav]);

  useEffect(
    () => useAgentShellStore.getState().registerBookOpen(id => { void openBookFromChat(id); }),
    [openBookFromChat],
  );

  // 侧栏点书 → 该书所属主题的画布 + 这本书的阅读栏（阅读栏改版：整屏阅读路由退役）。
  // 书有主题 → 复用主题项目（与「点主题」落到同一个项目，不会另开一份）；未整理的散书 → 单书项目。
  // transcript 未转写完成时无正文可读，沿用旧内容库的提示，不进空阅读器。
  // 已经停在画布工作台时换书 = 横跳（replace，不入栈），返回仍回来时那一屏。
  const openBookFromSidebar = useCallback(async (bookId: string) => {
    const book = useBookStore.getState().books.find(b => b.id === bookId);
    if (!book) return;
    if (book.format === 'transcript' && !book.transcriptReady) {
      toast('转写完成后即可阅读');
      return;
    }
    try {
      const projectId = book.topicId
        ? (await promoteTopicToProject(book.topicId)).id
        : await ensureBookProject(bookId, book.title);
      // readerSeq：同一本书被再点一次（上次顺手把阅读栏关了）也得能重新召回——
      // 参数一模一样的 replace 不会让画布壳感知到任何变化，故每次点书都递增一个序号。
      readerSeqRef.current += 1;
      const next = {
        page: 'canvasWorkspace' as const, projectId, bookId, readerSeq: readerSeqRef.current,
      };
      if (view.page === 'canvasWorkspace') nav.replace(next); else nav.push(next);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '打开失败，请重试');
    }
  }, [nav, view.page]);

  // 侧栏点主题 → 主题画布；同理，画布之间横跳用 replace（不入栈）
  const openTopicFromSidebar = useCallback((projectId: string) => {
    const next = { page: 'canvasWorkspace', projectId } as const;
    if (view.page === 'canvasWorkspace') nav.replace(next); else nav.push(next);
  }, [nav, view.page]);

  // 侧栏点 wiki 文件 → wiki 页；wiki 页之间换文件同属横跳（replace，不入栈）。
  // 正编辑着没保存就换文件：确认一次再丢（页面自己的返回按钮同款确认，见 WikiPage）
  const openWikiFromSidebar = useCallback((rel: string) => {
    if (view.page === 'wiki') {
      if (useWikiStore.getState().dirty && !window.confirm('有未保存的修改，确定离开吗？')) return;
      nav.replace({ page: 'wiki', rel });
    } else {
      nav.push({ page: 'wiki', rel });
    }
  }, [nav, view.page]);

  return (
    <>
      {/* 停靠让位层：Agent 吸附成侧栏时，正文整体被 --agent-dock-l / --agent-dock-r 挤窄（见 App.css）。
          悬浮球 / 面板 / Toaster / dev 组件都是 fixed，留在这层外面，不该吃这份 padding。 */}
      <div className="agent-dock-inset">
        <div className="flex flex-row h-screen bg-background">
          {/* 常驻内容库侧栏：主题树 / 书籍列表 / 搜索 / 导入 / 收起 */}
          <LibrarySidebar
            collapsed={sidebarCollapsed}
            onCollapse={() => collapseSidebar(true)}
            activeProjectId={view.page === 'canvasWorkspace' ? view.projectId : undefined}
            activeBookId={view.page === 'canvasWorkspace' ? view.bookId : undefined}
            onImport={() => setImportOpen(true)}
            onOpenSettings={() => setApiSettingsOpen(true)}
            // 主题 → 主题画布（项目已由侧栏 ensure）。返回弹栈回来时那一屏（评审决策 B）
            onOpenTopicCanvas={openTopicFromSidebar}
            onOpenBook={openBookFromSidebar}
            activeWikiRel={view.page === 'wiki' ? view.rel : undefined}
            onOpenWikiPage={openWikiFromSidebar}
            // 删掉的正是舞台上开着的书/主题：清栈回空白态（栈里还留着指向已删对象的旧屏，不能只 back）
            onGoHome={() => nav.reset({ page: 'home' })}
          />
          {/* 收起后左上角浮出的展开按钮；主舞台让出一条 36px 窄边，免得压住各页自己的顶栏按钮。
              pt-8 = 让开 macOS overlay 标题栏的红绿灯（窗口左上角，按钮排到它下方） */}
          {sidebarCollapsed && (
            <div className="w-9 h-full shrink-0 pt-8 flex justify-center">
              <button
                onClick={() => collapseSidebar(false)}
                title="展开侧栏"
                className="w-7 h-7 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
              >
                <PanelLeftOpen className="h-4 w-4" />
              </button>
            </div>
          )}
          {/* 主舞台：空白态 / 主题画布 / 阅读器 */}
          <main className="flex-1 min-w-0 h-full overflow-hidden">
            {view.page === 'home' && <HomeStage onImport={() => setImportOpen(true)} />}
            {/* BEV-190 阶段一：主题/书 → 研究画布主壳。返回 = 弹栈回来时那一屏（评审决策 B） */}
            {view.page === 'canvasWorkspace' && (
              <CanvasWorkspacePage
                // 切到其他主题用 nav.replace 换 projectId（横跳，不入栈）；key 跟随确保整树重挂、范围/阅读态重置。
                // 同主题内换书刻意不进 key：画布不该为了换本书重挂一次（视口、加载全丢），改书走 readerSeq 信号。
                key={view.projectId ?? view.bookId ?? 'ws'}
                projectId={view.projectId}
                initialBookId={view.bookId}
                readerSeq={view.readerSeq}
                sidebarCollapsed={sidebarCollapsed}
                onBack={nav.back}
              />
            )}
            {/* wiki 区域 · 批1：一页 markdown 的阅读/编辑。key 跟随 rel，换文件整页重挂 */}
            {view.page === 'wiki' && (
              <WikiPage key={view.rel} rel={view.rel} onBack={nav.back} />
            )}
          </main>
        </div>
      </div>
      <ImportModal open={importOpen} onOpenChange={setImportOpen} />
      <ApiKeySettingsDialog open={apiSettingsOpen} onOpenChange={setApiSettingsOpen} />
      {/* 全局 Agent：书架 / 画布工作台 / 全屏阅读共用同一枚悬浮球与同一块浮层面板。
          内容常驻挂载（关闭只是隐藏），跑着的一轮问答不会因为换屏或关面板而丢。 */}
      <GlobalAgentDock />
      <GlobalAgentLauncher />
      <Toaster />
      {/* Dev-only 分支角标：多 worktree 并行开发时区分当前窗口属于哪个分支；预览 app 里可点击切分支；生产构建不渲染 */}
      {import.meta.env.DEV && <BranchSwitcher />}
      {/* Dev-only 评测面板：应用内触发投资覆盖评测、实时进度；题目可经 AppData override 更换 */}
      {import.meta.env.DEV && <EvalPanel />}
    </>
  );
}

export default App;
