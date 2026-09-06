import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import './App.css';
import { FullScreenReaderPage } from './pages/FullScreenReaderPage';
import { WikiPage } from './pages/WikiPage';
import { QuestionsPage } from './pages/QuestionsPage';
import { LibraryPage } from './pages/LibraryPage';
import { MaterialsPage } from './pages/MaterialsPage';
import { OutputPage } from './pages/OutputPage';
import { OutputDocPage } from './pages/OutputDocPage';
import { useNavigationStack } from './hooks/useNavigationStack';
import { useBookStore } from './stores/bookStore';
import { useWikiStore } from './stores/wikiStore';
import { Toaster } from '@/components/ui/sonner';
import { ApiKeySettingsDialog } from '@/components/ApiKeySettingsDialog';
import { OnboardingKeyDialog } from '@/components/OnboardingKeyDialog';
import { ImportModal } from '@/components/ImportModal';
import { NAV_RAIL_WIDTH, NavRail, type TabKey } from '@/components/NavRail';
import { AppTopBar } from '@/components/AppTopBar';
import { BranchSwitcher } from '@/components/dev/BranchSwitcher';
import { EvalPanel } from '@/components/dev/EvalPanel';
import { GlobalAgentDock } from '@/components/ChatPanel/GlobalAgentDock';
import { GlobalAgentLauncher } from '@/components/ChatPanel/GlobalAgentLauncher';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { resumeUnfinishedAgentTasks } from '@/services/agentV2/appResume';
import { setResumeToastHandler, type ResumeDelivery } from '@/services/agentV2/resumeDelivery';
import { initExtensionImportListener } from '@/services/extensionImportService';
import { initMcpBridgeListener } from '@/services/mcpBridgeService';
import { isOutputRel } from '@/services/output/outputService';
import { confirmDialog } from '@/lib/nativeDialog';
import { toast } from 'sonner';

// 问题导向知识库 · 批1a：四 tab 应用壳——左栏纯导航（问题/书库/资料/输出），内容全在正文区展开。
// 详情页（整屏阅读 / wiki 页 / 输出文档）同样走导航栈，返回回来时那一屏。
type AppView =
  // tab 主视图；library 可带 topicId 进二级（string = 某主题，null = 未整理，缺省 = 一级）
  | { page: 'tab'; tab: TabKey; topicId?: string | null }
  // 知识库改造 · 批0a：整屏阅读。点书不再寄生在画布的阅读栏里，阅读自己就是一屏。
  // topicId = 从哪个主题点进来的（string = 某主题，null = 未整理，缺省 = 无主题上下文），
  // 顶栏面包屑「书库 / 主题名 / 书名」靠它回跳。
  | { page: 'reader'; bookId: string; topicId?: string | null }
  // wiki 区域 · 批1：自选磁盘目录里的一页 markdown（rel = 相对 wiki 根的路径）。
  // 同样走导航栈：从哪进来返回哪去。
  | { page: 'wiki'; rel: string }
  // 输出 tab · 批1：一篇自己写的文档，同样是 wiki 根里的 markdown（`输出/` 下）。
  | { page: 'outputDoc'; rel: string };

const SIDEBAR_COLLAPSED_KEY = 'librarySidebar.collapsed';

function App() {
  // 轻量导航栈（BEV-190 / P0-3）：push=进入新屏、replace=原屏换参、back=回来时那一屏。
  // 栈底恒为问题 tab；tab 之间横跳走 replace（不压栈），阅读屏/wiki 页 push 进来，
  // 返回都回「来时那一屏」（评审决策 B）。
  const nav = useNavigationStack<AppView>({ page: 'tab', tab: 'questions' });
  const view = nav.current;
  const [apiSettingsOpen, setApiSettingsOpen] = useState(false);
  // 导入面板：侧栏「＋」与空白态「导入内容」共用同一个实例
  const [importOpen, setImportOpen] = useState(false);
  // 导航栏收起态（跨会话记住）：收起后只剩一条 56px 的图标栏
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1',
  );
  const collapseSidebar = useCallback((v: boolean) => {
    setSidebarCollapsed(v);
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, v ? '1' : '0');
  }, []);

  // 导航栏当前宽度发布到 :root：NavRail 自己吃这个变量，fixed 的浮层（放大关系图的遮罩）
  // 也据此从它的右边缘起，让导航栏一直亮着可点。用 layout effect 写，避免收起态先闪一帧宽的。
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--nav-rail-w', `${sidebarCollapsed ? NAV_RAIL_WIDTH.collapsed : NAV_RAIL_WIDTH.expanded}px`);
    return () => { root.style.removeProperty('--nav-rail-w'); };
  }, [sidebarCollapsed]);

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

  // 助手浮层里的「对话内导入」书卡片开书：面板挂在导航栈外面，只能由这里回调注入。
  const openBookFromChat = useCallback((bookId: string) => {
    nav.push({ page: 'reader', bookId });
  }, [nav]);

  useEffect(
    () => useAgentShellStore.getState().registerBookOpen(openBookFromChat),
    [openBookFromChat],
  );

  // 导航栏高亮：停在阅读/wiki 详情时取栈里最近的那个 tab（从哪个 tab 进来的就亮哪个）
  const activeTab = useMemo<TabKey>(() => {
    for (let i = nav.stack.length - 1; i >= 0; i--) {
      const v = nav.stack[i];
      if (v.page === 'tab') return v.tab;
    }
    return 'questions';
  }, [nav.stack]);

  // 书库点书 → 整屏阅读（知识库改造 · 批0a：阅读不再寄生在画布的阅读栏里，也就不用为开书 ensure 项目）。
  // transcript 未转写完成时无正文可读，沿用旧内容库的提示，不进空阅读器。
  // 已经停在阅读屏时换书 = 横跳（replace，不入栈），返回仍回来时那一屏。
  // 主题上下文顺手带进阅读屏（顶栏面包屑用）：从书库二级点进来的带那个主题，
  // 阅读屏内换书沿用当前这本的主题，别的入口（侧栏 / 助手 / wiki）没有上下文。
  const openBookFromSidebar = useCallback((bookId: string) => {
    const book = useBookStore.getState().books.find(b => b.id === bookId);
    if (!book) return;
    if (book.format === 'transcript' && !book.transcriptReady) {
      toast('转写完成后即可阅读');
      return;
    }
    const topicId = view.page === 'reader' ? view.topicId
      : view.page === 'tab' && view.tab === 'library' ? view.topicId
      : undefined;
    const next = { page: 'reader', bookId, topicId } as const;
    if (view.page === 'reader') nav.replace(next); else nav.push(next);
  }, [nav, view]);

  // 输出清单点文档 → 编辑页；编辑页里改名换了文件路径也走这里（replace，不入栈）——
  // 改名换的是同一篇的路径，不该在返回栈里多出一层「改名前的那一篇」。
  // 自动保存最多让改动在盘外待 800ms，离开不必确认（存失败才拦，见 selectTab 的 dirty）。
  const openOutputDoc = useCallback((rel: string) => {
    const next = { page: 'outputDoc', rel } as const;
    if (view.page === 'outputDoc') nav.replace(next); else nav.push(next);
  }, [nav, view.page]);

  // tab 页点 wiki 文件 → wiki 页；wiki 页之间换文件（关系图跳转）也压栈，
  // 这样返回回到跳转前那一页，而不是一路弹回问题主页。点向当前页的节点则原地不动。
  // 输出页也是索引里的一页（第五类），链接/关系图点到它要落到输出编辑页，所以在这儿按
  // rel 分发一次——调用方只管给 rel，不必知道那一页归哪一屏。
  // 正编辑着没保存就换文件：确认一次再丢（页面自己的返回按钮同款确认，见 WikiPage）。
  // 确认框走 confirmDialog（WKWebView 的 window.confirm 永远返回假，会把用户卡在页面里）。
  const openWikiPage = useCallback(async (rel: string) => {
    if (view.page === 'wiki' || view.page === 'outputDoc') {
      if (view.rel === rel) return;
      if (useWikiStore.getState().dirty && !await confirmDialog('有未保存的修改，确定离开吗？')) return;
    }
    // 输出页之间换文件与 wiki 页同款：压栈，返回能回到上一篇（改名才是 replace，见 openOutputDoc）
    nav.push(isOutputRel(rel) ? { page: 'outputDoc', rel } : { page: 'wiki', rel });
  }, [nav, view]);

  // 切 tab = 横跳（replace，不压栈）：从详情页切走同样只换当前这一屏。
  // 再点一次当前 tab 回到它的一级（书库二级的 topicId 一并丢掉）。
  const selectTab = useCallback(async (tab: TabKey) => {
    if ((view.page === 'wiki' || view.page === 'outputDoc')
      && useWikiStore.getState().dirty
      && !await confirmDialog('有未保存的修改，确定离开吗？')) return;
    nav.replace({ page: 'tab', tab });
  }, [nav, view.page]);

  // 书库一级 ↔ 二级：同一个 tab 内换参，走 replace
  const openLibraryTopic = useCallback((topicId: string | null) => {
    nav.replace({ page: 'tab', tab: 'library', topicId });
  }, [nav]);

  // 阅读屏顶栏面包屑：点「书库」回一级、点主题名回那个主题页。面包屑是「跳到那一层」，
  // 不是「弹回来时那一屏」，所以切根（reset）——阅读屏连同它上面的层一起离开。
  const openLibraryRootFromReader = useCallback(() => {
    nav.reset({ page: 'tab', tab: 'library' });
  }, [nav]);
  const openLibraryTopicFromReader = useCallback((topicId: string | null) => {
    nav.reset({ page: 'tab', tab: 'library', topicId });
  }, [nav]);

  // 稳定引用：书库把它发布进 Agent 环境（每渲染换一个新函数会让环境反复重发）
  const openImport = useCallback(() => setImportOpen(true), []);

  // 书库二级回一级（面包屑与书库页共用同一个动作）
  const backToLibraryRoot = useCallback(() => {
    nav.replace({ page: 'tab', tab: 'library' });
  }, [nav]);

  return (
    <>
      {/* 停靠让位层：Agent 吸附成侧栏时，正文整体被 --agent-dock-l / --agent-dock-r 挤窄（见 App.css）。
          悬浮球 / 面板 / Toaster / dev 组件都是 fixed，留在这层外面，不该吃这份 padding。 */}
      <div className="agent-dock-inset">
        <div className="flex flex-row h-screen bg-background">
          {/* 左栏纯导航：问题 / 书库 / 资料 + 收起 + 设置 */}
          <NavRail
            collapsed={sidebarCollapsed}
            onToggleCollapse={() => collapseSidebar(!sidebarCollapsed)}
            active={activeTab}
            onSelect={tab => void selectTab(tab)}
            onOpenSettings={() => setApiSettingsOpen(true)}
          />
          {/* 正文区：统一顶栏（书库/阅读）+ 三个 tab / 阅读器 / wiki 页 */}
          <main className="flex-1 min-w-0 h-full overflow-hidden flex flex-col">
            {/* 书库/阅读共用这一条顶栏：两个分支渲染的是同一个组件、同一个位置，切页不重建，
                面包屑位置零跳动。别的屏（问题/资料/wiki）自带头部，这里不挂。
                红绿灯不论导航栏展开还是收起都落在侧边栏里，顶栏不用给它让位 */}
            {view.page === 'reader' ? (
              <AppTopBar
                scene="reader"
                topicId={view.topicId}
                bookId={view.bookId}
                onBack={nav.back}
                onOpenLibraryRoot={openLibraryRootFromReader}
                onOpenLibraryTopic={openLibraryTopicFromReader}
              />
            ) : view.page === 'tab' && view.tab === 'library' ? (
              <AppTopBar
                scene="library"
                topicId={view.topicId}
                onBack={view.topicId !== undefined ? backToLibraryRoot : undefined}
                onOpenLibraryRoot={backToLibraryRoot}
                onOpenLibraryTopic={openLibraryTopic}
              />
            ) : null}
            <div className="flex-1 min-h-0 overflow-hidden">
              {view.page === 'tab' && view.tab === 'questions' && (
                <QuestionsPage onOpenPage={rel => void openWikiPage(rel)} />
              )}
              {view.page === 'tab' && view.tab === 'library' && (
                <LibraryPage
                  topicId={view.topicId}
                  onOpenTopic={openLibraryTopic}
                  onBackToTopics={backToLibraryRoot}
                  onOpenBook={openBookFromSidebar}
                  onOpenWikiPage={rel => void openWikiPage(rel)}
                  onImport={openImport}
                />
              )}
              {view.page === 'tab' && view.tab === 'materials' && (
                <MaterialsPage onOpenPage={rel => void openWikiPage(rel)} />
              )}
              {view.page === 'tab' && view.tab === 'output' && (
                <OutputPage onOpenDoc={openOutputDoc} />
              )}
              {/* 知识库改造 · 批0a：整屏阅读。key 跟随 bookId，换书整页重挂 */}
              {view.page === 'reader' && (
                <FullScreenReaderPage
                  key={view.bookId}
                  bookId={view.bookId}
                  onBack={nav.back}
                />
              )}
              {/* wiki 区域 · 批1：一页 markdown 的阅读/编辑。key 跟随 rel，换文件整页重挂 */}
              {view.page === 'wiki' && (
                <WikiPage
                  key={view.rel}
                  rel={view.rel}
                  onBack={nav.back}
                  onOpenPage={rel => void openWikiPage(rel)}
                  onOpenBook={openBookFromSidebar}
                />
              )}
              {/* 输出 tab · 批1：一篇输出文档的块编辑器。key 跟随 rel，换文档整页重挂 */}
              {view.page === 'outputDoc' && (
                <OutputDocPage
                  key={view.rel}
                  rel={view.rel}
                  onBack={nav.back}
                  onRenamed={openOutputDoc}
                  onOpenPage={rel => void openWikiPage(rel)}
                  onOpenBook={openBookFromSidebar}
                  onBrowse={() => void selectTab('questions')}
                />
              )}
            </div>
          </main>
        </div>
      </div>
      <ImportModal open={importOpen} onOpenChange={setImportOpen} />
      <ApiKeySettingsDialog open={apiSettingsOpen} onOpenChange={setApiSettingsOpen} />
      {/* BYOK 首次引导：两把必填 Key 都没有时弹一次，「去设置」直接开上面那个弹窗 */}
      <OnboardingKeyDialog onOpenSettings={() => setApiSettingsOpen(true)} />
      {/* 全局 Agent：空白主舞台 / 全屏阅读 / wiki 页共用同一枚悬浮球与同一块浮层面板。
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
