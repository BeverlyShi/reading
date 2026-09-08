/**
 * WikiPageShell — wiki 阅读态的外壳（局部关系图 · 单页 / 多栏两态）
 *
 * 宽屏两态，由「开了几栏」决定，切换是结构变化不是动画：
 * ① 单页模式（一栏没开）：主栏没有卡片外壳，完整页头 + 720 正文，就是今天读一页的观感；
 * ② 多栏模式（开了栏）：切进工作台形态，主栏与预览栏等宽、都套栏卡片，原页面不再有特权，
 *    正文填满栏宽；栏宽按栏数摊，右栏同时按栏数降级（400 → 240 文字栏 → 48 图标轨），
 *    让出来的宽度全给栏区。
 * 非主题页两态里局部关系图都钉在最右同一个位置；主题页合并到左侧资料 / 关系面板。
 *
 * 右栏元信息跟着「聚焦栏」走；地图始终以主页面为 home，小窗与大窗共享同一探索状态。
 *
 * 窄屏（<1024px）不启用多栏：退回今天的上下堆叠版面，节点点击照旧整页跳转。
 *
 * 输出页也走这只外壳（页头 meta / header 都给 null——标题与保存状态在它自己的顶栏里），
 * 正文位置换成输出编辑器，多栏并置因此与 wiki 页一模一样；右栏使用同一地图，输出页额外提供引用上下文。
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { X } from 'lucide-react';
import { resolveName, type WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { TopicSidePanel, type TopicPanelTab } from './TopicSidePanel';
import { TopicDocumentOutline } from './TopicDocumentOutline';
import { ColumnFrame } from './ColumnFrame';
import { PeekColumn } from './PeekColumn';
import { PeekContext, type OpenPeek } from './peekContext';
import { PageBrief, RailPanel, type RailTier } from './RailPanel';
import { RelationGraph } from './RelationGraph';
import { GAP, usePeekColumns } from './usePeekColumns';
import { typeDotClass } from './wikiVisuals';
import { KnowledgeMap, type OutputMapContext } from './KnowledgeMap';
import { useRelationMap } from './useRelationMap';

function expandThemeScope(graph: ReturnType<typeof useRelationMap>['graph'], seedIds: Iterable<string>): Set<string> {
  const seeds = new Set(seedIds);
  const result = new Set(seeds);
  const allowed = new Set(['source', 'concept', 'entity', 'book']);
  for (const edge of graph.edges) {
    if (seeds.has(edge.source)) {
      const node = graph.nodes.find(candidate => candidate.id === edge.target);
      if (node && allowed.has(node.type)) result.add(edge.target);
    }
    if (seeds.has(edge.target)) {
      const node = graph.nodes.find(candidate => candidate.id === edge.source);
      if (node && allowed.has(node.type)) result.add(edge.source);
    }
  }
  return result;
}

export function WikiPageShell({ page, title, meta, header, body, aside, left, breadcrumb, outputMap, index, names, onOpenPage, onOpenBook, beforeOpenMap }: {
  page: WikiPage;
  /** 页面标题：多栏模式进主栏的栏头（栏头出了标题，正文里就不再来一个 h1） */
  title: string;
  /** 页头里除大标题之外的部分（时间、合并自、类型行这些）；多栏模式排在栏头下方 */
  meta?: ReactNode;
  /** 完整页头（含 h1）：单页模式与窄屏都不走栏头，页头整块渲染 */
  header: ReactNode;
  breadcrumb?: ReactNode;
  /**
   * 正文那一列（审查条、冲突条、正文本身）。给的是渲染函数不是节点：正文里的 wiki 链接
   * 宽屏要开预览栏、窄屏要整页跳转，处理器只有外壳知道。
   */
  body: (onOpenPage: OpenPeek) => ReactNode;
  /** 关系区域里地图之外的内容；主题在左侧，其余页面在右侧 */
  aside?: ReactNode;
  /** 主题工作台左侧资料栏；回调沿用外壳的预览/跳转口径 */
  left?: (onOpenPage: OpenPeek) => ReactNode;
  /** 输出文档的引用状态与插入动作，其余地图交互与普通页面共用。 */
  outputMap?: OutputMapContext;
  index: WikiIndex;
  names: WikiNameIndex;
  /** 正式跳转：只读栏的「在本页打开」与窄屏下的节点点击走它 */
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
  beforeOpenMap?: () => Promise<void>;
}) {
  const peek = usePeekColumns();
  const [documentBody, setDocumentBody] = useState<HTMLDivElement | null>(null);
  const openRels = new Set(peek.open);
  // 开了栏就进多栏模式；主题的文档容器在两种模式之间保持挂载
  const multi = peek.open.length > 0;
  const tier = railTier(peek.open.length + 1);
  // 聚焦栏对应的页；那一栏刚被关掉或悬空就退回主页
  const focusedPage = (peek.focused ? index.byRel.get(peek.focused) : null) ?? page;
  const map = useRelationMap(index);
  const mapScope = useMemo(() => {
    if (page.type !== 'question') return undefined;
    const scope = new Set<string>([`page:${page.rel}`]);
    const linkedNames = [
      ...page.outLinks, ...page.relations.parent, ...page.relations.children,
      ...page.relations.related, ...page.relations.dependsOn, ...page.relations.conflictsWith,
      ...(index.backlinks.get(page.rel) ?? []),
    ];
    for (const name of linkedNames) {
      const linked = index.byRel.get(name) ?? resolveName(names, name, page.type);
      if (linked && (linked.type === 'source' || linked.type === 'concept' || linked.type === 'entity')) scope.add(`page:${linked.rel}`);
    }
    for (const bookId of page.bookIds ?? []) {
      scope.add(`book:${bookId}`);
      for (const source of index.byType.source) {
        if (source.bookId === bookId) scope.add(`page:${source.rel}`);
      }
    }
    // Extend the explicit theme links by one graph edge to include their concepts/entities.
    return expandThemeScope(map.graph, scope);
  }, [index, map.graph.edges, names, page]);
  const [expanded, setExpanded] = useState(false);
  const [mapContainer, setMapContainer] = useState<HTMLDivElement | null>(null);
  const [homeRequest, setHomeRequest] = useState(0);
  const [revealGraph, setRevealGraph] = useState(0);
  const [topicTab, setTopicTab] = useState<TopicPanelTab>('materials');
  const [topicCollapsed, setTopicCollapsed] = useState(false);
  const mapRequest = useRef(0);
  const pendingCite = useRef<(() => void) | null>(null);
  useEffect(() => {
    setExpanded(false);
    setRevealGraph(0);
    setTopicTab('materials');
    setTopicCollapsed(false);
    pendingCite.current = null;
    return () => { mapRequest.current++; pendingCite.current = null; };
  }, [map.root, page.rel]);
  useEffect(() => {
    if (expanded || !pendingCite.current) return;
    const cite = pendingCite.current;
    pendingCite.current = null;
    cite();
  }, [expanded]);
  const citeFromMap = (target: WikiPage) => {
    if (!outputMap) return;
    if (expanded) {
      pendingCite.current = () => outputMap.onCite(target);
      setExpanded(false);
    } else outputMap.onCite(target);
  };
  const openMap = async () => {
    const request = ++mapRequest.current;
    try {
      await beforeOpenMap?.();
      if (request === mapRequest.current) setExpanded(true);
    } catch {
      toast.error('正文保存失败，请重试后打开地图');
    }
  };
  const openMapPage = (rel: string) => {
    setExpanded(false);
    if (left) {
      setTopicCollapsed(false);
      setTopicTab('relations');
    } else setRevealGraph(value => value + 1);
    if (peek.enabled && rel === page.rel) {
      peek.setFocused(null);
      peek.stripRef.current?.scrollTo?.({ left: 0, behavior: 'smooth' });
    } else if (peek.enabled) peek.openPeek(rel);
    else onOpenPage(rel);
  };
  const mapLayer = map.root ? (
    <KnowledgeMap
      key={`${map.root}:${page.rel}`}
      {...map}
      root={map.root}
      centerId={`page:${page.rel}`}
      openRels={openRels}
      embedded={!expanded}
      container={mapContainer}
      homeRequest={homeRequest}
      output={outputMap ? { ...outputMap, onCite: citeFromMap } : undefined}
      scope={mapScope}
      onExpand={() => void openMap()}
      onClose={() => setExpanded(false)}
      onOpenPage={openMapPage}
      onOpenBook={id => { setExpanded(false); onOpenBook(id); }}
    />
  ) : null;

  const topicRelations = (
    <>
      <RelationGraph onContainer={setMapContainer} />
      <div className="space-y-4 border-t border-border/50 pt-4">
        {focusedPage.rel === page.rel ? aside : (
          <PageBrief page={focusedPage} index={index} names={names} onOpenPage={peek.enabled ? peek.openPeek : onOpenPage} />
        )}
      </div>
    </>
  );

  // 窄屏：资料与关系放在正文上方，不开预览栏。
  if (!peek.enabled) {
    return (
      <div className={cn('h-full overflow-y-auto', left ? 'bg-background' : 'px-6 py-5')}>
        {mapLayer}
        <div className={cn(!left && 'max-w-[1180px] mx-auto')}>
          {left ? (
            <div className="flex flex-col">
              <TopicSidePanel
                compact
                tab={topicTab}
                onTabChange={setTopicTab}
                collapsed={topicCollapsed}
                onCollapsedChange={setTopicCollapsed}
                materials={<>{left(onOpenPage)}<TopicDocumentOutline body={documentBody} /></>}
                relations={topicRelations}
              />
              <div className="min-w-0 p-4 sm:p-6">
                <div className="mx-auto max-w-[800px]">{breadcrumb}</div>
                <Card className="mx-auto max-w-[800px] gap-6 overflow-visible rounded-lg shadow-none ring-border/40 [--card-spacing:--spacing(6)] sm:[--card-spacing:--spacing(8)]">
                  <CardHeader>{header}</CardHeader>
                  <CardContent ref={setDocumentBody} className="[&_[data-slot=wiki-editor]]:p-0">{body(onOpenPage)}</CardContent>
                </Card>
              </div>
            </div>
          ) : (
            <>
              {header}
              <div className={cn('flex flex-col lg:flex-row gap-8', header && 'mt-5')}>
                <div className="flex-1 min-w-0">{body(onOpenPage)}</div>
                <aside className="w-full lg:w-[400px] shrink-0 space-y-4">
                  <RelationGraph onContainer={setMapContainer} />
                  {aside}
                </aside>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  const leftPanel = left ? (
    <TopicSidePanel
      tab={topicTab}
      onTabChange={setTopicTab}
      collapsed={topicCollapsed}
      onCollapsedChange={setTopicCollapsed}
      materials={<>
        {left((rel, opts) => peek.openPeek(rel, { ...opts, readOnly: true }))}
        <TopicDocumentOutline body={documentBody} />
      </>}
      relations={topicRelations}
    />
  ) : null;

  return (
    <div className="h-full flex">
      {mapLayer}
      {/* 栏区子树都能拿到开栏函数：主栏正文里的常驻编辑器由 WikiPage 构造，只能靠 context 接 */}
      <PeekContext.Provider value={peek.openPeek}>
        {leftPanel}
        <div className="flex-1 min-w-0 flex flex-col">
          {multi && (
            <ColumnBar
              open={peek.open}
              index={index}
              focused={peek.focused}
              onFocus={i => { peek.focusColumn(i); peek.setFocused(peek.open[i]); }}
              onCloseAll={peek.closeAll}
            />
          )}
          <div ref={peek.stripRef} className="flex-1 min-h-0 overflow-x-auto overflow-y-hidden">
            {/* 单页模式内边距归主栏自己（跟着正文一起滚），多栏模式才由栏区统一留边 */}
            <div className={cn('h-full flex', multi && 'px-6 py-5')} style={{ gap: GAP }}>
              <ColumnFrame
                bare={!multi}
                width={peek.colW}
                focused={multi && peek.focused === null}
                onFocusIn={() => peek.setFocused(null)}
                dot={typeDotClass(page.type)}
                title={title}
                titleHint={page.rel}
                bodyClassName={left ? (multi ? 'p-3' : 'p-5 xl:p-8') : (multi ? 'px-6 pt-4 pb-6' : 'px-6 py-5')}
                actions={<span className="shrink-0 text-[11px] text-muted-foreground">可编辑</span>}
              >
                {left ? (
                  <div className="mx-auto w-full max-w-[800px]">
                    {breadcrumb}
                    <Card className={cn('w-full gap-6 overflow-visible rounded-lg shadow-none ring-border/40', multi ? '[--card-spacing:--spacing(4)]' : '[--card-spacing:--spacing(6)] xl:[--card-spacing:--spacing(8)]')}>
                      <CardHeader>{header}</CardHeader>
                      <CardContent ref={setDocumentBody} className="[&_[data-slot=wiki-editor]]:p-0">{body(peek.openPeek)}</CardContent>
                    </Card>
                  </div>
                ) : (
                  <>
                    {multi ? meta : header}
                    <div className={cn(!multi && 'max-w-[720px]', (multi ? meta : header) && 'mt-5')}>
                      {body(peek.openPeek)}
                    </div>
                  </>
                )}
              </ColumnFrame>
              {peek.open.map(rel => (
                <PeekColumn
                  key={rel}
                  rel={rel}
                  page={index.byRel.get(rel)}
                  names={names}
                  width={peek.colW}
                  pinned={peek.pinned.has(rel)}
                  focused={peek.focused === rel}
                  onFocusIn={() => peek.setFocused(rel)}
                  locate={peek.anchor?.rel === rel
                    ? { blockId: peek.anchor.blockId, seq: peek.anchor.seq }
                    : undefined}
                  onLocated={peek.clearAnchor}
                  onClose={() => peek.closePeek(rel)}
                  onTogglePin={() => peek.togglePin(rel)}
                  onOpenPage={() => onOpenPage(rel)}
                  readOnly={peek.readOnly.has(rel)}
                  onOpenPeek={(target, opts) => peek.openPeek(target, peek.readOnly.has(rel) ? { ...opts, readOnly: true } : opts)}
                />
              ))}
            </div>
          </div>
        </div>

      </PeekContext.Provider>
      {!left && <RailPanel
        tier={tier}
        page={focusedPage}
        isMain={focusedPage.rel === page.rel}
        index={index}
        names={names}
        aside={aside}
        onOpenPage={peek.openPeek}
        onGraphContainer={setMapContainer}
        onResetMap={() => setHomeRequest(value => value + 1)}
        revealGraph={revealGraph}
      />}
    </div>
  );
}

/**
 * 右栏形态由栏数定：一栏时不变（400 整块），两栏缩成文字栏，三栏起缩成图标轨。
 */
function railTier(count: number): RailTier {
  if (count === 1) return 'full';
  return count === 2 ? 'text' : 'icon';
}

/** 栏区顶部的工具条：开了栏才出，左边是定位用的标题 chip，右边报栏数并一键收摊 */
function ColumnBar({ open, index, focused, onFocus, onCloseAll }: {
  open: string[];
  index: WikiIndex;
  /** 聚焦栏：主栏不在 chip 里，所以只高亮预览栏那几个 */
  focused: string | null;
  onFocus: (index: number) => void;
  onCloseAll: () => void;
}) {
  return (
    <div className="h-8 shrink-0 flex items-center gap-2 px-6 border-b border-border">
      <div className="flex-1 min-w-0 flex items-center gap-1.5 overflow-x-auto">
        {open.map((rel, i) => (
          <button
            key={rel}
            onClick={() => onFocus(i)}
            title={rel}
            className={cn(
              'h-5 shrink-0 max-w-[160px] truncate px-2 rounded-full text-[11px] transition-colors',
              focused === rel
                ? 'bg-primary/10 text-primary'
                : 'bg-muted text-foreground/80 hover:bg-muted/70',
            )}
          >
            {index.byRel.get(rel)?.title ?? rel}
          </button>
        ))}
      </div>
      <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">{open.length} 栏</span>
      <button
        onClick={onCloseAll}
        title="关闭全部（固定的栏留下）"
        className="h-5 shrink-0 inline-flex items-center gap-1 px-2 rounded-md text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
      >
        <X className="h-3 w-3" />
        关闭全部
      </button>
    </div>
  );
}
