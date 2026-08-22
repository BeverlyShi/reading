/**
 * CanvasWorkspacePage — 画布主壳（BEV-190 / 阶段一）
 *
 * 入口：主题「深入研究」= 主题镜头（多书全景）；未分类书直接打开 = 单书镜头（BEV-212，阅读当主角）。
 * 布局：左 阅读面板（嵌入版 ReaderPage，可拖宽）｜右 画布（主题镜头=多书概念全景 /
 *      单书镜头=该书概念画布）。顶栏已下线，画布直接占满整屏高度。
 * 助手不再占一栏——升级为全局浮层（GlobalAgentDock），本页只负责发布环境与接住引用跳转。
 *
 * 挤压规则（评审决策 C）：阅读面板拖宽时优先压缩画布；画布保底 CANVAS_MIN 宽度，
 * 到底后阅读面板不能继续拖宽。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { ConversationCanvas } from '@/components/ConversationCanvas';
import { useBookScope } from './CanvasWorkspacePage/useBookScope';
import { ReaderDrawer } from './CanvasWorkspacePage/ReaderDrawer';
import {
  ResearchSidebar, READER_TAB_WIDTH, isReaderTabActive, researchSidebarWidth,
} from './CanvasWorkspacePage/ResearchSidebar';
import { useReaderPlacement } from './CanvasWorkspacePage/useReaderPlacement';
import { useScopeIndexBackfill } from '@/hooks/useScopeIndexBackfill';
import type { TranscriptReaderHandle } from '@/pages/TranscriptReaderPage';
import type { Citation, ResearchScope } from '@/services/aiChatService';
import { useBookStore } from '@/stores/bookStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { type CanvasScope } from '@/services/canvasService';
import type { ReaderShell } from '@/types/reader';
import { addSourceBook, getProject, type ProjectSummary } from '@/services/projectService';
import { getPanelWidthByKey, savePanelWidthByKey } from '@/services/bookService';

/** 画布最小可操作宽度：阅读面板拖到这条底线后不能再宽 */
const CANVAS_MIN = 320;

export function CanvasWorkspacePage({
  projectId, initialBookId, readerSeq, sidebarCollapsed, onBack,
}: {
  /** 主题镜头：项目 id。缺省即「单书镜头」（BEV-212：未分类书进工作台）。 */
  projectId?: string;
  /** 单书入口：进入即打开这本书的阅读面板。单书镜头下它就是画布锚点书。 */
  initialBookId?: string;
  /**
   * 侧栏点书的序号（App 每点一次 +1）。同主题内换书不重挂本页（key 只跟 projectId），
   * 靠它把「又点了一次」变成一次真实的 props 变化，好召回阅读栏——包括再点同一本。
   */
  readerSeq?: number;
  /** 内容库侧栏收起中：阅读栏顶栏最左要让开 macOS overlay 标题栏的红绿灯 */
  sidebarCollapsed?: boolean;
  /** 返回「来时那一屏」（评审决策 B）：由 App 导航栈承载 */
  onBack: () => void;
}) {
  // 单书镜头：无 projectId、仅有一本锚点书（initialBookId）。
  const isBookLens = !projectId;
  // 左栏 = 研究侧栏（只承载阅读，大纲已下线）。
  // 阅读默认宽度——主题镜头 460（PRD 12.2 口径），单书镜头 560（阅读为主）。
  const defaultReaderWidth = isBookLens ? 560 : READER_TAB_WIDTH;
  // 宽度持久化 key：按镜头分开，单书主角宽度不污染主题镜头的参考宽度。
  const readerWidthKey = isBookLens ? 'ws_reader_width_book' : 'ws_reader_width_topic';
  const allBooks = useBookStore(s => s.books);
  // BEV-244：请求嵌入阅读面板执行「进原书这一处」引用跳转（store 信号，ReaderPage ready 后消费）
  const requestCitationJump = useCanvasStore(s => s.requestCitationJump);

  const [project, setProject] = useState<ProjectSummary | null>(null);
  // 阅读 / 聚焦状态与动作（画布导航改版·步骤 5：解耦读与聚焦）
  const { openBookId, readerOpen, focusBookId, pendingSeekMs, openReader, closeReader, focusBook } = useBookScope(initialBookId);
  const readerVisible = readerOpen && !!openBookId;
  // 放大态：阅读栏铺满主体、盖住画布。会话内状态，不落库——关掉阅读栏即复位，
  // 免得下次点书直接铺满、画布不见了让人摸不着头脑。
  const [readerMaximized, setReaderMaximized] = useState(false);
  const closeReaderPanel = useCallback(() => { setReaderMaximized(false); closeReader(); }, [closeReader]);

  // 侧栏点书：换书 / 再点一次同一本（readerSeq 变）→ 召回阅读栏并把画布聚焦挪过去。
  // 挂载时也会跑一次，与 useBookScope 的初值同值，幂等。
  useEffect(() => {
    if (!initialBookId) return;
    openReader(initialBookId);
    focusBook(initialBookId);
  }, [initialBookId, readerSeq, openReader, focusBook]);
  // BEV-218④：转写阅读器命令式句柄——AI 引用点「t:<ms>」时驱动播放器跳播（红线②：用时间）
  const transcriptReaderRef = useRef<TranscriptReaderHandle | null>(null);
  // 阅读面板宽度（用户可拖；落库持久化——进入载入、松手保存，按 readerWidthKey 分镜头）。
  const [readerWidth, setReaderWidth] = useState(defaultReaderWidth);
  // 松手落库读的是「拖到最后那一刻」的宽度：onCommit 身份稳定、拿不到最新 state，故用 ref 兜住
  const readerWidthRef = useRef(readerWidth);
  readerWidthRef.current = readerWidth;
  const [resizing, setResizing] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  // 阅读栏摆放（贴边 / 浮窗）：几何、拖窗手势与持久化都在这个 hook 里，坐标系是画布主体容器
  const place = useReaderPlacement(bodyRef);

  // 阅读栏外壳能力打成一份交给阅读器：形态由摆放 hook 给，放大/关闭在本页，
  // 两种阅读器（通用 / 转写）读的是同一份契约（ReaderShell）。
  const readerShell = useMemo<ReaderShell>(() => ({
    trafficLightInset: sidebarCollapsed,
    maximized: readerMaximized,
    floating: place.floating,
    onToggleMaximize: () => setReaderMaximized(v => !v),
    onDockBack: place.dockBack,
    onHeaderMouseDown: place.onHeaderMouseDown,
    onClose: closeReaderPanel,
  }), [sidebarCollapsed, readerMaximized, place.floating, place.dockBack, place.onHeaderMouseDown, closeReaderPanel]);

  // 项目就位 + 成员名单跟随主题增量对账（书卡职责已并入顶部范围切换器，不再建画布内容节点）
  useEffect(() => {
    // 单书镜头无项目，跳过整套项目初始化（成员对账）
    if (!projectId) return;
    // 书库 store 未就绪时不对账：空列表会被误判为「全部不是成员」
    if (allBooks.length === 0) return;
    let alive = true;
    (async () => {
      try {
        let p: ProjectSummary | null = await getProject(projectId);
        if (!alive || !p) { if (alive) setProject(p); return; }
        const snapshot = p;
        // 成员名单跟随主题（BEV-190 验收修复）：项目成员是建项目时的快照，
        // 之后加进主题的书要在进画布时增量同步进来（只加不减——移除语义留阶段二）。
        if (snapshot.sourceTopicId) {
          const topicBookIds = allBooks.filter(b => b.topicId === snapshot.sourceTopicId).map(b => b.id);
          const missing = topicBookIds.filter(id => !snapshot.sourceBookIds.includes(id));
          for (const id of missing) await addSourceBook(projectId, id);
          if (missing.length > 0) p = (await getProject(projectId)) ?? p;
        }
        if (!alive) return;
        setProject(p);
      } catch (e) {
        console.warn('[workspace] 初始化失败:', e);
      }
    })();
    return () => { alive = false; };
    // allBooks 就位时机不定：依赖它重跑成员对账（幂等，无副作用）
  }, [projectId, allBooks]);

  // 阅读面板宽度持久化：进入时载入上次拖定的宽度（按镜头分键；无记录则用默认）
  useEffect(() => {
    let alive = true;
    getPanelWidthByKey(readerWidthKey, defaultReaderWidth)
      .then(w => { if (alive) setReaderWidth(w); })
      .catch(() => {});
    return () => { alive = false; };
  }, [readerWidthKey, defaultReaderWidth]);

  const memberBooks = useMemo(
    () => (project ? project.sourceBookIds
      .map(id => allBooks.find(b => b.id === id))
      .filter((b): b is NonNullable<typeof b> => !!b) : []),
    [project, allBooks],
  );
  // 主题工作台入口补索引：成员书可能缺向量（导入时无 key 或 EPUB 无 headless 环境）
  useScopeIndexBackfill(memberBooks);
  // Agent 对话锚点书：优先正在阅读的书，否则首本成员书（项目级对话归 BEV-188 后续）
  const chatBook = useMemo(
    () => (openBookId ? allBooks.find(b => b.id === openBookId) : undefined) ?? memberBooks[0],
    [openBookId, allBooks, memberBooks],
  );
  // 研究范围（喂给对话 Agent 做情境感知）：主题名 + 全部成员书 + 正在读哪本。
  // 无 projectId（单书镜头）→ 不给 scope，Agent 走单书旧行为。
  // 一期检索仍锁 chatBook 单本；scope 只影响 prompt 的情境感知与多书作答规矩。
  // BEV-368：projectId 是会话键（conversationKeyFor）的派生依据——两入口共用同一会话全靠它。
  // 空主题（books 为空）同样给 scope：右侧照常开对话，Agent 靠 search_web / 通用知识作答，
  // 会话键从进入工作台起就恒为 project:xxx，不会因为「导入第一本书」而换键丢历史。
  const researchScope = useMemo<ResearchScope | undefined>(() => {
    if (!projectId) return undefined;
    return {
      topicName: project?.name ?? chatBook?.title ?? '',
      projectId,
      books: memberBooks.map(b => ({ id: b.id, title: b.title, author: b.author ?? '' })),
      focusBookId: openBookId,
    };
  }, [projectId, memberBooks, project?.name, chatBook?.title, openBookId]);

  // AI 引用「进原书这一处」（BEV-244）：转写走时间码即时跳；EPUB/文章 → 召回左侧阅读面板
  // （锚当前对话书 chatBook）+ 经 store 信号驱动嵌入 ReaderPage 跳转高亮（reader 重挂后 ready 再消费，时序天然对齐）。
  const handleCitationJump = useCallback((c: Citation) => {
    const m = /^t:(\d+)/.exec(c.jumpCfi);
    if (m) { transcriptReaderRef.current?.seekTo(Number(m[1])); return; }
    if (!c.jumpCfi) return;
    // 二期跨书：优先打开引用【实际出自】的那本书（c.bookId），跨书回答点引用才跳对；单书回退 chatBook。
    const targetBookId = c.bookId ?? chatBook?.id;
    if (targetBookId) { openReader(targetBookId); }
    requestCitationJump(c);
  }, [chatBook, requestCitationJump, openReader]);

  // 挤压规则 C：阅读抽屉宽度上限 = 容器宽 - 画布保底（助手已是浮层，不再参与布局挤压）
  const clampReaderWidth = useCallback((w: number) => {
    const total = bodyRef.current?.offsetWidth ?? window.innerWidth;
    const max = Math.max(320, total - CANVAS_MIN);
    return Math.max(320, Math.min(w, max));
  }, []);

  // 画布范围。初始（BEV-251 统一入口）：
  //  有 projectId（含内容库点单本书——已 ensureBookProject）→ project 全景
  //  仅无 projectId 的纯散书兜底走 book 范围。
  //  导航改版·步骤 5：不再在 openReader 中改 scope（scope 与读/聚焦正交）。
  // memo：它要进 Agent 环境的 effect 依赖，每渲染换引用会让发布 effect 空跑
  const canvasScope = useMemo<CanvasScope>(() => (projectId
    ? { kind: 'project', id: projectId }
    : { kind: 'book', id: initialBookId ?? '' }), [projectId, initialBookId]);

  // 全局 Agent 环境：本页把「对话锚点书 / 研究范围 / 画布镜头 / 导入入口」交给浮层面板。
  // publishEnv 内部按值短路，故对象字面量每渲染换引用也不会让面板抖动。
  const publishEnv = useAgentShellStore(s => s.publishEnv);
  const openAgentPanel = useAgentShellStore(s => s.openPanel);
  const clearEnv = useAgentShellStore(s => s.clearEnv);
  const registerCitationJump = useAgentShellStore(s => s.registerCitationJump);
  useEffect(() => {
    publishEnv({
      kind: 'workspace',
      book: chatBook,
      currentChapter: '',
      researchScope,
      canvasScope,
      onImport: onBack,
    });
  }, [publishEnv, chatBook, researchScope, canvasScope, onBack]);
  useEffect(() => () => clearEnv(), [clearEnv]);

  // 引用跳转交回本页：转写跳播 / 召回左侧阅读面板（注销与 effect 生命周期配对）
  useEffect(() => registerCitationJump(handleCitationJump), [registerCitationJump, handleCitationJump]);

  return (
    <div className="flex flex-col h-full bg-background text-foreground">
      {/* ── 两栏主体（顶栏已下线；助手是浮层，不占栏）── */}
      {/* relative：放大态的阅读栏以这层为定位基准铺满整个主体（见 ResearchSidebar 注释） */}
      <div ref={bodyRef} className="relative flex flex-1 min-h-0 overflow-hidden">
        {/* 左：研究侧栏（阅读抽屉；没开书时宽度 0） */}
        <ResearchSidebar
          readerOpen={readerVisible}
          maximized={readerMaximized}
          floating={place.floating}
          float={place.placement.float}
          dragging={place.dragging}
          snapping={place.snapping}
          reader={(
            <ReaderDrawer
              openBookId={openBookId}
              pendingSeekMs={pendingSeekMs}
              canvasScope={canvasScope}
              allBooks={allBooks}
              transcriptReaderRef={transcriptReaderRef}
              shell={readerShell}
            />
          )}
          readerWidth={readerWidth}
          resizing={resizing}
          onResize={w => setReaderWidth(clampReaderWidth(w))}
          onCommit={() => savePanelWidthByKey(readerWidthKey, readerWidthRef.current)}
          onReset={() => {
            const w = clampReaderWidth(defaultReaderWidth);
            setReaderWidth(w);
            savePanelWidthByKey(readerWidthKey, w);
          }}
          onActiveChange={setResizing}
          clamp={clampReaderWidth}
          onFloatResize={place.setFloatSize}
          onFloatCommit={place.commitFloat}
          onFloatReset={place.resetFloatSize}
        />

        {/* 右：画布（project 镜头；保底 CANVAS_MIN）。拖拽期间禁用指针事件，同理让事件回到 window */}
        <div
          className={cn(
            // BEV-226：画布列 = 下沉工作台。冷灰底(--canvas-bg) + 内阴影(--canvas-inset)
            // 让中栏读作「沉在两侧白色面板之下」，三栏一眼分出三种介质。
            'flex-1 relative overflow-hidden bg-[var(--canvas-bg)]',
            (resizing || place.dragging) && 'pointer-events-none',
          )}
          style={{ minWidth: CANVAS_MIN, boxShadow: 'var(--canvas-inset)' }}
        >
          <ConversationCanvas
            scope={canvasScope}
            readingPanelWidth={readerMaximized || place.floating ? 0 : researchSidebarWidth(
              isReaderTabActive(readerVisible),
              clampReaderWidth(readerWidth),
            )}
            onReadSource={(bid, seekMs) => {
              // BEV-250：转写来源「看原文」带时间码——已开同一本 → 直接 seekTo；新开 → 经 initialSeekMs 挂载后跳。
              const wasOpen = openBookId === bid && readerVisible;
              openReader(bid, seekMs);
              if (seekMs != null && wasOpen) transcriptReaderRef.current?.seekTo(seekMs);
            }}
            focusBookId={focusBookId}
            // 空状态 CTA：画布空着时给「打开研究助手」——助手是浮层，默认关着，这里就是它的入口之一
            onOpenAgent={openAgentPanel}
          />
          {/* 隐形拖窗条：顶栏删除后这一屏没有可拖动窗口的地方，画布顶端留 16px 无样式拖拽区。
              z-20 压过 React Flow、让开右上角 z-30 工具行（生成文章 / 框选照常可点） */}
          <div data-tauri-drag-region className="absolute inset-x-0 top-0 z-20 h-4" />
        </div>
      </div>
    </div>
  );
}
