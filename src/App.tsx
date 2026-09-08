import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import './App.css';
import { FullScreenReaderPage } from './pages/FullScreenReaderPage';
import { WikiPage } from './pages/WikiPage';
import { QuestionsPage } from './pages/QuestionsPage';
import { LibraryPage } from './pages/LibraryPage';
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
import { initExtensionImportListener } from '@/services/extensionImportService';
import { initMcpBridgeListener } from '@/services/mcpBridgeService';
import { isOutputRel } from '@/services/output/outputService';
import { createOutputDoc, listOutputDocs, nextUntitledTitle } from '@/services/output/outputService';
import { splitFrontmatter } from '@/services/wiki/frontmatter';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { confirmDialog } from '@/lib/nativeDialog';
import { toast } from 'sonner';

// 主题学习工作台：左栏纯导航（主题/书库/输出），资料与 wiki 页面在主题详情内展开。
// 详情页（整屏阅读 / wiki 页 / 输出文档）同样走导航栈，返回回来时那一屏。
type AppView =
  // tab 主视图
  | { page: 'tab'; tab: TabKey }
  // 知识库改造 · 批0a：整屏阅读。点书不再寄生在画布的阅读栏里，阅读自己就是一屏。
  // 阅读屏从哪里进入由导航栈保存，返回按钮回到原主题工作台。
  | { page: 'reader'; bookId: string }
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
  const wikiRoot = useWikiStore(s => s.root);
  const [apiSettingsOpen, setApiSettingsOpen] = useState(false);
  // 导入面板：侧栏「＋」与空白态「导入内容」共用同一个实例
  const [importOpen, setImportOpen] = useState(false);
  /** 当前导入是否由某个主题发起；关联只回写这一页 */
  const [importTopic, setImportTopic] = useState<{ root: string; rel: string } | null>(null);
  const [topicImports, setTopicImports] = useState<Array<{ id: number; root: string; rel: string; ids: string[] }>>([]);
  const topicImportSeq = useRef(0);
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

  // 浏览器插件导入：全局只挂一次监听（模块级防重，见 extensionImportService），
  // 收到正文即走既有文章导入链路入库，与当前在哪一屏无关。
  useEffect(() => { initExtensionImportListener(); }, []);

  // MCP 工具调用：同上，全局只挂一次监听（模块级防重，见 mcpBridgeService），
  // 收到调用即执行对应工具并把结果回传 Rust，由它写回薄桥的 HTTP 应答。
  useEffect(() => { initMcpBridgeListener(); }, []);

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
  // 阅读屏内换书沿用当前这本的主题，别的入口（侧栏 / wiki）没有上下文。
  const openBookFromSidebar = useCallback((bookId: string) => {
    const book = useBookStore.getState().books.find(b => b.id === bookId);
    if (!book) return;
    if (book.format === 'transcript' && !book.transcriptReady) {
      toast('转写完成后即可阅读');
      return;
    }
    const next = { page: 'reader', bookId } as const;
    if (view.page === 'reader') nav.replace(next); else nav.push(next);
  }, [nav, view]);

  // 输出清单点文档 → 编辑页；编辑页里改名换了文件路径也走这里（replace，不入栈）——
  // 改名换的是同一篇的路径，不该在返回栈里多出一层「改名前的那一篇」。
  // 自动保存最多让改动在盘外待 800ms，离开不必确认（存失败才拦，见 selectTab 的 dirty）。
  const openOutputDoc = useCallback((rel: string) => {
    const next = { page: 'outputDoc', rel } as const;
    if (view.page === 'outputDoc') nav.replace(next); else nav.push(next);
  }, [nav, view.page]);

  const createOutputFromTopic = useCallback(async (sourceRoot: string, sourceRel: string, text: string): Promise<string> => {
    const root = useWikiStore.getState().root;
    if (!root) throw new Error('尚未选择 Wiki 目录');
    if (root !== sourceRoot) throw new Error('知识库已切换，请回到原主题后重试');
    const tree = useWikiStore.getState().tree;
    const title = nextUntitledTitle(listOutputDocs(tree).map(doc => doc.title));
    const body = splitFrontmatter(text).body.trimEnd();
    const output = `${body}${body ? '\n\n' : ''}[[${sourceRel}]]\n`;
    const rel = await createOutputDoc(sourceRoot, title, output);
    if (useWikiStore.getState().root !== sourceRoot) throw new Error('知识库已切换，输出已停止导航');
    await useWikiStore.getState().refreshTree();
    useWikiIndexStore.getState().refreshSoon();
    if (useWikiStore.getState().root !== sourceRoot) throw new Error('知识库已切换，输出已停止导航');
    return rel;
  }, []);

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
  // 再点一次当前 tab 仍由导航栈负责切换当前视图。
  const selectTab = useCallback(async (tab: TabKey) => {
    if ((view.page === 'wiki' || view.page === 'outputDoc')
      && useWikiStore.getState().dirty
      && !await confirmDialog('有未保存的修改，确定离开吗？')) return;
    nav.replace({ page: 'tab', tab });
  }, [nav, view.page]);

  // 阅读屏顶栏面包屑：点「书库」回一级、点主题名回那个主题页。面包屑是「跳到那一层」，
  // 不是「弹回来时那一屏」，所以切根（reset）——阅读屏连同它上面的层一起离开。
  const openLibraryRootFromReader = useCallback(() => {
    nav.reset({ page: 'tab', tab: 'library' });
  }, [nav]);
  // 稳定引用：书库把它当 prop 收下（每渲染换一个新函数会让下游 effect 反复重跑）
  const openImport = useCallback(() => {
    setImportTopic(null);
    setImportOpen(true);
  }, []);
  const openImportForTopic = useCallback((rel: string) => {
    const root = useWikiStore.getState().root;
    if (!root) return;
    setImportTopic({ root, rel });
    setImportOpen(true);
  }, []);

  return (
    <>
      <div className="flex flex-row h-screen bg-background">
        {/* 左栏纯导航：主题 / 书库 / 输出 + 收起 + 设置 */}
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
              bookId={view.bookId}
              onBack={nav.back}
              onOpenLibraryRoot={openLibraryRootFromReader}
            />
          ) : view.page === 'tab' && view.tab === 'library' ? (
            <AppTopBar
              scene="library"
              onOpenLibraryRoot={openLibraryRootFromReader}
            />
          ) : null}
          <div className="flex-1 min-h-0 overflow-hidden">
            {view.page === 'tab' && view.tab === 'questions' && (
              <QuestionsPage onOpenPage={rel => void openWikiPage(rel)} />
            )}
            {view.page === 'tab' && view.tab === 'library' && (
              <LibraryPage
                onOpenBook={openBookFromSidebar}
                onOpenWikiPage={rel => void openWikiPage(rel)}
                onImport={openImport}
              />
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
                onImport={() => openImportForTopic(view.rel)}
                importEvent={topicImports.find(item => item.root === wikiRoot && item.rel === view.rel)}
                onImportConsumed={id => setTopicImports(items => items.filter(item => item.id !== id))}
                onCreateOutput={createOutputFromTopic}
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
      <ImportModal
        open={importOpen}
        onOpenChange={setImportOpen}
        onImported={ids => {
          if (importTopic) {
            const id = ++topicImportSeq.current;
            setTopicImports(items => [...items, { id, ...importTopic, ids }]);
          }
        }}
      />
      <ApiKeySettingsDialog open={apiSettingsOpen} onOpenChange={setApiSettingsOpen} />
      {/* BYOK 首次引导：两把必填 Key 都没有时弹一次，「去设置」直接开上面那个弹窗 */}
      <OnboardingKeyDialog onOpenSettings={() => setApiSettingsOpen(true)} />
      <Toaster />
      {/* Dev-only 分支角标：多 worktree 并行开发时区分当前窗口属于哪个分支；预览 app 里可点击切分支；生产构建不渲染 */}
      {import.meta.env.DEV && <BranchSwitcher />}
    </>
  );
}

export default App;
