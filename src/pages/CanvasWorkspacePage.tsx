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
import { cn } from '@/lib/utils';
import { ConversationCanvas } from '@/components/ConversationCanvas';
import { type NavBook, type OtherTheme } from '@/components/ConversationCanvas/TopicNavigator';
import { WorkspaceTopBar } from '@/components/ConversationCanvas/WorkspaceTopBar';
import { OutlineFloat } from '@/components/ConversationCanvas/OutlineFloat';
import { useBookScope } from './CanvasWorkspacePage/useBookScope';
import { ReaderDrawer } from './CanvasWorkspacePage/ReaderDrawer';
import { AgentPanel } from './CanvasWorkspacePage/AgentPanel';
import { useScopeIndexBackfill } from '@/hooks/useScopeIndexBackfill';
import type { TranscriptReaderHandle } from '@/pages/TranscriptReaderPage';
import type { Citation, ResearchScope } from '@/services/aiChatService';
import { useBookStore } from '@/stores/bookStore';
import { useCanvasStore } from '@/stores/canvasStore';
import { type CanvasScope } from '@/services/canvasService';
import { addSourceBook, getProject, listProjects, type ProjectSummary } from '@/services/projectService';
import { getPanelWidthByKey } from '@/services/bookService';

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
  // 大纲画布浮层（导航改版·步骤 3）：大纲从「左栏 tab」搬到画布右上浮层，与阅读并存。仅主题镜头有大纲。
  // 详情页打开时由页内 rail 接管大纲导航，画布浮层不再渲（详情页改版：改为停靠 rail）。
  const [outlineFloatOpen, setOutlineFloatOpen] = useState(false);
  const detailClusterId = useCanvasStore(s => s.detailClusterId);
  // 阅读 / 聚焦状态与动作（画布导航改版·步骤 5：解耦读与聚焦）
  const { openBookId, readerOpen, focusBookId, pendingSeekMs, openReader, toggleFocus, clearFocus, closeReader } = useBookScope(initialBookId);
  const readerVisible = readerOpen && !!openBookId;
  // BEV-218④：转写阅读器命令式句柄——AI 引用点「t:<ms>」时驱动播放器跳播（红线②：用时间）
  const transcriptReaderRef = useRef<TranscriptReaderHandle | null>(null);
  // 阅读面板宽度（用户可拖；落库持久化——进入载入、松手保存，按 readerWidthKey 分镜头；落库 ref 由 ReaderDrawer 内部持有）。
  const [readerWidth, setReaderWidth] = useState(defaultReaderWidth);
  // Agent 栏宽度（用户可拖；落库持久化由 AgentPanel 内部处理）。
  const [agentWidth, setAgentWidth] = useState(AGENT_DEFAULT);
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
  // 主题工作台入口补索引：成员书可能缺向量（导入时无 key 或 EPUB 无 headless 环境）
  useScopeIndexBackfill(memberBooks);
  // TopicNavigator 合并下拉「本主题的书」用：成员书转为 NavBook[]（含封面 + 进度）
  const navBooks = useMemo<NavBook[]>(
    () => memberBooks.map(b => ({
      id: b.id, title: b.title, coverData: b.coverData ?? null,
      progressPercent: b.progress?.progressPercent ?? 0,
    })),
    [memberBooks],
  );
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

  // 挤压规则 C：阅读抽屉宽度上限 = 容器宽 - Agent 栏（开着才占位） - 画布保底
  const clampReaderWidth = useCallback((w: number) => {
    const total = bodyRef.current?.offsetWidth ?? window.innerWidth;
    const agentW = agentOpen ? agentWidth : 0;
    const max = Math.max(320, total - agentW - CANVAS_MIN);
    return Math.max(320, Math.min(w, max));
  }, [agentOpen, agentWidth]);

  // 同一套挤压规则：Agent 栏宽度上限 = 容器宽 - 阅读抽屉（读时才占位） - 画布保底，再夹到 [MIN, MAX]
  const clampAgentWidth = useCallback((w: number) => {
    const total = bodyRef.current?.offsetWidth ?? window.innerWidth;
    const sideW = readerVisible ? readerWidth : 0;
    const max = Math.min(AGENT_MAX, Math.max(AGENT_MIN, total - sideW - CANVAS_MIN));
    return Math.max(AGENT_MIN, Math.min(w, max));
  }, [readerVisible, readerWidth]);

  // 画布范围（BEV-231：可由顶部切换器切换）。初始（BEV-251 统一入口）：
  //  有 projectId（含内容库点单本书——已 ensureBookProject）→ project 全景
  //  仅无 projectId 的纯散书兜底走 book 范围。
  //  导航改版·步骤 5：不再在 openReader/toggleFocus 中改 scope（scope 与读/聚焦正交）。
  const canvasScope: CanvasScope = projectId
    ? { kind: 'project', id: projectId }
    : { kind: 'book', id: initialBookId ?? '' };
  // 顶栏标题：主题名或书名
  const sidebarTopicName = project?.name
    ?? (isBookLens ? (allBooks.find(x => x.id === initialBookId)?.title ?? '') : '');

  return (
    <div className="flex flex-col h-screen bg-background text-foreground">
      {/* ── 顶栏：返回 + 主题标题 + 书聚焦 chip + Agent 开关（画布导航改版·步骤5）── */}
      <WorkspaceTopBar
        onBack={onBack}
        title={sidebarTopicName}
        isTopicLens={!isBookLens}
        bookCount={memberBooks.length}
        otherThemes={otherThemes}
        onSwitchTheme={pid => onSwitchProject?.(pid)}
        memberBooks={navBooks}
        focusBookId={focusBookId}
        onOpenReader={openReader}
        onToggleFocus={toggleFocus}
        onClearFocus={clearFocus}
        agentOpen={agentOpen}
        onToggleAgent={() => setAgentOpen(o => !o)}
      />

      {/* ── 三栏主体 ── */}
      <div ref={bodyRef} className="flex flex-1 min-h-0 overflow-hidden">
        {/* 左：阅读抽屉 */}
        <ReaderDrawer
          readerVisible={readerVisible}
          readerWidth={readerWidth}
          readerWidthKey={readerWidthKey}
          defaultReaderWidth={defaultReaderWidth}
          openBookId={openBookId}
          pendingSeekMs={pendingSeekMs}
          canvasScope={canvasScope}
          allBooks={allBooks}
          resizing={resizing}
          transcriptReaderRef={transcriptReaderRef}
          onClose={closeReader}
          onResize={w => setReaderWidth(clampReaderWidth(w))}
          onCommit={() => {}}
          onReset={setReaderWidth}
          onActiveChange={setResizing}
          clamp={clampReaderWidth}
        />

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
            onReadSource={(bid, seekMs) => {
              // BEV-250：转写来源「看原文」带时间码——已开同一本 → 直接 seekTo；新开 → 经 initialSeekMs 挂载后跳。
              const wasOpen = openBookId === bid && readerVisible;
              openReader(bid, seekMs);
              if (seekMs != null && wasOpen) transcriptReaderRef.current?.seekTo(seekMs);
            }}
            focusBookId={focusBookId}
            // 空状态 CTA 按面板状态切换：Agent 栏开着（默认态）→ 不传，空状态回退「新建节点」；
            // 用户手动收起后 → 才给「打开研究助手」（避免面板明明开着还让用户「打开」）
            onOpenAgent={agentOpen ? undefined : () => setAgentOpen(true)}
          />
          {/* 大纲画布浮层（步骤 3）：右上开关 + 浮层，与阅读并存。仅主题镜头有大纲。
              详情页打开时（detailClusterId != null）由页内 rail 接管大纲，不渲浮层。 */}
          {!isBookLens && detailClusterId == null && (
            <OutlineFloat open={outlineFloatOpen} onToggle={() => setOutlineFloatOpen(o => !o)} />
          )}
        </div>

        {/* 右：Agent 栏（拖宽手柄 + ChatPanel / 导入引导态） */}
        <AgentPanel
          agentOpen={agentOpen}
          agentWidth={agentWidth}
          agentWidthKey={AGENT_WIDTH_KEY}
          agentDefault={AGENT_DEFAULT}
          clampAgentWidth={clampAgentWidth}
          resizing={resizing}
          chatBook={chatBook}
          canvasScope={canvasScope}
          researchScope={researchScope}
          onResize={w => setAgentWidth(clampAgentWidth(w))}
          onReset={setAgentWidth}
          onActiveChange={setResizing}
          onJumpToCitation={handleCitationJump}
          onImport={onBack}
        />
      </div>
    </div>
  );
}
