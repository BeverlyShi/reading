/**
 * CanvasWorkspacePage — 画布主壳（BEV-190 / 阶段一）
 *
 * 入口：主题「深入研究」= 主题镜头（多书全景）；未分类书直接打开 = 单书镜头（BEV-212，阅读当主角）。
 * 布局（BEV-210 三栏对调）：顶栏（返回 + 标题 + 助手开关）｜左 阅读面板（嵌入版 ReaderPage，可拖宽）
 *      ｜中 画布（主题镜头=多书概念全景 / 单书镜头=该书概念画布；书卡入口在顶部切换器）｜右 Agent（ChatPanel）。
 *
 * 挤压规则（评审决策 C）：阅读面板拖宽时优先压缩画布、Agent 栏不动；
 * 画布保底 CANVAS_MIN 宽度，到底后阅读面板不能继续拖宽。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChevronLeft, Maximize, PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen, Sparkles, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ConversationCanvas } from '@/components/ConversationCanvas';
import { TopicNavigator, type OtherTheme } from '@/components/ConversationCanvas/TopicNavigator';
import { ChatPanel } from '@/components/ChatPanel/ChatPanel';
import { ReaderPage } from '@/pages/ReaderPage';
import { TranscriptReaderPage, type TranscriptReaderHandle } from '@/pages/TranscriptReaderPage';
import { extractBlockToCanvas } from '@/services/transcriptExtractService';
import type { Citation } from '@/services/aiChatService';
import { ResizeHandle } from '@/components/ResizeHandle';
import { PANEL_DEFAULT } from '@/stores/panelWidthStore';
import { useBookStore } from '@/stores/bookStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { getIncludedBookIds, setBookIncluded, type CanvasScope } from '@/services/canvasService';
import { addSourceBook, getProject, listProjects, type ProjectSummary } from '@/services/projectService';
import { getPanelWidthByKey, savePanelWidthByKey } from '@/services/bookService';

/** 画布最小可操作宽度：阅读面板 / Agent 栏拖到这条底线后不能再宽 */
const CANVAS_MIN = 320;
/** Agent 栏宽度：默认 / 最窄 / 最宽（可拖，松手落库；挤压规则同阅读面板：优先压画布） */
const AGENT_DEFAULT = 300;
const AGENT_MIN = 260;
const AGENT_MAX = 520;
/** Agent 栏宽度持久化 key（单书/主题镜头共用——助手在两种镜头里是同一角色） */
const AGENT_WIDTH_KEY = 'ws_agent_width';
export function CanvasWorkspacePage({ projectId, initialBookId, onBack, onOpenFullReader, onSwitchProject }: {
  /** 主题镜头：项目 id。缺省即「单书镜头」（BEV-212：未分类书进工作台）。 */
  projectId?: string;
  /** 单书入口：进入即打开这本书的阅读面板。单书镜头下它就是画布锚点书。 */
  initialBookId?: string;
  /** 返回「来时那一屏」（评审决策 B）：由 App 导航栈承载 */
  onBack: () => void;
  /** BEV-212：单书镜头「全屏阅读」→ 推标准沉浸式阅读页（保留安静读完一本的体验） */
  onOpenFullReader?: (bookId: string) => void;
  /** BEV-236：顶栏面包屑「切换到其他主题」→ 横跳到另一主题画布（App 用 nav.replace 实现） */
  onSwitchProject?: (projectId: string) => void;
}) {
  // 单书镜头：无 projectId、仅有一本锚点书（initialBookId）。
  const isBookLens = !projectId;
  // 阅读面板默认宽度：单书镜头当主角(720)；主题镜头单书入口 560；主题入口 480。
  const defaultReaderWidth = isBookLens ? 720 : initialBookId ? 560 : Math.max(PANEL_DEFAULT, 480);
  // 宽度持久化 key：按镜头分开，单书主角宽度不污染主题镜头的参考宽度。
  const readerWidthKey = isBookLens ? 'ws_reader_width_book' : 'ws_reader_width_topic';
  const allBooks = useBookStore(s => s.books);
  const reloadScope = useCanvasStore(s => s.loadScope);

  const [project, setProject] = useState<ProjectSummary | null>(null);
  // 概念节点已并入主题画布的书集合（项目级，存 project_included_books）。
  // 单独按 projectId 维护、不走画布 store——store 的 includedBookIds 随 scope 走，
  // 切到单书镜头(scope=book)时会清空，无法稳定喂顶部切换器的「并入」按钮状态。
  const [includedBookIds, setIncludedBookIds] = useState<string[]>([]);
  const [agentOpen, setAgentOpen] = useState(true);
  // 阅读面板：打开的书 id（null = 纯画布）。单书入口进入即打开（阶段二）
  const [openBookId, setOpenBookId] = useState<string | null>(initialBookId ?? null);
  // BEV-245：阅读面板「是否可见」与「读哪本」解耦——关掉只隐藏面板、不清空目标书，
  // 顶栏阅读开关随时收起/召回（修复单书画布关掉阅读后无法再开）。散书默认阅读优先。
  const [readerOpen, setReaderOpen] = useState<boolean>(!!initialBookId);
  const readerVisible = readerOpen && !!openBookId;
  // BEV-218④：转写阅读器命令式句柄——AI 引用点「t:<ms>」时驱动播放器跳播（红线②：用时间）
  const transcriptReaderRef = useRef<TranscriptReaderHandle>(null);
  const handleCitationJump = useCallback((c: Citation) => {
    const m = /^t:(\d+)/.exec(c.jumpCfi);
    // 仅转写引用（合成时间码 t:<ms>）可跳；ref 只挂在转写阅读器上，非转写时为 null → 自然 no-op
    if (m) transcriptReaderRef.current?.seekTo(Number(m[1]));
  }, []);
  // 阅读面板宽度（用户可拖；落库持久化——进入载入、松手保存，按 readerWidthKey 分镜头）。
  // readerWidthRef 取最新值给 onCommit 用：ResizeHandle 的 onCommit 闭包会捕获按下时的旧宽度。
  const [readerWidth, setReaderWidth] = useState(defaultReaderWidth);
  const readerWidthRef = useRef(readerWidth);
  readerWidthRef.current = readerWidth;
  // Agent 栏宽度（用户可拖；落库持久化——进入载入、松手保存）。agentWidthRef 给 onCommit 取最新值。
  const [agentWidth, setAgentWidth] = useState(AGENT_DEFAULT);
  const agentWidthRef = useRef(agentWidth);
  agentWidthRef.current = agentWidth;
  const [resizing, setResizing] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  // BEV-236：顶栏面包屑「切换到其他主题」下拉用——其他研究主题（已排除当前）
  const [otherThemes, setOtherThemes] = useState<OtherTheme[]>([]);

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

  // 载入「已并入主题画布」的书集合（喂顶部切换器书卡的「并入 / 收起」按钮态）
  useEffect(() => {
    if (!projectId) { setIncludedBookIds([]); return; }
    let alive = true;
    getIncludedBookIds(projectId)
      .then(ids => { if (alive) setIncludedBookIds(ids); })
      .catch(() => {});
    return () => { alive = false; };
  }, [projectId]);

  // 载入「其他研究主题」（喂面包屑下拉的「切换到其他主题」；排除当前项目）
  useEffect(() => {
    if (!projectId) { setOtherThemes([]); return; }
    let alive = true;
    listProjects()
      .then(ps => {
        if (!alive) return;
        setOtherThemes(ps
          // BEV-246：散书 = 单成员、无主题的自动项目——不算「其他主题」，过滤掉避免淹没真主题列表
          // （内容库呈现分层细化留 BEV-247）。保留多书研究项目与主题升级而来的项目。
          .filter(p => p.kind === 'research' && p.id !== projectId
            && (p.sourceBookIds.length >= 2 || p.sourceTopicId != null))
          .map(p => ({ id: p.id, name: p.name, bookCount: p.stats.sourceCount })));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [projectId]);

  // 阅读面板宽度持久化：进入时载入上次拖定的宽度（按镜头分键；无记录则用默认）
  useEffect(() => {
    let alive = true;
    getPanelWidthByKey(readerWidthKey, defaultReaderWidth)
      .then(w => { if (alive) setReaderWidth(w); })
      .catch(() => {});
    return () => { alive = false; };
  }, [readerWidthKey, defaultReaderWidth]);

  // Agent 栏宽度持久化：进入时载入上次拖定的宽度（单一键，跨镜头共用；无记录则用默认）
  useEffect(() => {
    let alive = true;
    getPanelWidthByKey(AGENT_WIDTH_KEY, AGENT_DEFAULT)
      .then(w => { if (alive) setAgentWidth(w); })
      .catch(() => {});
    return () => { alive = false; };
  }, []);

  const memberBooks = useMemo(
    () => (project ? project.sourceBookIds
      .map(id => allBooks.find(b => b.id === id))
      .filter((b): b is NonNullable<typeof b> => !!b) : []),
    [project, allBooks],
  );
  // Agent 对话锚点书：优先正在阅读的书，否则首本成员书（项目级对话归 BEV-188 后续）
  const chatBook = useMemo(
    () => (openBookId ? allBooks.find(b => b.id === openBookId) : undefined) ?? memberBooks[0],
    [openBookId, allBooks, memberBooks],
  );
  // BEV-245：顶栏阅读开关——有目标书则切可见；无目标书则打开一本合理默认书
  // （单书镜头=锚点书，主题镜头=首本成员书），让「召回阅读」随时可用。
  const toggleReader = useCallback(() => {
    if (openBookId) { setReaderOpen(o => !o); return; }
    const fallback = isBookLens ? (initialBookId ?? null) : (memberBooks[0]?.id ?? null);
    if (fallback) { setOpenBookId(fallback); setReaderOpen(true); }
  }, [openBookId, isBookLens, initialBookId, memberBooks]);
  // 是否有可读对象（决定顶栏是否显示阅读开关）
  const canRead = !!openBookId || (isBookLens ? !!initialBookId : memberBooks.length > 0);

  // 挤压规则 C：阅读面板宽度上限 = 容器宽 - Agent 栏（开着才占位） - 画布保底
  const clampReaderWidth = useCallback((w: number) => {
    const total = bodyRef.current?.offsetWidth ?? window.innerWidth;
    const agentW = agentOpen ? agentWidth : 0;
    const max = Math.max(320, total - agentW - CANVAS_MIN);
    return Math.max(320, Math.min(w, max));
  }, [agentOpen, agentWidth]);

  // 同一套挤压规则：Agent 栏宽度上限 = 容器宽 - 阅读面板（开着才占位） - 画布保底，再夹到 [MIN, MAX]
  const clampAgentWidth = useCallback((w: number) => {
    const total = bodyRef.current?.offsetWidth ?? window.innerWidth;
    const readerW = readerVisible ? readerWidth : 0;
    const max = Math.min(AGENT_MAX, Math.max(AGENT_MIN, total - readerW - CANVAS_MIN));
    return Math.max(AGENT_MIN, Math.min(w, max));
  }, [readerVisible, readerWidth]);

  // 画布范围（BEV-231：可由顶部切换器切换）。初始：
  //  单书镜头/从书卡进 → book 范围（兑现 BEV-228 流程1「点书进书画布」）；深入研究进 → project 全景。
  const [canvasScope, setCanvasScope] = useState<CanvasScope>(() =>
    isBookLens || initialBookId
      ? { kind: 'book', id: initialBookId ?? '' }
      : { kind: 'project', id: projectId ?? '' },
  );
  // 切到某书画布 + 同时打开左侧阅读面板（选书 = 进单书画布 + 读这本书）
  const pickBook = useCallback((id: string) => {
    // BEV-217：transcript 未转写完成不切入（避免进到空阅读器），提示等待
    const b = allBooks.find(x => x.id === id);
    if (b?.format === 'transcript' && !b.transcriptReady) {
      toast('转写完成后即可阅读');
      return;
    }
    setCanvasScope({ kind: 'book', id });
    setOpenBookId(id);
    setReaderOpen(true); // BEV-245：选书 = 进画布 + 打开阅读（即使此前收起过阅读面板）
  }, [allBooks]);
  // 回主题画布（阅读面板保持不动）
  const pickTopic = useCallback(() => {
    if (projectId) setCanvasScope({ kind: 'project', id: projectId });
  }, [projectId]);
  // 顶部书卡「并入画布 / 收起」：切换这本书概念节点在主题画布的显隐（乐观更新 + 失败回滚）
  const handleToggleInclude = useCallback(async (bookId: string, included: boolean) => {
    if (!projectId) return;
    setIncludedBookIds(prev => (included ? [...new Set([...prev, bookId])] : prev.filter(id => id !== bookId)));
    try {
      await setBookIncluded(projectId, bookId, included);
      // 正看主题画布 → 重载以显隐该书概念节点；看单书画布时不影响，回主题时自然生效
      if (canvasScope.kind === 'project') await reloadScope({ kind: 'project', id: projectId });
    } catch (e) {
      console.warn('[workspace] 并入/收起失败:', e);
      setIncludedBookIds(prev => (included ? prev.filter(id => id !== bookId) : [...new Set([...prev, bookId])]));
      toast.error('操作失败，请重试');
    }
  }, [projectId, canvasScope.kind, reloadScope]);
  // 切换器用：成员书的封面/进度（≥1 本且主题镜头才渲染）
  const lensBooks = useMemo(
    () => memberBooks.map(b => ({
      id: b.id, title: b.title, coverData: b.coverData ?? null,
      progressPercent: b.progress?.progressPercent ?? 0,
    })),
    [memberBooks],
  );
  const includedSet = useMemo(() => new Set(includedBookIds), [includedBookIds]);

  return (
    <div className="flex flex-col h-screen bg-background text-foreground">
      {/* ── 顶栏：返回（回来时那一屏） + 主题名 ── */}
      <div
        data-tauri-drag-region
        className="h-11 flex items-center relative shrink-0 px-3 gap-2 select-none"
      >
        <Button variant="ghost" size="sm" className="h-7 gap-1 px-2 shrink-0" onClick={onBack}>
          <ChevronLeft className="h-4 w-4" /> <span className="text-xs">内容库</span>
        </Button>
        <div className="ml-auto flex items-center gap-1 shrink-0">
          {/* BEV-245：阅读面板开关（对称右侧 Agent 开关；随时收起/召回，修「关掉读不回来」） */}
          {canRead && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={toggleReader}
              title={readerVisible ? '收起阅读' : '召回阅读'}
            >
              {readerVisible
                ? <PanelLeftClose className="h-[15px] w-[15px]" />
                : <PanelLeftOpen className="h-[15px] w-[15px]" />}
            </Button>
          )}
          {/* 全屏阅读 → 标准沉浸式阅读页（保留安静读完一本的体验）。BEV-246：散书改走单成员
              project 镜头后 isBookLens 不再为真，改按「当前有书在读」给出全屏入口（对任意来源书都可用） */}
          {openBookId && onOpenFullReader && (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              onClick={() => onOpenFullReader(openBookId)}
              title="全屏阅读"
            >
              <Maximize className="h-[15px] w-[15px]" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={() => setAgentOpen(o => !o)}
            title="研究助手"
          >
            {agentOpen
              ? <PanelRightClose className="h-[15px] w-[15px]" />
              : <PanelRightOpen className="h-[15px] w-[15px]" />}
          </Button>
        </div>
        {/* 顶栏中央：主题镜头 → 面包屑导航（BEV-236 方案 E）；单书镜头 → 静态书名标题。
            容器横跨整条顶栏，必须 pointer-events-none 让点击穿透到两侧的返回/折叠按钮，
            只有中间的导航本体 pointer-events-auto 才接收点击（修返回按钮被遮挡的回归）。 */}
        <div className="absolute inset-x-0 flex items-center justify-center px-28 pointer-events-none">
          {isBookLens ? (
            <span className="text-sm font-semibold text-foreground/80 truncate max-w-full">
              {chatBook?.title ?? '…'}
              <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">· 单书画布</span>
            </span>
          ) : project ? (
            <div className="pointer-events-auto">
              <TopicNavigator
                topicName={project.name}
                books={lensBooks}
                activeBookId={canvasScope.kind === 'book' ? canvasScope.id : null}
                includedIds={includedSet}
                otherThemes={otherThemes}
                onPickTopic={pickTopic}
                onPickBook={pickBook}
                onToggleInclude={handleToggleInclude}
                onSwitchTheme={pid => onSwitchProject?.(pid)}
              />
            </div>
          ) : (
            <span className="text-sm font-semibold text-foreground/50">…</span>
          )}
        </div>
      </div>

      {/* ── 三栏主体 ── */}
      <div ref={bodyRef} className="flex flex-1 min-h-0 overflow-hidden">
        {/* 左：阅读面板（嵌入版 ReaderPage，双击内容节点滑入；可拖宽，优先压画布） */}
        <div
          className={cn(
            // BEV-226：不再用分隔线分栏——分栏交给「中栏下沉工作台」的深度+色调，这里去掉右边框
            'shrink-0 bg-background overflow-hidden',
            !resizing && 'transition-[width] duration-300 ease-out',
          )}
          style={{ width: readerVisible ? clampReaderWidth(readerWidth) : 0 }}
        >
          {readerVisible && (
            // 拖拽期间给阅读内容（含 epub iframe）禁用指针事件，让鼠标穿透回 window，
            // 否则 iframe 会吞掉 mousemove/mouseup → 拖不动 + 遮罩卡死。
            <div
              style={{ width: clampReaderWidth(readerWidth) }}
              className={cn('h-full', resizing && 'pointer-events-none')}
            >
              {allBooks.find(b => b.id === openBookId)?.format === 'transcript' ? (
                <TranscriptReaderPage
                  key={openBookId}
                  ref={transcriptReaderRef}
                  bookId={openBookId}
                  embedded
                  onClose={() => setReaderOpen(false)}
                  onExtractBlock={block => {
                    if (!openBookId) return;
                    const vb = allBooks.find(x => x.id === openBookId);
                    void extractBlockToCanvas(canvasScope, openBookId, vb?.title ?? '视频', block)
                      .then(() => toast.success('已提炼到画布'))
                      .catch(e => toast.error(e instanceof Error ? e.message : '提炼失败'));
                  }}
                />
              ) : (
                <ReaderPage
                  key={openBookId}
                  bookId={openBookId}
                  embedded
                  canvasScope={canvasScope}
                  onClose={() => setReaderOpen(false)}
                />
              )}
            </div>
          )}
        </div>
        {/* 阅读面板拖宽手柄（在阅读面板右侧，向右拖变宽；优先压画布、不挤 Agent） */}
        {readerVisible && (
          <ResizeHandle
            panel="left"
            width={readerWidth}
            onResize={w => setReaderWidth(clampReaderWidth(w))}
            onCommit={() => savePanelWidthByKey(readerWidthKey, readerWidthRef.current)}
            onReset={() => {
              const w = clampReaderWidth(defaultReaderWidth);
              setReaderWidth(w);
              savePanelWidthByKey(readerWidthKey, w);
            }}
            onActiveChange={setResizing}
            clamp={isBookLens ? clampReaderWidth : undefined}
          />
        )}

        {/* 中：画布（project 镜头；保底 CANVAS_MIN）。拖拽期间禁用指针事件，同理让事件回到 window */}
        <div
          className={cn(
            // BEV-226：画布列 = 下沉工作台。冷灰底(--canvas-bg) + 内阴影(--canvas-inset)
            // 让中栏读作「沉在两侧白色面板之下」，三栏一眼分出三种介质。
            'flex-1 relative overflow-hidden bg-[var(--canvas-bg)]',
            resizing && 'pointer-events-none',
          )}
          style={{ minWidth: CANVAS_MIN, boxShadow: 'var(--canvas-inset)' }}
        >
          <ConversationCanvas
            scope={canvasScope}
            readingPanelWidth={readerVisible ? clampReaderWidth(readerWidth) : 0}
          />
        </div>

        {/* Agent 栏拖宽手柄（在 Agent 栏左侧，向左拖变宽；同样优先压画布、不挤阅读面板） */}
        {agentOpen && (
          <ResizeHandle
            panel="right"
            width={agentWidth}
            onResize={w => setAgentWidth(clampAgentWidth(w))}
            onCommit={() => savePanelWidthByKey(AGENT_WIDTH_KEY, agentWidthRef.current)}
            onReset={() => {
              const w = clampAgentWidth(AGENT_DEFAULT);
              setAgentWidth(w);
              savePanelWidthByKey(AGENT_WIDTH_KEY, w);
            }}
            onActiveChange={setResizing}
            clamp={clampAgentWidth}
          />
        )}

        {/* 右：Agent（ChatPanel，书锚点；无成员书时给占位） */}
        <div
          className={cn(
            // BEV-226：同上——AI 栏去掉左边框，不靠线分栏
            'shrink-0 bg-background overflow-hidden flex flex-col',
            !resizing && 'transition-[width] duration-200 ease-in-out',
          )}
          style={{ width: agentOpen ? clampAgentWidth(agentWidth) : 0 }}
        >
          <div style={{ width: clampAgentWidth(agentWidth) }} className="h-full flex flex-col">
            {chatBook ? (
              <ChatPanel initialContext={null} book={chatBook} currentChapter="" canvasScope={canvasScope} onJumpToCitation={handleCitationJump} />
            ) : (
              // BEV-240：无成员书时不再是冷字占位，而是「有 agent 在等你」的引导态。
              // 第一人称口吻 + 一个明确动作（去内容库导入）；不接真对话（导入书后由真 ChatPanel 接管）。
              <div className="flex-1 flex flex-col items-center justify-center px-7 text-center gap-4">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
                  <Sparkles className="h-6 w-6" />
                </div>
                <div className="space-y-1.5">
                  <p className="text-sm font-medium text-foreground">这个主题还没有素材</p>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    导入一本书或一篇文章，<br />我就能陪你一起把它研究透。
                  </p>
                </div>
                <Button size="sm" className="gap-1.5" onClick={onBack}>
                  <Plus className="h-4 w-4" /> 去导入内容
                </Button>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
