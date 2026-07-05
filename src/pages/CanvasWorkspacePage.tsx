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
import { ChevronLeft, PanelLeftOpen, PanelRightClose, PanelRightOpen, Sparkles, Plus, List, ListTree } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ConversationCanvas } from '@/components/ConversationCanvas';
import { type NavBook, type OtherTheme } from '@/components/ConversationCanvas/TopicNavigator';
import { TopicSidebar } from '@/components/ConversationCanvas/TopicSidebar';
import { OutlineSidebar } from '@/components/ConversationCanvas/OutlineSidebar';
import { ChatPanel } from '@/components/ChatPanel/ChatPanel';
import { ReaderPage } from '@/pages/ReaderPage';
import { TranscriptReaderPage, type TranscriptReaderHandle } from '@/pages/TranscriptReaderPage';
import { extractBlockToCanvas } from '@/services/transcriptExtractService';
import type { Citation, ResearchScope } from '@/services/aiChatService';
import { ResizeHandle } from '@/components/ResizeHandle';
import { useBookStore } from '@/stores/bookStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { type CanvasScope } from '@/services/canvasService';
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
export function CanvasWorkspacePage({ projectId, initialBookId, onBack, onSwitchProject }: {
  /** 主题镜头：项目 id。缺省即「单书镜头」（BEV-212：未分类书进工作台）。 */
  projectId?: string;
  /** 单书入口：进入即打开这本书的阅读面板。单书镜头下它就是画布锚点书。 */
  initialBookId?: string;
  /** 返回「来时那一屏」（评审决策 B）：由 App 导航栈承载 */
  onBack: () => void;
  /** BEV-236：顶栏面包屑「切换到其他主题」→ 横跳到另一主题画布（App 用 nav.replace 实现） */
  onSwitchProject?: (projectId: string) => void;
}) {
  // 单书镜头：无 projectId、仅有一本锚点书（initialBookId）。
  const isBookLens = !projectId;
  // BEV-270：左栏改为常驻侧边栏（目录树 ↔ 阅读共用一栏、同栏切换、宽度不变），
  // 默认宽度收敛——主题镜头 360（常驻不占太宽），单书镜头 560（阅读为主）。
  const defaultReaderWidth = isBookLens ? 560 : 360;
  // 宽度持久化 key：按镜头分开，单书主角宽度不污染主题镜头的参考宽度。
  const readerWidthKey = isBookLens ? 'ws_reader_width_book' : 'ws_reader_width_topic';
  const allBooks = useBookStore(s => s.books);
  // BEV-244：请求嵌入阅读面板执行「进原书这一处」引用跳转（store 信号，ReaderPage ready 后消费）
  const requestCitationJump = useCanvasStore(s => s.requestCitationJump);

  const [project, setProject] = useState<ProjectSummary | null>(null);
  const [agentOpen, setAgentOpen] = useState(true);
  // BEV-270③：整条左栏侧边栏可收起（收 0 还画布全宽），顶栏留重开入口。
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // BEV-268：左栏「目录 ↔ 写作大纲」双 tab（仅主题镜头）。大纲是群岛结构的实时投影派生视图。
  const [leftTab, setLeftTab] = useState<'catalog' | 'outline'>('catalog');
  // BEV-295：主题镜头下打开子话题详情时，左栏自动切到「大纲」（此时大纲收敛为该簇子树、承担面板导航）
  //  并确保侧边栏可见。单书镜头无大纲，面板自渲子树兜底，不在此处理。
  const detailClusterId = useCanvasStore(s => s.detailClusterId);
  useEffect(() => {
    if (detailClusterId && projectId) { setLeftTab('outline'); setSidebarOpen(true); }
  }, [detailClusterId, projectId]);
  // 阅读面板：打开的书 id（null = 纯画布）。单书入口进入即打开（阶段二）
  const [openBookId, setOpenBookId] = useState<string | null>(initialBookId ?? null);
  // BEV-251 聚焦（取代 BEV-249 明暗）：聚焦某书 = 收起其他来源。null = 看全部。
  // 初值：内容库点单本书 / 单书镜头 → 进来即高亮这本（主题镜头=画布聚焦；BEV-270 单书镜头=侧边栏高亮）。
  const [focusBookId, setFocusBookId] = useState<string | null>(initialBookId ?? null);
  // BEV-245：阅读面板「是否可见」与「读哪本」解耦——关掉只隐藏面板、不清空目标书，
  // 顶栏阅读开关随时收起/召回（修复单书画布关掉阅读后无法再开）。散书默认阅读优先。
  const [readerOpen, setReaderOpen] = useState<boolean>(!!initialBookId);
  const readerVisible = readerOpen && !!openBookId;
  // BEV-218④：转写阅读器命令式句柄——AI 引用点「t:<ms>」时驱动播放器跳播（红线②：用时间）
  const transcriptReaderRef = useRef<TranscriptReaderHandle>(null);
  // BEV-250：节点「看原文」打开转写阅读器时要跳到的时刻（毫秒）。新开 → 经 initialSeekMs 在挂载后消费；
  // 已开同一本 → 直接 seekTo（见 onReadSource）。null = 不指定（沿用上次播放位置）。
  const [pendingSeekMs, setPendingSeekMs] = useState<number | null>(null);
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
  // 研究范围（喂给对话 Agent 做情境感知）：主题名 + 全部成员书 + 正在读哪本。
  // memberBooks 为空（单书镜头 / 项目未就位）→ 不给 scope，Agent 走单书旧行为。
  // 一期检索仍锁 chatBook 单本；scope 只影响 prompt 的情境感知与多书作答规矩。
  const researchScope = useMemo<ResearchScope | undefined>(() => {
    if (memberBooks.length === 0) return undefined;
    return {
      topicName: project?.name ?? chatBook?.title ?? '',
      books: memberBooks.map(b => ({ id: b.id, title: b.title, author: b.author ?? '' })),
      focusBookId: openBookId,
    };
  }, [memberBooks, project?.name, chatBook?.title, openBookId]);
  // BEV-270：侧边栏「📖 阅读」——左栏原地切到嵌入 Reader（普通打开，清掉「看原文」陈留跳转时刻）。
  const onReadBook = useCallback((id: string) => {
    setOpenBookId(id);
    setReaderOpen(true);
    setPendingSeekMs(null);
  }, []);

  // AI 引用「进原书这一处」（BEV-244）：转写走时间码即时跳；EPUB/文章 → 召回左侧阅读面板
  // 经 store 信号驱动嵌入 ReaderPage 跳转高亮（reader 重挂后 ready 再消费，时序天然对齐）。
  // 二期跨书：优先打开引用【实际出自】的那本书（c.bookId），跨书回答点引用才跳对；单书场景回退 chatBook。
  const handleCitationJump = useCallback((c: Citation) => {
    const m = /^t:(\d+)/.exec(c.jumpCfi);
    if (m) { transcriptReaderRef.current?.seekTo(Number(m[1])); return; }
    if (!c.jumpCfi) return;
    const targetBookId = c.bookId ?? chatBook?.id;
    if (targetBookId) { setOpenBookId(targetBookId); setReaderOpen(true); }
    requestCitationJump(c);
  }, [chatBook, requestCitationJump]);

  // 挤压规则 C：阅读面板宽度上限 = 容器宽 - Agent 栏（开着才占位） - 画布保底
  const clampReaderWidth = useCallback((w: number) => {
    const total = bodyRef.current?.offsetWidth ?? window.innerWidth;
    const agentW = agentOpen ? agentWidth : 0;
    const max = Math.max(320, total - agentW - CANVAS_MIN);
    return Math.max(320, Math.min(w, max));
  }, [agentOpen, agentWidth]);

  // 同一套挤压规则：Agent 栏宽度上限 = 容器宽 - 左栏（BEV-270 侧边栏展开才占位） - 画布保底，再夹到 [MIN, MAX]
  const clampAgentWidth = useCallback((w: number) => {
    const total = bodyRef.current?.offsetWidth ?? window.innerWidth;
    const sideW = sidebarOpen ? readerWidth : 0;
    const max = Math.min(AGENT_MAX, Math.max(AGENT_MIN, total - sideW - CANVAS_MIN));
    return Math.max(AGENT_MIN, Math.min(w, max));
  }, [sidebarOpen, readerWidth]);

  // 画布范围（BEV-231：可由顶部切换器切换）。初始（BEV-251 统一入口）：
  //  有 projectId（含内容库点单本书——已 ensureBookProject）→ project 全景，并聚焦这本书（见下方 focusBookId 初值），
  //  与「面包屑点书聚焦」同一状态；仅无 projectId 的纯散书兜底走 book 范围。
  const [canvasScope, setCanvasScope] = useState<CanvasScope>(() =>
    projectId
      ? { kind: 'project', id: projectId }
      : { kind: 'book', id: initialBookId ?? '' },
  );
  // BEV-270②：🎯 聚焦（侧边栏 hover 图标）= 留在主题全景、其他书变暗；再点取消。
  const onFocusBook = useCallback((id: string) => {
    if (projectId) setCanvasScope({ kind: 'project', id: projectId }); // 确保在全景，dim 才有「其他书」可暗
    setFocusBookId(prev => (prev === id ? null : id));
  }, [projectId]);
  // BEV-270①：双击书 = 钻进该书的单书镜头（画布范围切到这本，退出聚焦）。单书镜头无需再钻。
  const onDrillBook = useCallback((id: string) => {
    if (!projectId) return;
    setCanvasScope({ kind: 'book', id });
    setFocusBookId(null);
  }, [projectId]);
  // 回主题画布·全景：清聚焦 + 复位到 project 范围（退出钻取；阅读面板保持不动）
  const pickTopic = useCallback(() => {
    if (projectId) setCanvasScope({ kind: 'project', id: projectId });
    setFocusBookId(null);
  }, [projectId]);
  // 切换器用：成员书的封面/进度（≥1 本且主题镜头才渲染）
  const lensBooks = useMemo<NavBook[]>(
    () => memberBooks.map(b => ({
      id: b.id, title: b.title, coverData: b.coverData ?? null,
      progressPercent: b.progress?.progressPercent ?? 0,
    })),
    [memberBooks],
  );
  // BEV-270 左栏侧边栏数据：主题镜头=成员书目录树；单书镜头=只渲染锚点书一行（退化）。
  const sidebarMode: 'topic' | 'book' = isBookLens ? 'book' : 'topic';
  const sidebarBooks = useMemo<NavBook[]>(() => {
    if (!isBookLens) return lensBooks;
    const b = initialBookId ? allBooks.find(x => x.id === initialBookId) : undefined;
    return b ? [{ id: b.id, title: b.title, coverData: b.coverData ?? null, progressPercent: b.progress?.progressPercent ?? 0 }] : [];
  }, [isBookLens, lensBooks, initialBookId, allBooks]);
  const sidebarTopicName = project?.name
    ?? (isBookLens ? (allBooks.find(x => x.id === initialBookId)?.title ?? '') : '');
  // 当前画布钻进的书（canvasScope=book，仅主题镜头算「钻取」）→ 侧边栏行高亮 + 主题行让出全景态。
  const drilledBookId = (!isBookLens && canvasScope.kind === 'book') ? canvasScope.id : null;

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
        {/* BEV-270③：仅在侧边栏收起后，顶栏才出现「展开」入口；展开态的收起按钮在侧边栏/阅读器内部，避免重复 */}
        {!sidebarOpen && (
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7 shrink-0"
            onClick={() => setSidebarOpen(true)}
            title="展开侧边栏"
          >
            <PanelLeftOpen className="h-[15px] w-[15px]" />
          </Button>
        )}
        <div className="ml-auto flex items-center gap-1 shrink-0">
          {/* BEV-270：顶栏「召回阅读」开关已移除——阅读改由左栏目录树的书行 📖 驱动；
              顶部面包屑（TopicNavigator）整条移除，其「主题 ⊃ 书 + 切主题」职责迁入左栏 TopicSidebar。 */}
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
      </div>

      {/* ── 三栏主体 ── */}
      <div ref={bodyRef} className="flex flex-1 min-h-0 overflow-hidden">
        {/* 左：常驻侧边栏（BEV-270：目录树 ↔ 嵌入阅读，同栏切换、共用宽度、切阅读不变宽） */}
        <div
          className={cn(
            // BEV-226：不再用分隔线分栏——分栏交给「中栏下沉工作台」的深度+色调，这里去掉右边框
            'shrink-0 bg-background overflow-hidden',
            !resizing && 'transition-[width] duration-300 ease-out',
          )}
          style={{ width: sidebarOpen ? clampReaderWidth(readerWidth) : 0 }}
        >
          {/* 拖拽期间给内容（含 epub iframe）禁用指针事件，让鼠标穿透回 window，
              否则 iframe 会吞掉 mousemove/mouseup → 拖不动 + 遮罩卡死。 */}
          <div
            style={{ width: clampReaderWidth(readerWidth) }}
            className={cn('h-full', resizing && 'pointer-events-none')}
          >
            {readerVisible && (
              allBooks.find(b => b.id === openBookId)?.format === 'transcript' ? (
                <TranscriptReaderPage
                  key={openBookId}
                  ref={transcriptReaderRef}
                  bookId={openBookId}
                  embedded
                  initialSeekMs={pendingSeekMs}
                  onClose={() => setReaderOpen(false)}
                  onCloseSidebar={() => setSidebarOpen(false)}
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
                  onCloseSidebar={() => setSidebarOpen(false)}
                />
              )
            )}
            {!readerVisible && (() => {
              const sidebar = (
                <TopicSidebar
                  mode={sidebarMode}
                  topicName={sidebarTopicName}
                  books={sidebarBooks}
                  otherThemes={otherThemes}
                  focusBookId={focusBookId}
                  drilledBookId={drilledBookId}
                  onPickTopic={pickTopic}
                  onFocusBook={onFocusBook}
                  onReadBook={onReadBook}
                  onDrillBook={onDrillBook}
                  onSwitchTheme={pid => onSwitchProject?.(pid)}
                  onCollapse={() => setSidebarOpen(false)}
                  onOpenOutline={sidebarMode === 'topic' ? () => setLeftTab('outline') : undefined}
                />
              );
              // 单书镜头：无大纲，直接渲目录树（退化）
              if (sidebarMode !== 'topic') return sidebar;
              // 主题镜头：目录 ↔ 写作大纲 双 tab（BEV-268）
              return (
                <div className="flex h-full flex-col">
                  <div className="flex shrink-0 items-center gap-1 px-2 pt-2">
                    {([['catalog', '目录', List], ['outline', '大纲', ListTree]] as const).map(([key, label, Icon]) => (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setLeftTab(key)}
                        className={cn(
                          'flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg text-[13px] font-semibold transition-colors',
                          leftTab === key ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted',
                        )}
                      >
                        <Icon className="h-[15px] w-[15px]" /> {label}
                      </button>
                    ))}
                  </div>
                  <div className="min-h-0 flex-1">
                    {leftTab === 'catalog' ? sidebar : <OutlineSidebar />}
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
        {/* 左栏拖宽手柄（BEV-270：侧边栏展开时才有；目录树/阅读共用宽度，优先压画布、不挤 Agent，松手落库） */}
        {sidebarOpen && (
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
            clamp={clampReaderWidth}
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
            readingPanelWidth={sidebarOpen ? clampReaderWidth(readerWidth) : 0}
            onReadSource={(bid, seekMs) => {
              // BEV-250：转写来源「看原文」带时间码——已开同一本 → 直接 seekTo；新开 → 经 initialSeekMs 挂载后跳。
              const wasOpen = openBookId === bid && readerVisible;
              setOpenBookId(bid);
              setReaderOpen(true);
              if (seekMs != null) {
                setPendingSeekMs(seekMs);
                if (wasOpen) transcriptReaderRef.current?.seekTo(seekMs);
              } else {
                setPendingSeekMs(null); // 普通打开：清掉上次「看原文」的陈留时刻，避免误跳
              }
            }}
            focusBookId={focusBookId}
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
              <ChatPanel initialContext={null} book={chatBook} currentChapter="" canvasScope={canvasScope} researchScope={researchScope} onJumpToCitation={handleCitationJump} />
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
