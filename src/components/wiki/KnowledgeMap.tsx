import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { ArrowRight, ChevronDown, LocateFixed, Maximize2, Minus, Plus, Search, X } from '@/components/ui/icons';
import { describeMapEdge } from '@/services/wiki/relationMap';
import type { GraphPoint, GraphPositions, RelationMap, RelationMapEdge, RelationMapNode, RelationMapNodeType } from '@/services/wiki/relationMapTypes';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { readFile } from '@/services/wiki/wikiService';
import { findBlockText } from '@/services/wiki/blockIds';
import { clampIntoRegion, mapPlacement, nearestPointOnRect, orphanZoneRect, regionAssignment, topicMembers, topicRegionRect, type RegionRect } from '@/services/wiki/topicRegions';
import { labelVisibleAt, satelliteBookOf, satellitePositions } from '@/services/wiki/satellites';
import { fitLabel, GraphNodeGlyph, GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH, INK, MapCategorySwatch, MapLegend, nodeTier } from './GraphNodeGlyph';
import { MAP_CATEGORIES, mapCategoryOf } from './wikiVisuals';
import { useKnowledgeMapLayout } from './useKnowledgeMapLayout';
import { estimatePinWidth, offscreenPins, PIN_HEIGHT, type PinTarget } from './mapPins';
import { useMapHoverStore } from '@/stores/mapHoverStore';
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';

const TYPES: RelationMapNodeType[] = MAP_CATEGORIES.flatMap(category => category.types);
const typeLabel = (type: RelationMapNodeType) => mapCategoryOf(type).label;
type View = { x: number; y: number; scale: number };
const CARD_WIDTH = 236;
/** 以某页为中心取景的最低倍率：邻居装不下也不再缩到字看不清（与近看门槛同值） */
const COMPACT_MIN_SCALE = 0.75;
/** 不在强调范围里的节点、区域与线画成背景的不透明度 */
const BACKGROUND_OPACITY = 0.28;
/** 「未归类」框当成一块区域选中 / 拖动时用的 id（不是图里的节点） */
const UNCLASSIFIED_ZONE = '__unclassified__';
/** 悬停 / 选中时不相邻的节点与线淡到多少 */
const DIM_OPACITY = 0.25;
/** 跨区域的引用线默认几乎不见，点亮时才到 1 */
const CROSS_EDGE_OPACITY = 0.15;
/** 远看时主题卡片之间那根淡线 */
const FAR_LINK_OPACITY = 0.18;
/** 语义缩放的两道门槛：低于 FAR 看主题卡片，低于 MID 只看原文 */
const FAR_SCALE = 0.5;
const MID_SCALE = 0.75;
/** 聚焦一个区域时最多放大到多少 */
const FOCUS_MAX_SCALE = 1.6;
/** 缩放的下限：滚轮 / 按钮缩小、取景装下整个主题框都不低于它 */
const MIN_SCALE = 0.15;
/** 远看时每张主题卡片最多画几颗缩略点 */
const FAR_DOTS = 8;
/** 远看的主题卡片：屏幕像素定尺寸，不随倍率缩放 */
const CARD_W = 184;
const CARD_H = 84;
const CARD_GAP = 16;
/** 远看网格装不下画布高时最多缩到多少，再小就允许超出、靠拖动上下平移 */
const FAR_GRID_MIN_SCALE = 0.6;
/** 远看单击卡片后等多久再取景进近看：留出双击打开主题页的余地 */
const FAR_CLICK_DELAY = 220;
/** 主题下拉里「全部」的取值 */
const ALL_TOPICS = '';
/** 右上角筛选下拉的触发按钮 */
const FILTER_TRIGGER = 'flex h-6 items-center gap-1 rounded-md border border-border bg-background px-2 text-meta outline-hidden hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring';
/** 画布照原型是一块浅灰的地（不再画点阵），上面放白色胶囊节点 */
const MAP_GROUND = { backgroundColor: 'var(--sidebar)' } as const;
/** 主题区域：比地再深一点点的灰块，平时不描边（悬停 / 选中才出边）；design-token-exception: 自绘图形的灰阶 */
const REGION_FILL = 'rgb(0 0 0 / 0.028)';
const REGION_STROKE = 'var(--border)';
/** 抽屉小图右下角工具组里的按钮 */
const DRAWER_TOOL = 'flex size-6 items-center justify-center rounded-md text-fg-2 hover:bg-muted hover:text-foreground disabled:cursor-default disabled:opacity-40';
/** 本篇新连上的线（与屏外那一端的指引签）闪多久 */
const FLASH_MS = 1200;
/** 拖动 / 滚轮缩放停手多久后提交一次取景（指引签、远看网格等跟着更新） */
const SETTLE_MS = 150;
/** 滚轮每单位 deltaY 的缩放指数；触控板捏合（ctrlKey）的 deltaY 小一个量级，灵敏度单独给 */
const WHEEL_GAIN = 0.002;
const PINCH_GAIN = 0.01;

const viewTransform = (view: View) => `translate(${view.x},${view.y}) scale(${view.scale})`;
/** 抽屉里字号反向放大的倍数，按 0.05 取整：缩放途中不必每一帧都重排文字 */
const drawerLabelScale = (scale: number) => Math.round(Math.max(1, Math.min(1 / scale, 1 / COMPACT_MIN_SCALE)) * 20) / 20;

/** 详情卡第一行「分类 · 挂在哪」的后半段：总结属于哪个主题，摘录挂在原书下，其他类型没有 */
export function describeAttachment(node: RelationMapNode, graph: RelationMap): string | null {
  const relations = graph.edges.flatMap(edge => edge.relations);
  const titleOf = (id: string) => graph.nodes.find(n => n.id === id)?.title ?? null;
  if (node.type === 'output') {
    const parent = relations.find(r => r.kind === 'includes' && r.target === node.id);
    return parent ? titleOf(parent.source) : null;
  }
  if (node.type === 'excerpt') {
    const book = relations.find(r => r.kind === 'book' && r.source === node.id);
    return book ? titleOf(book.target) : null;
  }
  return null;
}

/** 某节点自己 + 一层邻居（连带邻居归属的原书）：局部小图的范围、「查看关系」的取景都按它 */
export function knowledgeNeighborhood(graph: RelationMap, centerId: string): Set<string> {
  const result = new Set([centerId]);
  for (const edge of graph.edges) {
    if (edge.source === centerId) result.add(edge.target);
    if (edge.target === centerId) result.add(edge.source);
  }
  for (const edge of graph.edges) {
    for (const relation of edge.relations) {
      if (relation.kind === 'book' && result.has(relation.source)) result.add(relation.target);
    }
  }
  return result;
}

/** 取景装下 visible：倍率不超过 1；给了 minScale 就不再缩到它以下（装不下的部分留在屏外） */
export function fitKnowledgeView(positions: GraphPositions, visible: Set<string>, width: number, height: number, center?: GraphPoint, minScale = 0): View | null {
  const points = [...visible].map(id => positions[id]).filter(Boolean);
  if (!points.length || width <= 48 || height <= 48) return null;
  const left = Math.min(...points.map(p => p.x)) - GRAPH_NODE_WIDTH / 2;
  const right = Math.max(...points.map(p => p.x)) + GRAPH_NODE_WIDTH / 2;
  const top = Math.min(...points.map(p => p.y)) - GRAPH_NODE_HEIGHT / 2;
  const bottom = Math.max(...points.map(p => p.y)) + GRAPH_NODE_HEIGHT / 2;
  const x = center?.x ?? (left + right) / 2, y = center?.y ?? (top + bottom) / 2;
  const scale = Math.max(minScale, Math.min(1, (width - 48) / (2 * Math.max(x - left, right - x)), (height - 48) / (2 * Math.max(y - top, bottom - y))));
  return { scale, x: width / 2 - x * scale, y: height / 2 - y * scale };
}

export function visibleKnowledgeNodes(graph: RelationMap, types: Set<RelationMapNodeType>): Set<string> {
  return new Set(graph.nodes.filter(n => types.has(n.type)).map(n => n.id));
}

export type OutputMapContext = {
  citedRels: Set<string>;
  citedBlocks: Map<string, string[]>;
  onCite: (page: WikiPage) => void;
  onBrowse: () => void;
};

function useOutputQuote(root: string, page: WikiPage | undefined, blockId: string | undefined): string | null {
  const rel = page?.rel;
  const stamp = page?.mtimeMs ?? 0;
  const key = JSON.stringify([root, rel, blockId, stamp]);
  const [quote, setQuote] = useState<{ key: string; text: string | null } | null>(null);
  useEffect(() => {
    if (!rel || !blockId) return;
    let alive = true;
    void readFile(root, rel)
      .then(markdown => { if (alive) setQuote({ key, text: findBlockText(markdown, blockId) }); })
      .catch(() => {});
    return () => { alive = false; };
  }, [root, rel, blockId, stamp, key]);
  return quote?.key === key ? quote.text : null;
}

export interface KnowledgeMapProps {
  root: string;
  graph: RelationMap;
  /**
   * 以哪个节点为中心（初始聚焦、「回到本页」）。不传 = 整库地图：不聚焦任何节点、铺开显示全部；
   * 与 embedded 同用时就地填满容器，并带上搜索与类型筛选（主题首页的「地图」视图）。
   */
  centerId?: string;
  openRels?: Set<string>;
  canPrune: boolean;
  loading?: boolean;
  error?: string | null;
  embedded?: boolean;
  container?: HTMLElement | null;
  onExpand?: () => void;
  homeRequest?: number;
  output?: OutputMapContext;
  onClose: () => void;
  onOpenPage: (rel: string) => void;
  onOpenBook: (id: string) => void;
  /** 展示层范围；布局和坐标仍由完整 graph 计算，避免范围切换破坏全局位置。 */
  scope?: Set<string>;
  /** 局部小图不出自己的标题行（「局部关系图」+ 放大）：外面的容器已经有标题和放大按钮 */
  bare?: boolean;
  /** 强调范围：传了就照画整张图，范围外的节点、主题区域与线淡成背景（仍可点、可悬停） */
  emphasis?: Set<string>;
  /** 抽屉版小图的高度（默认 300）；铺在主题首页时更高 */
  height?: number;
}

export function KnowledgeMap({ root, graph, centerId, openRels, canPrune, loading = false, error, embedded = false, container, onExpand, homeRequest, output, onClose, onOpenPage, onOpenBook, scope, bare = false, emphasis, height }: KnowledgeMapProps) {
  const { t } = useTranslation('map');
  const outputEmpty = !!output && output.citedRels.size === 0;
  /** 挂在某一页边上的局部小图；整库嵌入（无中心）虽然也不开浮层，但按完整地图的版式排 */
  const compact = embedded && !!centerId;
  /** 主题工作区地图抽屉里的那张小图：卡片外观、字号反缩放、横排工具组、图例，并与下方列表悬停联动 */
  const drawer = compact && bare;
  /** 摘录是贴在原文旁的卫星：不进力导向（布局 hook 自己剔掉），坐标由原文派生 */
  const satelliteBooks = useMemo(() => satelliteBookOf(graph), [graph]);
  const layout = useKnowledgeMapLayout(root, graph, canPrune, loading || outputEmpty);
  const positions = useMemo(() => ({ ...layout.positions, ...satellitePositions(graph, layout.positions) }), [graph, layout.positions]);
  const maskId = `knowledge-map-${useId().replace(/:/g, '')}`;
  const svgRef = useRef<SVGSVGElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const restoreEmbeddedFocus = useRef(false);
  const [size, setSize] = useState({ width: 800, height: 480 });
  const sizeRef = useRef(size);
  /** 选中的节点；选中的是主题 = 选中这块主题区域：其他区域淡成背景，标题行变面包屑 */
  const [focusId, setFocusId] = useState<string | null>(centerId ?? null);
  /** 选中过主题（或未归类框）、还没清掉选中：期间点了框里的节点也算，怎么缩都画节点、不切主题卡片 */
  const [topicHeld, setTopicHeld] = useState(false);
  /** 远看单击了卡片、还没开始取景：这段时间卡片不能消失，留给双击打开主题页 */
  const [cardPending, setCardPending] = useState(false);
  const [hoverTopic, setHoverTopic] = useState<string | null>(null);
  const selectedTopicRef = useRef<string | null>(null);
  const clearSelectionRef = useRef<() => void>(() => {});
  /** 右上角筛选下拉开着时，Esc / Tab 交给菜单自己处理 */
  const menuOpenRef = useRef(false);
  /** 弹层模式下菜单挂进地图浮层里，否则会被 z-[70] 的浮层盖住 */
  const [overlayEl, setOverlayEl] = useState<HTMLDivElement | null>(null);
  const farClickTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 远看网格装不下时上下平移的范围；不在远看为 undefined，远看但装得下为 null（不平移） */
  const farPanRef = useRef<{ min: number; max: number } | null | undefined>(undefined);
  /** 详情卡片只跟着用户点出来的节点走：打开页面时默认聚焦本页，但不弹卡片 */
  const [cardId, setCardId] = useState<string | null>(null);
  const focusContext = useRef({ root, centerId });
  const [locateId, setLocateId] = useState<string | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const listHover = useMapHoverStore(s => (drawer ? s.id : null));
  const setSharedHover = useMapHoverStore(s => s.set);
  /** 地图上自己悬停的优先；抽屉里再看列表那边停在哪 */
  const hoverAny = hoverId ?? listHover;
  useEffect(() => {
    if (!drawer) return;
    setSharedHover(hoverId);
  }, [drawer, hoverId, setSharedHover]);
  useEffect(() => () => { if (drawer) setSharedHover(null); }, [drawer, setSharedHover]);
  const [types, setTypes] = useState(() => new Set(TYPES));
  const [fitRequested, setFitRequested] = useState(!centerId);
  /** 整库嵌入：用户动手（拖动、缩放、聚焦、定位、搜索）之前，画布尺寸变了就重新铺开全部 */
  const autoFit = useRef(!centerId);
  const fittedSize = useRef<{ width: number; height: number } | null>(null);
  const [relationId, setRelationId] = useState<string | null>(centerId ?? null);
  const [query, setQuery] = useState('');
  const [candidatesOpen, setCandidatesOpen] = useState(false);
  const [candidateIndex, setCandidateIndex] = useState(0);
  /**
   * 取景存在 viewRef 里，渲染一律读它；state 只用来触发重渲染。拖动 / 缩放途中只改世界层的 transform（moveView），
   * 不重渲染整张图，期间别的原因重渲染也不会把画面拉回旧取景
   */
  const [, setView] = useState<View | null>(null);
  /** moveView 本帧已整张重画过：帧末的 rAF 句柄；renderPending = 这一帧里又有没画的取景 */
  const renderFrame = useRef<number | null>(null);
  const renderPending = useRef(false);
  /** 远看捏合放大跳进主题 / 节点视图后，这段时间内的缩放事件不再处理，免得打断取景动画 */
  const zoomLockUntil = useRef(0);
  const viewRef = useRef<View>({ x: 0, y: 0, scale: 1 });
  const view = viewRef.current;
  const worldRef = useRef<SVGGElement>(null);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 上次渲染时的语义缩放档位：取景跨档才需要立刻重渲染 */
  const renderedZoom = useRef({ key: '', far: false });
  const placeCard = useRef<() => void>(() => {});
  const panFrame = useRef<number | null>(null);
  const pointers = useRef(new Map<number, GraphPoint>());
  const drag = useRef<{ nodeId?: string; regionId?: string; moved: boolean; start: GraphPoint; nodeStart?: GraphPoint; regionStart?: GraphPositions } | null>(null);
  const suppressClickUntil = useRef(0);
  const cardRef = useRef<HTMLElement>(null);
  const [cardHeight, setCardHeight] = useState(0);
  /** 本篇新连上的边：闪 FLASH_MS 后清空 */
  const [flashIds, setFlashIds] = useState<Set<string>>(() => new Set());
  /** 上一版图里与本篇相连的边，连同当时的根与中心：只有同根同中心的前后两版才比 */
  const centerEdges = useRef<{ root: string; centerId?: string; ids: Set<string> } | null>(null);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nodes = useMemo(() => new Map(graph.nodes.map(n => [n.id, n])), [graph]);
  const members = useMemo(() => topicMembers(graph), [graph]);
  /** 画进哪个区域：文件存放在哪个主题文件夹就画进哪个；别的主题引用它，由引用线连过来 */
  const assigned = useMemo(() => regionAssignment(graph), [graph]);
  /** 地图上的摆放：主题成员 / 未归类 */
  const placements = useMemo(() => mapPlacement(graph), [graph]);
  /** 和任何主题都不沾的：收进「未归类」框，名字始终显示 */
  const orphans = useMemo(() => new Set([...placements].filter(([, p]) => p.kind === 'unclassified').map(([id]) => id)), [placements]);
  const visible = useMemo(() => {
    const all = visibleKnowledgeNodes(graph, types);
    const result = scope ? new Set([...all].filter(id => scope.has(id))) : all;
    // 卫星只跟着自己的原文出现
    for (const [id, book] of satelliteBooks) if (!result.has(book)) result.delete(id);
    return result;
  }, [graph, scope, types, satelliteBooks]);
  /** 主题不画成节点，画成包住归属成员的区域；主题自己的坐标只在没有可见成员时当落脚点 */
  const regions = useMemo(() => graph.nodes.flatMap(node => {
    const anchor = positions[node.id];
    if (node.type !== 'question' || !visible.has(node.id) || !anchor) return [];
    // 卫星贴在原文身上、离它不超过 24px，落在内边距里；不把它们当整格节点算，免得把框顶撑高、同一行的框对不齐
    const points = graph.nodes.filter(n => assigned.get(n.id) === node.id && visible.has(n.id) && !satelliteBooks.has(n.id)).map(n => positions[n.id]).filter(Boolean);
    return [{ node, rect: topicRegionRect(points, anchor) }];
  }), [graph, assigned, visible, positions, satelliteBooks]);
  const regionOf = (topicId: string) => topicId === UNCLASSIFIED_ZONE ? orphanZone ?? undefined : regions.find(region => region.node.id === topicId)?.rect;
  /** 未归类软区：可见孤立节点的外接框 */
  const orphanZone = useMemo(() => orphanZoneRect([...orphans].filter(id => visible.has(id)).map(id => positions[id]).filter(Boolean)), [orphans, visible, positions]);
  /**
   * 引用主题的线：一端是主题、另一端是普通节点的边，从节点画到区域边框上离它最近的点。
   * 节点就画在这个区域里（归属）就不画；画在别的主题里、被这个主题引用的，从它所在的位置连过来
   */
  const topicLinks = useMemo(() => graph.edges.flatMap(edge => {
    const sourceIsTopic = nodes.get(edge.source)?.type === 'question';
    if (sourceIsTopic === (nodes.get(edge.target)?.type === 'question')) return [];
    const topicId = sourceIsTopic ? edge.source : edge.target;
    const nodeId = sourceIsTopic ? edge.target : edge.source;
    const rect = regions.find(region => region.node.id === topicId)?.rect;
    const point = positions[nodeId];
    if (!rect || !point || !visible.has(nodeId) || assigned.get(nodeId) === topicId) return [];
    if (point.x >= rect.x && point.x <= rect.x + rect.width && point.y >= rect.y && point.y <= rect.y + rect.height) return [];
    const from = { x: point.x, y: point.y - 8 };
    return [{ edge, topicId, nodeId, from, to: nearestPointOnRect(from, rect) }];
  }), [graph, nodes, regions, positions, visible, assigned]);
  /**
   * 语义缩放：整库地图拉远到 FAR 以下只看主题卡片，MID 以下不画卫星（缩到几像素看不清）；局部小图本来就小、取景常低于 0.75，始终按近看画。
   * 选中主题期间不管缩到多小都画这个主题的节点，不切卡片（大主题取景常低于 FAR）
   */
  const regionPicked = !compact && !!focusId && (focusId === UNCLASSIFIED_ZONE || nodes.get(focusId)?.type === 'question');
  const holdNodes = !compact && !cardPending && (regionPicked || (topicHeld && !!focusId));
  const modeAt = (scale: number): 'far' | 'mid' | 'near' => compact ? 'near' : scale < FAR_SCALE && !holdNodes ? 'far' : scale < MID_SCALE ? 'mid' : 'near';
  const tierScaleAt = (scale: number) => compact ? Math.max(scale, 1) : scale;
  /** 语义缩放档位：远看 / 中看 / 近看、各类型出不出字、抽屉字号；同一档内缩放画面长得一样，只差 transform */
  const zoomKey = (scale: number) => [
    modeAt(scale),
    Number(holdNodes && scale < MID_SCALE),
    ...TYPES.map(type => Number(labelVisibleAt(type, tierScaleAt(scale), false))),
    Number(labelVisibleAt('book', tierScaleAt(scale), true)),
    drawer ? drawerLabelScale(scale) : '',
  ].join('|');
  const mode = modeAt(view.scale);
  const tierScale = tierScaleAt(view.scale);
  renderedZoom.current = { key: zoomKey(view.scale), far: mode === 'far' };
  const showSatellites = mode === 'near';
  const glyphNodes = graph.nodes.filter(n => {
    if (n.type === 'question' || !visible.has(n.id) || !positions[n.id] || mode === 'far') return false;
    return satelliteBooks.has(n.id) ? showSatellites : true;
  });
  const focused = focusId && visible.has(focusId) ? nodes.get(focusId) : undefined;
  /** 选中的主题：只有完整地图有这个状态，局部小图的区域不可选 */
  const selectedTopic = !compact && focused?.type === 'question' ? focused.id : null;
  /** 选中的是「未归类」框：和选中主题一样，其他淡成背景、标题行变面包屑 */
  const zoneSelected = !compact && focusId === UNCLASSIFIED_ZONE && !!orphanZone;
  selectedTopicRef.current = selectedTopic ?? (zoneSelected ? UNCLASSIFIED_ZONE : null);
  /** 选中主题时的强调范围：主题 + 画在它里面的成员；选中未归类 = 框里的；外面传的 emphasis 优先 */
  const focusSet = useMemo(() => {
    if (zoneSelected) return new Set(orphans);
    if (!selectedTopic) return null;
    const result = new Set([selectedTopic]);
    for (const [id, topicId] of assigned) if (topicId === selectedTopic) result.add(id);
    return result;
  }, [selectedTopic, assigned, zoneSelected, orphans]);
  const activeEmphasis = emphasis ?? focusSet ?? undefined;
  const citablePage = focusContext.current.root === root && focusContext.current.centerId === centerId && focused?.id !== centerId && focused?.type !== 'book' ? focused?.page : undefined;
  const cited = !!citablePage && !!output?.citedRels.has(citablePage.rel);
  const quote = useOutputQuote(root, cited ? citablePage : undefined, cited ? output?.citedBlocks.get(citablePage!.rel)?.[0] : undefined);
  const candidates = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return term ? graph.nodes.filter(n => scope?.has(n.id) !== false && n.title.toLocaleLowerCase().includes(term)) : [];
  }, [graph, query, scope]);
  const highlights = useMemo(() => {
    const id = hoverAny ?? focused?.id;
    if (!id) return null;
    const result = new Set([id]);
    if (nodes.get(id)?.type === 'question') {
      for (const member of members.get(id) ?? []) result.add(member);
      return result;
    }
    for (const edge of graph.edges) {
      if (edge.source === id) result.add(edge.target);
      if (edge.target === id) result.add(edge.source);
    }
    return result;
  }, [graph, nodes, members, hoverAny, focused?.id]);

  const inBackground = (id: string) => !!activeEmphasis && !activeEmphasis.has(id);

  const clearSettle = () => { if (settleTimer.current) { clearTimeout(settleTimer.current); settleTimer.current = null; } };
  /** 立刻按当前取景重渲染 */
  const updateView = (next: View) => { clearSettle(); viewRef.current = next; setView(next); };
  /**
   * 连续拖动 / 缩放的一步：同一语义档位里只改世界层 transform 与详情卡片位置，停手 SETTLE_MS 后再提交；
   * 跨档（远看 / 中看、出字分层、抽屉字号）或远看（网格用屏幕坐标）时立刻提交
   */
  const moveView = (next: View) => {
    viewRef.current = next;
    if (renderedZoom.current.far || zoomKey(next.scale) !== renderedZoom.current.key || !worldRef.current) {
      // 一帧最多整张重画一次：触控板一帧能来好几个事件，在档位边上来回跨时每个都重画会卡住；
      // 这一帧已经画过就只记下取景，帧末再画最新的一次
      if (renderFrame.current !== null) { renderPending.current = true; return; }
      updateView(next);
      renderFrame.current = requestAnimationFrame(() => {
        renderFrame.current = null;
        if (renderPending.current) { renderPending.current = false; updateView(viewRef.current); }
      });
      return;
    }
    worldRef.current.setAttribute('transform', viewTransform(next));
    placeCard.current();
    clearSettle();
    settleTimer.current = setTimeout(() => { settleTimer.current = null; setView(viewRef.current); }, SETTLE_MS);
  };
  /** 停手：还有没提交的取景就提交 */
  const settleView = () => { if (settleTimer.current) updateView(viewRef.current); };
  const stopPan = () => { if (panFrame.current !== null) { cancelAnimationFrame(panFrame.current); panFrame.current = null; } };
  const markInteracted = () => { autoFit.current = false; };
  const measureViewport = useCallback(() => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (rect?.width && rect.height && (rect.width !== sizeRef.current.width || rect.height !== sizeRef.current.height)) {
      const next = { width: rect.width, height: rect.height };
      const current = viewRef.current;
      const shifted = { ...current, x: current.x + (next.width - sizeRef.current.width) / 2, y: current.y + (next.height - sizeRef.current.height) / 2 };
      sizeRef.current = next;
      viewRef.current = shifted;
      setView(shifted);
      setSize(next);
    }
    return sizeRef.current;
  }, []);
  const locate = (node: RelationMapNode) => {
    markInteracted();
    setTypes(current => new Set([...current, ...mapCategoryOf(node.type).types, ...(satelliteBooks.has(node.id) ? mapCategoryOf('book').types : [])]));
    setFocusId(node.id);
    setCardId(node.id);
    setLocateId(node.id);
    setCandidatesOpen(false);
  };
  const open = (node: RelationMapNode) => {
    if (!node.available || performance.now() < suppressClickUntil.current) return;
    restoreEmbeddedFocus.current = false;
    if (node.type === 'book' && node.bookId) onOpenBook(node.bookId);
    else if (node.page) onOpenPage(node.page.rel);
  };
  const clearFilters = () => { setTypes(new Set(TYPES)); };
  const toggleCategory = (categoryTypes: RelationMapNodeType[], on: boolean) => setTypes(current => {
    const next = new Set(current);
    for (const type of categoryTypes) { if (on) next.add(type); else next.delete(type); }
    return next;
  });
  const zoomBy = (factor: number) => {
    // 远看点「+」同理：卡片不跟倍率走，直接切出节点
    if (renderedZoom.current.far && factor > 1) { farZoomIn(null); return; }
    markInteracted();
    const { width, height } = sizeRef.current;
    const previous = viewRef.current;
    const scale = Math.max(MIN_SCALE, Math.min(3, previous.scale * factor));
    const ratio = scale / previous.scale;
    updateView({ scale, x: width / 2 - (width / 2 - previous.x) * ratio, y: height / 2 - (height / 2 - previous.y) * ratio });
  };
  const viewRelations = (id: string) => {
    clearFilters();
    setQuery('');
    setCandidatesOpen(false);
    setHoverId(null);
    setLocateId(null);
    setFitRequested(false);
    markInteracted();
    setFocusId(id);
    setRelationId(id);
  };
  /** 平滑过渡到目标取景（减弱动态时直接跳过去） */
  const animateView = (to: View, ms = 240) => {
    stopPan();
    const from = viewRef.current;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) { updateView(to); return; }
    const start = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / ms), eased = 1 - (1 - k) ** 3;
      const next = { scale: from.scale + (to.scale - from.scale) * eased, x: from.x + (to.x - from.x) * eased, y: from.y + (to.y - from.y) * eased };
      if (k < 1) moveView(next); else updateView(next);
      panFrame.current = k < 1 ? requestAnimationFrame(step) : null;
    };
    panFrame.current = requestAnimationFrame(step);
  };
  /** 取景装下一块矩形：整块都在画面里，宁可缩小（名字收起、悬停再看）；最多放大到 FOCUS_MAX_SCALE */
  const viewForRect = (rect: RegionRect): View => {
    const { width, height } = sizeRef.current;
    const scale = Math.max(MIN_SCALE, Math.min(FOCUS_MAX_SCALE, (width - 64) / rect.width, (height - 64) / rect.height));
    return { scale, x: width / 2 - (rect.x + rect.width / 2) * scale, y: height / 2 - (rect.y + rect.height / 2) * scale };
  };
  /** 选中一个主题（单击 = 查看）：它保持原样并描边、其他淡成背景；不弹详情卡、不动取景。双击才打开 */
  const selectTopic = (topicId: string) => {
    if (!regionOf(topicId)) return;
    markInteracted();
    setFocusId(topicId);
    setCardId(null);
  };
  /** 取景到一块主题区域（「查看关系」、主题下拉、远看点卡片） */
  const frameTopic = (topicId: string) => {
    const rect = regionOf(topicId);
    if (!rect) return;
    markInteracted();
    setCardPending(false);
    animateView(viewForRect(rect));
  };
  /**
   * 远看时往里捏 / 滚：卡片按屏幕排、不跟倍率走，慢慢放大到 FAR 才切节点等于一路没反应。
   * 所以一放大就直接进去：指着主题卡片 = 和单击一样选中并取景这个主题；指着空白 = 整张图放到 FAR 倍率切成节点
   */
  const farZoomIn = (target: EventTarget | null) => {
    zoomLockUntil.current = performance.now() + 320;
    const card = target instanceof Element ? target.closest('[data-topic-card]') : null;
    if (card) {
      const key = card.getAttribute('data-topic-card')!;
      const zoneId = key === 'orphans' ? UNCLASSIFIED_ZONE : key;
      cancelFarClick();
      selectTopic(zoneId);
      frameTopic(zoneId);
      return;
    }
    markInteracted();
    const { width, height } = sizeRef.current;
    const fit = fitKnowledgeView(positions, visible, width, height);
    if (!fit) return;
    const center = { x: (width / 2 - fit.x) / fit.scale, y: (height / 2 - fit.y) / fit.scale };
    const scale = Math.max(fit.scale, FAR_SCALE);
    animateView({ scale, x: width / 2 - center.x * scale, y: height / 2 - center.y * scale });
  };
  /** 清选中：全部恢复亮，取景不动 */
  const clearSelection = () => {
    setFocusId(null);
    setCardId(null);
  };
  clearSelectionRef.current = clearSelection;
  /** 退出选中：清选中并回到整库铺开 */
  const exitFocus = () => {
    clearSelection();
    const { width, height } = sizeRef.current;
    const next = fitKnowledgeView(positions, visible, width, height);
    if (next) animateView(next);
  };
  const returnHome = () => {
    setCardId(null);
    if (centerId) { viewRelations(centerId); return; }
    clearFilters();
    setFocusId(null);
    if (selectedTopic || zoneSelected) { exitFocus(); return; }
    setFitRequested(true);
  };

  useEffect(() => {
    focusContext.current = { root, centerId };
    setFocusId(centerId ?? null);
    setCardId(null);
    setTypes(new Set(TYPES));
    setQuery('');
    setCandidatesOpen(false);
    setLocateId(null);
    setFitRequested(!centerId);
    autoFit.current = !centerId;
    fittedSize.current = null;
    setRelationId(centerId ?? null);
    setHoverId(null);
    setHoverTopic(null);
    pointers.current.clear();
    drag.current = null;
  }, [root, centerId, homeRequest, outputEmpty]);

  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    measureViewport();
    const observer = new ResizeObserver(measureViewport);
    observer.observe(svg);
    return () => observer.disconnect();
  }, [embedded, container, measureViewport]);

  useEffect(() => {
    if (embedded) return;
    const previous = restoreEmbeddedFocus.current ? null : document.activeElement;
    (searchRef.current ?? dialogRef.current?.querySelector<HTMLButtonElement>('button'))?.focus();
    return () => { if (previous instanceof HTMLElement && previous.isConnected) previous.focus(); };
  }, [embedded]);

  useLayoutEffect(() => {
    if (embedded && restoreEmbeddedFocus.current && expandRef.current) {
      expandRef.current.focus();
      restoreEmbeddedFocus.current = false;
    }
  }, [embedded, container]);

  // 定位后要把节点挪到画布中心；提交 DOM 后再量画布，避免用旧尺寸算中心。
  useLayoutEffect(() => {
    const point = locateId ? positions[locateId] : undefined;
    if (!point || !svgRef.current || outputEmpty) return;
    const viewport = measureViewport();
    // 远看 / 中看搜到的东西看不清：先把倍率抬到近看门槛再居中
    const scale = Math.max(MID_SCALE, viewRef.current.scale);
    const next = { scale, x: viewport.width / 2 - point.x * scale, y: viewport.height / 2 - point.y * scale };
    viewRef.current = next;
    setView(next);
    setLocateId(null);
  }, [locateId, positions, size, embedded, container, measureViewport, outputEmpty]);

  useLayoutEffect(() => {
    if (!fitRequested || layout.busy || !svgRef.current || outputEmpty) return;
    const viewport = measureViewport();
    const next = fitKnowledgeView(positions, visible, viewport.width, viewport.height);
    if (next) { viewRef.current = next; setView(next); fittedSize.current = viewport; }
    setFitRequested(false);
  }, [fitRequested, layout.busy, positions, visible, size, embedded, container, measureViewport, outputEmpty]);

  useLayoutEffect(() => {
    const fitted = fittedSize.current;
    if (!embedded || centerId || !autoFit.current) return;
    if (!fitted || Math.abs(size.width - fitted.width) >= 8 || Math.abs(size.height - fitted.height) >= 8) setFitRequested(true);
  }, [size, embedded, centerId]);

  useLayoutEffect(() => {
    const point = relationId ? positions[relationId] : undefined;
    if (!relationId || layout.busy || !point || !svgRef.current || outputEmpty) return;
    const viewport = measureViewport();
    // 以某页为中心的取景不缩到近看门槛以下：再缩概念 / 实体就不画了，装不下的邻居留在屏外出指引签
    const next = fitKnowledgeView(positions, knowledgeNeighborhood(graph, relationId), viewport.width, viewport.height, point, COMPACT_MIN_SCALE);
    if (next) { viewRef.current = next; setView(next); }
    setRelationId(null);
  }, [relationId, layout.busy, positions, graph, size, embedded, container, measureViewport, outputEmpty]);

  useEffect(() => stopPan, []);
  useEffect(() => () => { if (settleTimer.current) clearTimeout(settleTimer.current); }, []);
  useEffect(() => () => { if (farClickTimer.current) clearTimeout(farClickTimer.current); }, []);

  // 本篇新连上的线闪一下（写下链接那一刻地图就变，闪一下让人看见变在哪）：刚挂载、换根、换中心都不算新连上
  useEffect(() => {
    const ids = new Set(centerId ? graph.edges.filter(e => e.source === centerId || e.target === centerId).map(e => e.id) : []);
    const previous = centerEdges.current;
    centerEdges.current = { root, centerId, ids };
    const sameContext = !!previous && previous.root === root && previous.centerId === centerId;
    const added = sameContext ? [...ids].filter(id => !previous.ids.has(id)) : [];
    // 同一张图上没有新边：正在闪的照旧闪完
    if (sameContext && !added.length) return;
    if (flashTimer.current) { clearTimeout(flashTimer.current); flashTimer.current = null; }
    if (!added.length) { setFlashIds(current => current.size ? new Set() : current); return; }
    setFlashIds(new Set(added));
    flashTimer.current = setTimeout(() => { flashTimer.current = null; setFlashIds(new Set()); }, FLASH_MS);
  }, [graph, root, centerId]);

  useEffect(() => () => { if (flashTimer.current) clearTimeout(flashTimer.current); }, []);

  useEffect(() => {
    if (focusId && nodes.has(focusId) && !visible.has(focusId)) setFocusId(null);
    if (hoverId && !visible.has(hoverId)) setHoverId(null);
  }, [focusId, hoverId, visible, nodes]);

  useEffect(() => {
    if (regionPicked) setTopicHeld(true);
    else if (!focusId) { setTopicHeld(false); setCardPending(false); }
  }, [regionPicked, focusId]);

  useEffect(() => {
    if (candidatesOpen) dialogRef.current?.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [candidateIndex, candidatesOpen, query]);

  useEffect(() => {
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => {
      if (menuOpenRef.current) return;
      if (event.key === 'Tab') {
        const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement | SVGElement>('button:not([disabled]), input:not([disabled]), [tabindex="0"]') ?? [])
          .filter(element => !element.closest('[aria-hidden="true"]'));
        if (!controls?.length) return;
        const first = controls[0], last = controls[controls.length - 1];
        const active = document.activeElement;
        if (!dialogRef.current?.contains(active) || (event.shiftKey ? active === first : active === last)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
        return;
      }
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (candidatesOpen) setCandidatesOpen(false);
      else if (selectedTopicRef.current) clearSelectionRef.current();
      else onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [candidatesOpen, onClose, embedded]);

  // 原生监听只挂一次，经 ref 调到本次渲染的 moveView / settleView
  const moveViewRef = useRef(moveView);
  moveViewRef.current = moveView;
  const settleViewRef = useRef(settleView);
  settleViewRef.current = settleView;
  const farZoomInRef = useRef(farZoomIn);
  farZoomInRef.current = farZoomIn;
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    let gesture: { view: View; point: GraphPoint } | null = null;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      if (performance.now() < zoomLockUntil.current) return;
      autoFit.current = false;
      const previous = viewRef.current;
      // 触控板捏合在 Chromium 里是带 ctrlKey 的滚轮，每个事件的 deltaY 只有个位数：单独给高灵敏度，
      // 再限住单次幅度，免得按住 Ctrl 滚鼠标一格就跳好几倍
      const delta = event.ctrlKey ? Math.max(-25, Math.min(25, event.deltaY)) * PINCH_GAIN : event.deltaY * WHEEL_GAIN;
      const scale = Math.max(0.15, Math.min(3, previous.scale * Math.exp(-delta)));
      if (renderedZoom.current.far && scale > previous.scale) { farZoomInRef.current(event.target); return; }
      if (panFrame.current !== null) { cancelAnimationFrame(panFrame.current); panFrame.current = null; }
      const rect = svg.getBoundingClientRect();
      const p = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const ratio = scale / previous.scale;
      moveViewRef.current({ scale, x: p.x - (p.x - previous.x) * ratio, y: p.y - (p.y - previous.y) * ratio });
    };
    // WKWebView 的触控板捏合使用 GestureEvent，触屏则由下面的双指 pointer 处理。
    const gestureStart = (event: Event) => {
      event.preventDefault();
      const e = event as Event & { clientX?: number; clientY?: number };
      const rect = svg.getBoundingClientRect();
      gesture = { view: viewRef.current, point: { x: (e.clientX ?? rect.left + rect.width / 2) - rect.left, y: (e.clientY ?? rect.top + rect.height / 2) - rect.top } };
    };
    const gestureChange = (event: Event) => {
      event.preventDefault();
      if (!gesture || performance.now() < zoomLockUntil.current) return;
      autoFit.current = false;
      const scale = Math.max(0.15, Math.min(3, gesture.view.scale * (event as Event & { scale: number }).scale));
      if (renderedZoom.current.far && scale > viewRef.current.scale) { gesture = null; farZoomInRef.current(event.target); return; }
      const ratio = scale / gesture.view.scale;
      moveViewRef.current({ scale, x: gesture.point.x - (gesture.point.x - gesture.view.x) * ratio, y: gesture.point.y - (gesture.point.y - gesture.view.y) * ratio });
    };
    const gestureEnd = () => { gesture = null; settleViewRef.current(); };
    svg.addEventListener('wheel', wheel, { passive: false });
    svg.addEventListener('gesturestart', gestureStart, { passive: false });
    svg.addEventListener('gesturechange', gestureChange, { passive: false });
    svg.addEventListener('gestureend', gestureEnd);
    return () => {
      if (renderFrame.current !== null) { cancelAnimationFrame(renderFrame.current); renderFrame.current = null; }
      svg.removeEventListener('wheel', wheel);
      svg.removeEventListener('gesturestart', gestureStart);
      svg.removeEventListener('gesturechange', gestureChange);
      svg.removeEventListener('gestureend', gestureEnd);
    };
  }, [embedded, container]);

  /** 整块主题框一起走的坐标：框里画着的成员（不含卫星，它们跟原文派生）加主题自己的落点；未归类框 = 框里的节点 */
  const regionMembers = (topicId: string): GraphPositions => Object.fromEntries(
    graph.nodes.filter(n => {
      if (satelliteBooks.has(n.id) || !positions[n.id]) return false;
      if (topicId === UNCLASSIFIED_ZONE) return orphans.has(n.id);
      return n.id === topicId || assigned.get(n.id) === topicId;
    }).map(n => [n.id, positions[n.id]]),
  );
  /** 拖单个节点不出框：主题成员夹在同主题其他成员撑出的框里，未归类的夹在其他未归类节点撑出的框里，框不跟着被拖大 */
  const clampDrag = (nodeId: string, point: GraphPoint): GraphPoint => {
    const topicId = assigned.get(nodeId);
    if (topicId) {
      const anchor = positions[topicId];
      if (!anchor) return point;
      const others = graph.nodes.filter(n => n.id !== nodeId && assigned.get(n.id) === topicId && !satelliteBooks.has(n.id)).map(n => positions[n.id]).filter(Boolean);
      return clampIntoRegion(point, others, anchor);
    }
    if (!orphans.has(nodeId)) return point;
    const others = [...orphans].filter(id => id !== nodeId && visible.has(id)).map(id => positions[id]).filter(Boolean);
    return others.length ? clampIntoRegion(point, others, others[0]) : point;
  };
  /** 按下：nodeId = 拖单个节点，regionId = 拖整块主题框（成员一起平移），都不传 = 平移画布 */
  const pointerDown = (event: ReactPointerEvent, nodeId?: string, regionId?: string) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    stopPan();
    if ((nodeId || regionId) && layout.busy) return;
    const point = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, point);
    if (pointers.current.size > 1) {
      if ((drag.current?.nodeId || drag.current?.regionId) && drag.current.moved) layout.save();
      drag.current = { moved: true, start: point };
    } else drag.current = { nodeId, regionId, moved: false, start: point, nodeStart: nodeId ? positions[nodeId] : undefined, regionStart: regionId ? regionMembers(regionId) : undefined };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const pointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const before = pointers.current.get(event.pointerId);
    const currentDrag = drag.current;
    if (!before || !currentDrag) return;
    const after = { x: event.clientX, y: event.clientY };
    const pointsBefore = [...pointers.current.values()];
    pointers.current.set(event.pointerId, after);
    if (pointers.current.size > 1) {
      const pointsAfter = [...pointers.current.values()];
      const midpoint = (points: GraphPoint[]) => ({ x: (points[0].x + points[1].x) / 2, y: (points[0].y + points[1].y) / 2 });
      const distance = (points: GraphPoint[]) => Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
      const rect = event.currentTarget.getBoundingClientRect();
      const a = midpoint(pointsBefore), b = midpoint(pointsAfter), previous = viewRef.current;
      const scale = Math.max(0.15, Math.min(3, previous.scale * distance(pointsAfter) / Math.max(1, distance(pointsBefore))));
      moveView({ scale, x: b.x - rect.left - (a.x - rect.left - previous.x) * scale / previous.scale, y: b.y - rect.top - (a.y - rect.top - previous.y) * scale / previous.scale });
      currentDrag.moved = true;
      markInteracted();
    } else {
      if (!currentDrag.moved && Math.hypot(after.x - currentDrag.start.x, after.y - currentDrag.start.y) < 4) return;
      currentDrag.moved = true;
      markInteracted();
      if (currentDrag.nodeId) {
        const point = currentDrag.nodeStart;
        if (point) {
          const next = clampDrag(currentDrag.nodeId, { x: point.x + (after.x - currentDrag.start.x) / viewRef.current.scale, y: point.y + (after.y - currentDrag.start.y) / viewRef.current.scale });
          layout.move(currentDrag.nodeId, next.x, next.y);
        }
      } else if (currentDrag.regionId) {
        const dx = (after.x - currentDrag.start.x) / viewRef.current.scale, dy = (after.y - currentDrag.start.y) / viewRef.current.scale;
        layout.moveMany(Object.fromEntries(Object.entries(currentDrag.regionStart ?? {}).map(([id, p]) => [id, { x: p.x + dx, y: p.y + dy }])));
      } else if (farPanRef.current !== undefined) {
        // 远看的卡片网格只上下平移，装得下就不动
        const range = farPanRef.current;
        if (range) updateView({ ...viewRef.current, y: Math.min(range.max, Math.max(range.min, Math.min(range.max, Math.max(range.min, viewRef.current.y)) + after.y - before.y)) });
      } else moveView({ ...viewRef.current, x: viewRef.current.x + after.x - before.x, y: viewRef.current.y + after.y - before.y });
    }
  };
  const pointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(event.pointerId);
    if (!pointers.current.size) settleView();
    if (drag.current?.moved) {
      suppressClickUntil.current = performance.now() + 300;
      if (drag.current.nodeId || drag.current.regionId) layout.save();
    }
    if (!pointers.current.size) drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  // 卡片高度随内容变：每次提交后量一次，用于判断下方放不下时翻到节点上面
  useLayoutEffect(() => {
    const height = cardRef.current?.offsetHeight ?? 0;
    if (height !== cardHeight) setCardHeight(height);
  });

  // 主题的卡片锚在区域左上角的主题名旁
  const focusedRegion = focused?.type === 'question' ? regions.find(region => region.node.id === focused.id)?.rect : undefined;
  const focusPoint = focusedRegion ? { x: focusedRegion.x + 20, y: focusedRegion.y + 24 } : focused ? positions[focused.id] : undefined;
  const cardPositionAt = (at: View) => {
    if (!focusPoint) return { left: 8, top: 8 };
    const sx = focusPoint.x * at.scale + at.x, sy = focusPoint.y * at.scale + at.y;
    let left = sx + 18, top = sy - 16;
    if (left + CARD_WIDTH > size.width) left = sx - 18 - CARD_WIDTH;
    if (top + cardHeight > size.height) top = sy + 16 - cardHeight;
    return {
      left: Math.max(8, Math.min(left, size.width - CARD_WIDTH - 8)),
      top: Math.max(8, Math.min(top, size.height - cardHeight - 8)),
    };
  };
  const cardPosition = cardPositionAt(view);
  placeCard.current = () => {
    const card = cardRef.current;
    if (!card) return;
    const { left, top } = cardPositionAt(viewRef.current);
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  };
  const attachment = focused ? describeAttachment(focused, graph) : null;
  const activeId = hoverAny ?? focused?.id;
  /** 点亮来自选中的主题本身：区域外已经淡成背景，不再叠一层悬停 / 选中的淡化 */
  const litBySelection = !!selectedTopic && activeId === selectedTopic;
  const dimmedNode = (id: string) => !!highlights && !litBySelection && !highlights.has(id);
  /** 选中主题期间缩到 MID 以下：名字收起，只给悬停（或点中）的那一个出字 */
  const tiny = holdNodes && mode !== 'far' && view.scale < MID_SCALE;
  /** 文字按缩放分层；悬停 / 选中的节点和它的邻居、聚焦区域里的、未归类软区里的始终出字 */
  const labelShown = (node: RelationMapNode) => tiny ? node.id === activeId : node.id === activeId || (!!activeId && !!highlights?.has(node.id)) || orphans.has(node.id) || !!focusSet?.has(node.id) || labelVisibleAt(node.type, tierScale, satelliteBooks.has(node.id));
  const homeLabel = centerId ? t('knowledgeMap.backToPage') : t('knowledgeMap.showAll');
  /** 抽屉里倍率可能低到 0.75，字跟着缩到 9px 读不清：按倍率反向放大，屏幕上保持原字号 */
  const labelScale = drawer ? drawerLabelScale(view.scale) : undefined;
  /** 缩得很小时悬停出的那个名字同样反向放大，屏幕上是原字号 */
  const labelScaleOf = (id: string) => (tiny && id === activeId ? Math.round(20 / view.scale) / 20 : labelScale);
  /** 悬停 / 聚焦的节点引用了哪些主题：这些区域描边，与区域自己被聚焦时同一种 */
  const linkedTopics = new Set(topicLinks.filter(link => link.nodeId === activeId).map(link => link.topicId));
  /** 正在闪的边在本篇之外的那一端：它要是在屏外，指引签跟着闪 */
  const flashEnds = new Set(graph.edges.filter(edge => flashIds.has(edge.id)).map(edge => edge.source === centerId ? edge.target : edge.source));
  /** 普通引用线与引用主题的线同一套画法：端点被悬停 / 聚焦时加深，任一端在强调范围外淡成背景，新连上的闪一下 */
  const renderEdge = (edge: RelationMapEdge, a: GraphPoint, b: GraphPoint, topicId?: string) => {
    const adjacent = !!highlights && (edge.source === activeId || edge.target === activeId);
    const background = inBackground(edge.source) || inBackground(edge.target);
    // 区域内的线正常画；跨区域的（含引用主题的线）默认淡到几乎不见，点亮才到 1
    const cross = !!topicId || !assigned.has(edge.source) || assigned.get(edge.source) !== assigned.get(edge.target);
    const base = adjacent ? 1 : cross ? CROSS_EDGE_OPACITY : 1;
    const opacity = base * (!highlights || adjacent || litBySelection ? 1 : DIM_OPACITY) * (background ? BACKGROUND_OPACITY : 1);
    const flash = flashIds.has(edge.id);
    // design-token-exception: 关系图连线的 SVG 描边，不是 lucide 图标
    return <line key={edge.id} data-topic-link={topicId} data-cross={cross || undefined} data-flash={flash || undefined} data-background={background || undefined} className={flash ? 'map-edge-flash' : undefined} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={adjacent ? INK[900] : cross ? INK[700] : INK[300]} strokeWidth={adjacent ? 1.25 : 1} opacity={opacity}><title>{describeMapEdge(edge, graph)}</title></line>;
  };
  /** 以某页为中心的图的指引签：与本篇直接相连的节点（卫星不算、没有区域的主题不算）外加本篇自己，跑出视野的才出签 */
  const pinTargets: PinTarget[] = !centerId || layout.busy || outputEmpty || mode === 'far' ? [] : (() => {
    const ids = new Set([centerId]);
    for (const edge of graph.edges) {
      if (edge.source === centerId) ids.add(edge.target);
      if (edge.target === centerId) ids.add(edge.source);
    }
    return [...ids].flatMap(id => {
      const node = nodes.get(id);
      if (!node || !visible.has(id) || (id !== centerId && satelliteBooks.has(id))) return [];
      const width = estimatePinWidth(node.title, id === centerId ? t('knowledgeMap.thisDoc') : typeLabel(node.type));
      if (node.type === 'question') {
        const rect = regions.find(region => region.node.id === id)?.rect;
        return rect ? [{ id, point: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }, rect, width }] : [];
      }
      const point = positions[id];
      return point ? [{ id, point, width }] : [];
    });
  })();
  const pins = offscreenPins(pinTargets, view, size);
  /** 点签：倍率不变，把目标平移到画布中心并聚焦（不弹卡片）；减弱动态时直接跳过去 */
  const panTo = (target: PinTarget) => {
    markInteracted();
    setFocusId(target.id);
    const { width, height } = sizeRef.current;
    const from = viewRef.current;
    animateView({ scale: from.scale, x: width / 2 - target.point.x * from.scale, y: height / 2 - target.point.y * from.scale }, 200);
  };
  const homeDisabled = !!centerId && !nodes.has(centerId);
  /** 节点的事件经 ref 调到本次渲染的处理函数：每个节点拿到的回调身份不变，GraphNodeGlyph 才能跳过没变的节点 */
  const nodeActionsNow = {
    click: (node: RelationMapNode) => { if (performance.now() >= suppressClickUntil.current) { markInteracted(); setFocusId(node.id); setCardId(node.id); } },
    open,
    /** 卫星不能单独拖：按下就截住，不让画布平移 */
    pointerDown: (event: ReactPointerEvent<SVGGElement>, node: RelationMapNode) => { if (satelliteBooks.has(node.id)) event.stopPropagation(); else pointerDown(event, node.id); },
    hover: setHoverId,
  };
  const nodeActions = useRef(nodeActionsNow);
  nodeActions.current = nodeActionsNow;
  const nodeHandlers = useMemo(() => new Map(graph.nodes.map(node => [node.id, {
    onClick: () => nodeActions.current.click(node),
    onDoubleClick: () => nodeActions.current.open(node),
    onPointerDown: (event: ReactPointerEvent<SVGGElement>) => nodeActions.current.pointerDown(event, node),
    onPointerEnter: () => nodeActions.current.hover(node.id),
    onPointerLeave: () => nodeActions.current.hover(null),
  }])), [graph]);

  /** 远看时一张主题卡片上的缩略点：原文优先，最多 FAR_DOTS 颗 */
  const farDots = (ids: string[]) => ids
    .map(id => nodes.get(id)!)
    .filter(n => n && visible.has(n.id) && positions[n.id] && !satelliteBooks.has(n.id))
    .sort((a, b) => nodeTier(a.type) - nodeTier(b.type) || a.title.localeCompare(b.title))
    .slice(0, FAR_DOTS);
  /** 远看的卡片按布局的阅读顺序排：区域先上后下（相差不到 1 算同行）、同行从左到右，「未归类」排最后 */
  const farCards: Array<{ key: string; node?: RelationMapNode; title: string; ids: string[] }> = mode !== 'far' ? [] : [
    ...[...regions]
      .sort((a, b) => (Math.abs(a.rect.y - b.rect.y) < 1 ? 0 : a.rect.y - b.rect.y) || a.rect.x - b.rect.x)
      .map(({ node }) => ({ key: node.id, node, title: node.title, ids: graph.nodes.filter(n => assigned.get(n.id) === node.id).map(n => n.id) })),
    ...(orphanZone ? [{ key: UNCLASSIFIED_ZONE, title: t('knowledgeMap.unsorted'), ids: [...orphans] }] : []),
  ];
  /** 远看网格：屏幕坐标、水平垂直居中；太高先等比缩，缩到下限仍装不下就靠 view.y 上下平移 */
  const farGrid = (() => {
    const columns = Math.max(1, Math.min(farCards.length, Math.floor((size.width - 32) / (CARD_W + CARD_GAP))));
    const rows = Math.ceil(farCards.length / columns);
    const gridWidth = columns * CARD_W + (columns - 1) * CARD_GAP;
    const gridHeight = rows * CARD_H + Math.max(0, rows - 1) * CARD_GAP;
    const room = size.height - 32;
    const fit = gridHeight > room ? Math.max(FAR_GRID_MIN_SCALE, room / gridHeight) : 1;
    const overflow = gridHeight * fit > room;
    const pan = overflow ? { min: size.height - 16 - gridHeight * fit, max: 16 } : null;
    const cells = new Map(farCards.map((card, i) => [card.key, { x: (i % columns) * (CARD_W + CARD_GAP), y: Math.floor(i / columns) * (CARD_H + CARD_GAP), width: CARD_W, height: CARD_H }]));
    return { x: (size.width - gridWidth * fit) / 2, y: pan ? Math.min(pan.max, Math.max(pan.min, view.y)) : (size.height - gridHeight * fit) / 2, fit, pan, cells };
  })();
  farPanRef.current = mode === 'far' ? farGrid.pan : undefined;
  /** 远看时卡片之间只画一根线：两块区域之间有任何跨区域的边就连，画在两张卡边框最近的点之间 */
  const farLinks = mode !== 'far' ? [] : (() => {
    const clusterOf = (id: string) => nodes.get(id)?.type === 'question' ? id : assigned.get(id);
    const pairs = new Map<string, [string, string]>();
    for (const edge of graph.edges) {
      if (!visible.has(edge.source) || !visible.has(edge.target)) continue;
      const a = clusterOf(edge.source), b = clusterOf(edge.target);
      if (!a || !b || a === b) continue;
      const key = [a, b].sort().join('\u0000');
      if (!pairs.has(key)) pairs.set(key, [a, b]);
    }
    return [...pairs.entries()].flatMap(([key, [a, b]]) => {
      const ra = farGrid.cells.get(a), rb = farGrid.cells.get(b);
      if (!ra || !rb) return [];
      const ca = { x: ra.x + ra.width / 2, y: ra.y + ra.height / 2 }, cb = { x: rb.x + rb.width / 2, y: rb.y + rb.height / 2 };
      return [{ key, from: nearestPointOnRect(cb, ra), to: nearestPointOnRect(ca, rb) }];
    });
  })();
  // 主题区域照原型不描边：选中 / 被引用 / 悬停只把灰块加深一点；design-token-exception: 自绘图形的灰阶
  const regionFill = (id: string, outlined: boolean) => outlined ? 'rgb(0 0 0 / 0.055)' : hoverTopic === id ? 'rgb(0 0 0 / 0.04)' : REGION_FILL;
  const regionStroke = () => 'transparent';
  const focusedTopicNode = selectedTopic ? nodes.get(selectedTopic) : undefined;
  /** 选中主题时的面包屑：前一级回到整库 */
  const breadcrumbTitle = focusedTopicNode?.title ?? (zoneSelected ? t('knowledgeMap.unsorted') : null);
  const breadcrumb = breadcrumbTitle && !compact ? (
    <nav aria-label={t('knowledgeMap.breadcrumbLabel')} data-map-breadcrumb className="flex min-w-0 items-center gap-1 text-ui">
      <button type="button" className="shrink-0 rounded-sm px-1 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={exitFocus}>{t('knowledgeMap.title')}</button>
      <span aria-hidden="true" className="text-muted-foreground">›</span>
      <span className="min-w-0 truncate font-semibold">{breadcrumbTitle}</span>
    </nav>
  ) : null;
  const cancelFarClick = () => { if (farClickTimer.current) { clearTimeout(farClickTimer.current); farClickTimer.current = null; } };
  /** 远看的一张主题卡片：固定尺寸，单击选中并取景进近看，双击打开主题页 */
  const topicCard = ({ key, node, title, ids }: (typeof farCards)[number]) => {
    const cell = farGrid.cells.get(key)!;
    const topicId = node?.id;
    /** 选中 / 取景用的 id：未归类卡片也能单击选中并取景，只是没有页面可双击打开 */
    const zoneId = topicId ?? UNCLASSIFIED_ZONE;
    const selected = node ? selectedTopic === topicId : zoneSelected;
    const background = topicId ? inBackground(topicId) : !!activeEmphasis && !zoneSelected;
    const stroke = selected ? INK[900] : hoverTopic === zoneId ? INK[400] : !node ? INK[300] : REGION_STROKE;
    return (
      <g key={key} data-topic-card={topicId ?? 'orphans'} data-orphan-card={!node || undefined} data-focused={selected || undefined} data-background={background || undefined} transform={`translate(${cell.x} ${cell.y})`} opacity={background ? BACKGROUND_OPACITY : undefined} className="cursor-pointer"
        onPointerDown={e => pointerDown(e)}
        onPointerEnter={() => setHoverTopic(zoneId)} onPointerLeave={() => setHoverTopic(null)}
        onClick={e => {
          e.stopPropagation();
          if (performance.now() < suppressClickUntil.current) return;
          selectTopic(zoneId);
          cancelFarClick();
          setCardPending(true);
          farClickTimer.current = setTimeout(() => { farClickTimer.current = null; frameTopic(zoneId); }, FAR_CLICK_DELAY);
        }}
        onDoubleClick={node ? e => { e.stopPropagation(); cancelFarClick(); open(node); } : undefined}>
        {/* design-token-exception: 主题卡片的自绘灰阶底与描边 */}
        <rect width={CARD_W} height={CARD_H} rx={10} style={{ fill: REGION_FILL, stroke }} strokeWidth={1} vectorEffect="non-scaling-stroke" strokeDasharray={node ? undefined : '4 3'} />
        <text x={12} y={24} fontSize={12} fontWeight={600} fill={node ? INK[900] : INK[500]} pointerEvents="none">{fitLabel(title, CARD_W - 24)}</text>
        {farDots(ids).map((n, i) => {
          const book = nodeTier(n.type) === 1;
          return <circle key={n.id} data-far-dot={n.id} cx={16 + i * 12} cy={58} r={book ? 4 : 2.5} fill={book ? INK[900] : INK[400]} pointerEvents="none" />;
        })}
      </g>
    );
  };
  const topicOptions = graph.nodes.filter(n => n.type === 'question' && visible.has(n.id)).sort((a, b) => a.title.localeCompare(b.title));
  const allTypesOn = TYPES.every(type => types.has(type));
  const trackMenu = (isOpen: boolean) => { menuOpenRef.current = isOpen; };

  const portalTarget = embedded ? container : document.body;
  if (!portalTarget) return null;
  return createPortal(
    <div ref={embedded ? undefined : setOverlayEl} data-knowledge-map={embedded ? 'embedded' : 'true'} data-map-mode={mode} className={compact ? 'w-full' : embedded ? 'h-full w-full' : 'fixed inset-0 z-[70] flex items-center justify-center bg-black/35 p-4'} onClick={embedded ? undefined : onClose}>
      <div ref={dialogRef} role={embedded ? 'region' : 'dialog'} aria-modal={embedded ? undefined : true} aria-label={t('knowledgeMap.title')} style={drawer && height ? { height } : undefined} className={drawer ? 'flex h-[300px] w-full flex-col overflow-hidden rounded-xl bg-sidebar' : compact ? `flex ${output ? 'h-[520px]' : 'h-[460px]'} w-full flex-col bg-background` : embedded ? 'flex h-full w-full flex-col bg-background' : 'flex h-[min(720px,82vh)] w-[min(1200px,92%)] flex-col rounded-xl bg-background p-5 shadow-float'} onClick={e => e.stopPropagation()}>
        {(embedded && !centerId) || (compact && bare) ? null : (
          <header className="flex items-center gap-4">
            <div className="min-w-0 flex-1">{breadcrumb ?? <h2 className={embedded ? 'text-meta font-semibold' : 'text-base font-semibold'}>{embedded ? t('knowledgeMap.localGraph') : t('knowledgeMap.title')}</h2>}</div>
            {embedded ? <button ref={expandRef} type="button" aria-label={t('knowledgeMap.expand')} className="rounded-md p-1 hover:bg-muted" onClick={() => { restoreEmbeddedFocus.current = true; onExpand?.(); }}><Maximize2 className="size-3" /></button> : <button type="button" aria-label={t('knowledgeMap.close')} className="rounded-md p-1.5 hover:bg-muted" onClick={onClose}><X className="size-3.5" /></button>}
          </header>
        )}
        {!compact && !outputEmpty && <div className={`flex h-9 shrink-0 items-center gap-1.5 ${embedded ? '' : 'mt-2'}`}>
          <div className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3 -translate-y-1/2 text-muted-foreground" />
            <input ref={searchRef} aria-label={t('knowledgeMap.searchLabel')} aria-controls={`${maskId}-results`} aria-expanded={candidatesOpen} role="combobox" value={query} placeholder={t('knowledgeMap.searchPlaceholder')} className="h-7 w-60 rounded-md border border-border bg-background pr-2 pl-7 text-xs outline-none placeholder:text-muted-foreground focus:border-foreground/40" onFocus={() => { if (query.trim()) setCandidatesOpen(true); }} onChange={e => { markInteracted(); setQuery(e.target.value); setCandidateIndex(0); setCandidatesOpen(!!e.target.value.trim()); }} onKeyDown={e => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setCandidatesOpen(!!query.trim()); setCandidateIndex(i => Math.max(0, Math.min(candidates.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))); }
              if (e.key === 'Enter' && candidatesOpen && candidates.length) { e.preventDefault(); locate(candidates[Math.min(candidateIndex, candidates.length - 1)]); }
            }} />
            {candidatesOpen && query.trim() && <div id={`${maskId}-results`} role="listbox" className="absolute top-8 left-0 z-20 max-h-56 w-72 overflow-auto rounded-md border border-border bg-background p-1 shadow-lg">
              {!candidates.length && <p className="p-3 text-ui text-muted-foreground">{t('knowledgeMap.noMatches')}</p>}
              {candidates.map((node, i) => <button type="button" role="option" aria-selected={i === candidateIndex} key={node.id} className={`block w-full rounded-md p-2 text-left text-ui hover:bg-muted ${i === candidateIndex ? 'bg-muted' : ''}`} onClick={() => locate(node)}><span>{typeLabel(node.type)} · {node.title}</span><span className="block truncate text-meta text-muted-foreground">{node.page?.rel ?? node.bookId}</span></button>)}
            </div>}
          </div>
          <div className="ml-auto flex items-center gap-1.5">
            <DropdownMenu onOpenChange={trackMenu}>
              <DropdownMenuTrigger className={FILTER_TRIGGER}>
                <span className="text-muted-foreground">{t('knowledgeMap.typeFilter')}</span>
                <span className="text-foreground">{allTypesOn ? t('knowledgeMap.all') : t('knowledgeMap.some')}</span>
                <ChevronDown aria-hidden="true" className="size-3 text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" container={overlayEl} className="w-auto min-w-[160px]">
                {MAP_CATEGORIES.map(category => {
                  const on = category.types.every(type => types.has(type));
                  return (
                    <DropdownMenuCheckboxItem key={category.key} checked={on} onCheckedChange={checked => toggleCategory(category.types, checked)} className="gap-2 py-1.5">
                      <MapCategorySwatch category={category.key} on={on} />
                      <span className="flex-1">{category.label}</span>
                    </DropdownMenuCheckboxItem>
                  );
                })}
                <DropdownMenuSeparator />
                <DropdownMenuItem className="py-1.5 text-muted-foreground" onClick={clearFilters}>{t('knowledgeMap.showAllTypes')}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <DropdownMenu onOpenChange={trackMenu}>
              <DropdownMenuTrigger className={FILTER_TRIGGER}>
                <span className="text-muted-foreground">{t('knowledgeMap.topicFilter')}</span>
                <span className="max-w-[160px] truncate text-foreground">{focusedTopicNode?.title ?? t('knowledgeMap.all')}</span>
                <ChevronDown aria-hidden="true" className="size-3 text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" container={overlayEl} className="max-h-72 w-auto min-w-[160px] max-w-[240px]">
                <DropdownMenuRadioGroup value={selectedTopic ?? ALL_TOPICS} onValueChange={(value: string) => {
                  if (value === ALL_TOPICS) { exitFocus(); return; }
                  selectTopic(value);
                  frameTopic(value);
                }}>
                  <DropdownMenuRadioItem value={ALL_TOPICS} closeOnClick className="py-1.5">{t('knowledgeMap.all')}</DropdownMenuRadioItem>
                  {!!topicOptions.length && <DropdownMenuSeparator />}
                  {topicOptions.map(node => <DropdownMenuRadioItem key={node.id} value={node.id} closeOnClick className="py-1.5"><span className="min-w-0 truncate">{node.title}</span></DropdownMenuRadioItem>)}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>}
        {(error || layout.error) && <div role="alert" className="mb-2 flex items-center gap-2 text-meta text-destructive"><span>{error || layout.error}</span>{layout.error && <button type="button" className="underline" onClick={layout.retry}>{t('knowledgeMap.retry')}</button>}</div>}
        {outputEmpty && <div data-testid="output-map-empty" className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-border px-5 text-center text-meta text-muted-foreground"><p>{t('knowledgeMap.outputEmpty')}</p><p>{t('knowledgeMap.outputEmptyHint')}</p><button type="button" className="rounded-md border border-border px-3 py-1.5 text-foreground hover:bg-muted" onMouseDown={event => event.preventDefault()} onClick={() => { restoreEmbeddedFocus.current = false; output.onBrowse(); }}>{t('knowledgeMap.browseWiki')}</button></div>}
        <div style={outputEmpty ? { display: 'none' } : undefined} aria-hidden={outputEmpty || undefined} className="relative flex min-h-0 flex-1 overflow-hidden">
          <div className="relative min-w-0 flex-1" style={MAP_GROUND}>
            <svg ref={svgRef} data-testid="knowledge-map-svg" className="h-full w-full touch-none select-none" aria-label={t('knowledgeMap.canvasLabel')} onPointerDown={e => pointerDown(e)} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp} onClick={e => { if (performance.now() >= suppressClickUntil.current && !(e.target as Element).closest('[data-node]')) setFocusId(null); }}>
              <g ref={worldRef} transform={viewTransform(view)}>
                {mode === 'far' ? null : (
                  <>
                    <defs><mask id={maskId} maskUnits="userSpaceOnUse" x="-100000" y="-100000" width="200000" height="200000">
                      <rect x="-100000" y="-100000" width="200000" height="200000" fill="white" />
                      {glyphNodes.map(node => {
                        const p = positions[node.id];
                        return !labelShown(node)
                          ? <circle key={node.id} cx={p.x} cy={p.y - 8} r={12} fill="black" />
                          : <rect key={node.id} x={p.x - GRAPH_NODE_WIDTH / 2 - 3} y={p.y - GRAPH_NODE_HEIGHT / 2 - 3} width={GRAPH_NODE_WIDTH + 6} height={GRAPH_NODE_HEIGHT + 6} fill="black" rx="4" />;
                      })}
                    </mask></defs>
                    {regions.map(({ node, rect }) => {
                      const isFocused = focused?.id === node.id;
                      const linked = !isFocused && linkedTopics.has(node.id);
                      const outlined = isFocused || linked || (drawer && listHover === node.id);
                      const background = inBackground(node.id);
                      // design-token-exception: 主题区域是自绘图形的灰阶底与描边
                      return <rect key={node.id} data-topic-region={node.id} data-focused={isFocused || undefined} data-linked={linked || undefined} x={rect.x} y={rect.y} width={rect.width} height={rect.height} rx={rect.rx} style={{ fill: regionFill(node.id, outlined), stroke: regionStroke() }} strokeWidth={1} opacity={background ? BACKGROUND_OPACITY : undefined} data-background={background || undefined}
                        onPointerDown={compact ? undefined : e => pointerDown(e, undefined, node.id)}
                        className={compact ? undefined : 'cursor-grab'}
                        onPointerEnter={() => setHoverTopic(node.id)} onPointerLeave={() => setHoverTopic(null)}
                        onClick={compact ? undefined : e => { e.stopPropagation(); if (performance.now() >= suppressClickUntil.current) selectTopic(node.id); }}
                        onDoubleClick={compact ? undefined : e => { e.stopPropagation(); open(node); }} />;
                    })}
                    {/* 未归类框和主题框一样：单击选中（其他淡成背景）、按住拖整块；没有页面，双击不打开 */}
                    {orphanZone && <g data-orphan-zone data-focused={zoneSelected || undefined} opacity={activeEmphasis && !zoneSelected ? BACKGROUND_OPACITY : undefined}
                      className={compact ? undefined : 'cursor-grab'} pointerEvents={compact ? 'none' : undefined}
                      onPointerDown={e => pointerDown(e, undefined, UNCLASSIFIED_ZONE)}
                      onPointerEnter={() => setHoverTopic(UNCLASSIFIED_ZONE)} onPointerLeave={() => setHoverTopic(null)}
                      onClick={e => { e.stopPropagation(); if (performance.now() >= suppressClickUntil.current) selectTopic(UNCLASSIFIED_ZONE); }}>
                      {/* design-token-exception: 未归类软区的虚线描边；透明底只为接住点击 */}
                      <rect x={orphanZone.x} y={orphanZone.y} width={orphanZone.width} height={orphanZone.height} rx={orphanZone.rx} fill="transparent" stroke={zoneSelected ? INK[900] : hoverTopic === UNCLASSIFIED_ZONE ? INK[400] : INK[300]} strokeWidth={1} strokeDasharray="4 3" />
                      <text x={orphanZone.x + 16} y={orphanZone.y + 20} fontSize={12 * (labelScale ?? 1)} fontWeight={600} fill={INK[500]}>{t('knowledgeMap.unsorted')}</text>
                    </g>}
                    <g mask={`url(#${maskId})`}>
                      {graph.edges.filter(e => visible.has(e.source) && visible.has(e.target) && nodes.get(e.source)?.type !== 'question' && nodes.get(e.target)?.type !== 'question' && satelliteBooks.get(e.source) !== e.target && satelliteBooks.get(e.target) !== e.source && (showSatellites || (!satelliteBooks.has(e.source) && !satelliteBooks.has(e.target)))).map(edge => {
                        const a = positions[edge.source], b = positions[edge.target];
                        return a && b ? renderEdge(edge, { x: a.x, y: a.y - 8 }, { x: b.x, y: b.y - 8 }) : null;
                      })}
                      {/* 拉远不画卫星时，从卫星出发的主题连线也不画 */}
                      {topicLinks.map(({ edge, topicId, nodeId, from, to }) => showSatellites || !satelliteBooks.has(nodeId) ? renderEdge(edge, from, to, topicId) : null)}
                    </g>
                    {glyphNodes.map(node => {
                      const book = satelliteBooks.get(node.id);
                      const a = book ? positions[book] : undefined, b = positions[node.id];
                      // design-token-exception: 卫星贴原文的短柄，SVG 描边
                      return a ? <line key={node.id} data-stem={node.id} opacity={inBackground(node.id) ? BACKGROUND_OPACITY : undefined} x1={a.x} y1={a.y - 8} x2={b.x} y2={b.y - 8} stroke={INK[300]} strokeWidth={0.75} pointerEvents="none" /> : null;
                    })}
                    {glyphNodes.map(node => {
                      const satellite = satelliteBooks.has(node.id);
                      const glyph = <GraphNodeGlyph key={node.id} node={node} {...positions[node.id]} satellite={satellite} current={!!centerId && node.id === centerId} focused={focused?.id === node.id} previewed={node.page ? openRels?.has(node.page.rel) : false} cited={output && node.page && node.id !== centerId ? output.citedRels.has(node.page.rel) : undefined} labelVisible={labelShown(node)} labelScale={labelScaleOf(node.id)} dimmed={dimmedNode(node.id)} lit={!!activeId && node.id !== activeId && !!highlights?.has(node.id)} {...nodeHandlers.get(node.id)} />;
                      // 背景节点包一层降不透明度，叠在节点自己的悬停 / 聚焦淡化之上
                      return inBackground(node.id) ? <g key={node.id} data-background opacity={BACKGROUND_OPACITY}>{glyph}</g> : glyph;
                    })}
                    {regions.map(({ node, rect }) => (
                      <g key={node.id} data-topic-label={node.id} opacity={inBackground(node.id) ? BACKGROUND_OPACITY : undefined} role="button" tabIndex={0} aria-label={t('knowledgeMap.topicLabel', { title: node.title })} className="cursor-pointer outline-none focus-visible:[&>text]:underline" onPointerDown={compact ? e => e.stopPropagation() : e => pointerDown(e, undefined, node.id)} onClick={e => {
                        e.stopPropagation();
                        // 局部小图的区域不可选，点名字照旧打开主题页
                        if (compact) open(node);
                        else if (performance.now() >= suppressClickUntil.current) selectTopic(node.id);
                      }} onDoubleClick={compact ? undefined : e => { e.stopPropagation(); open(node); }} onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); open(node); }
                      }}>
                        <title>{t('knowledgeMap.topicLabel', { title: node.title })}</title>
                        <text x={rect.x + 12} y={rect.y + 18} fontSize={11 * (labelScale ?? 1)} fill={INK[500]}>{fitLabel(node.title, (rect.width - 24) / (labelScale ?? 1))}</text>
                      </g>
                    ))}
                  </>
                )}
              </g>
              {/* 远看不画世界坐标的东西，换成一张屏幕坐标的主题卡片网格，不随倍率缩放 */}
              {mode === 'far' && <g data-far-grid transform={`translate(${farGrid.x},${farGrid.y}) scale(${farGrid.fit})`}>
                {/* design-token-exception: 卡片之间的淡线，SVG 描边 */}
                {farLinks.map(link => <line key={link.key} data-far-link x1={link.from.x} y1={link.from.y} x2={link.to.x} y2={link.to.y} stroke={INK[500]} strokeWidth={1} vectorEffect="non-scaling-stroke" opacity={FAR_LINK_OPACITY} pointerEvents="none" />)}
                {farCards.map(topicCard)}
              </g>}
            </svg>
            {(loading || layout.busy) && <div role="status" className="pointer-events-none absolute top-3 left-3 rounded-lg bg-background/90 px-3 py-2 text-meta text-muted-foreground">{loading ? t('knowledgeMap.loading') : t('knowledgeMap.computing')}</div>}
            {!loading && !layout.busy && !error && !layout.error && !visible.size && <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-ui text-muted-foreground"><p>{!graph.nodes.length ? t('knowledgeMap.emptyWiki') : t('knowledgeMap.emptyFilter')}</p>{!!graph.nodes.length && <button type="button" className="text-primary underline" onClick={clearFilters}>{t('knowledgeMap.clearFilters')}</button>}</div>}
            {/* 整库嵌入没有标题行：面包屑浮在画布左上角 */}
            {breadcrumb && embedded && !centerId && <div className="absolute top-3 left-3 z-[6] rounded-md border border-border bg-background px-2 py-1 shadow-xs">{breadcrumb}</div>}
            {/* 四边渐隐：卡片边缘把区域与连线柔和地收住，不像被硬切 */}
            {drawer && <div aria-hidden="true" className="pointer-events-none absolute inset-0 shadow-[inset_0_0_20px_6px_var(--sidebar)]" />}
            {!compact && <MapLegend className="pointer-events-none absolute bottom-3 left-3 rounded-md border border-border bg-background px-2.5 py-1 shadow-xs" />}
            {drawer
              ? <div className="absolute right-2 bottom-2 z-[6] flex items-center rounded-lg border border-border bg-background p-0.5 shadow-xs">
                <button type="button" aria-label={t('knowledgeMap.zoomOut')} title={t('knowledgeMap.zoomOut')} className={DRAWER_TOOL} onClick={() => zoomBy(1 / 1.25)}><Minus className="size-3" /></button>
                <button type="button" aria-label={t('knowledgeMap.zoomIn')} title={t('knowledgeMap.zoomIn')} className={DRAWER_TOOL} onClick={() => zoomBy(1.25)}><Plus className="size-3" /></button>
                <span aria-hidden="true" className="mx-0.5 h-3.5 w-px bg-border" />
                <button type="button" aria-label={homeLabel} title={homeLabel} disabled={homeDisabled} className={DRAWER_TOOL} onClick={returnHome}><LocateFixed className="size-3" /></button>
              </div>
              : compact
              ? <button type="button" disabled={homeDisabled} onClick={returnHome} className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-border bg-background/95 px-4 py-1.5 text-meta shadow-sm hover:bg-muted disabled:cursor-default disabled:opacity-40">{homeLabel}</button>
              : <div className="absolute right-3 bottom-3 flex flex-col overflow-hidden rounded-md border border-border bg-background shadow-sm">
                <button type="button" aria-label={t('knowledgeMap.zoomIn')} className="flex size-7 items-center justify-center hover:bg-muted" onClick={() => zoomBy(1.25)}><Plus className="size-3" /></button>
                <button type="button" aria-label={t('knowledgeMap.zoomOut')} className="flex size-7 items-center justify-center hover:bg-muted" onClick={() => zoomBy(1 / 1.25)}><Minus className="size-3" /></button>
                <button type="button" aria-label={homeLabel} disabled={homeDisabled} className="flex size-7 items-center justify-center hover:bg-muted disabled:cursor-default disabled:opacity-40" onClick={returnHome}>{centerId ? <LocateFixed className="size-3" /> : <Maximize2 className="size-3" />}</button>
              </div>}
            {pins.map(pin => {
              const target = pinTargets.find(item => item.id === pin.id)!;
              const node = nodes.get(pin.id)!;
              return (
                <button key={pin.id} type="button" data-map-pin={pin.id} data-edge={pin.edge} data-flash={flashEnds.has(pin.id) || undefined} aria-label={t('knowledgeMap.locate', { title: node.title })} title={node.title} onClick={() => panTo(target)}
                  className={`${flashEnds.has(pin.id) ? 'map-pin-flash ' : ''}absolute z-[5] flex items-center gap-1 rounded-full border border-border bg-background px-2.5 text-xs whitespace-nowrap hover:bg-muted`}
                  style={{ left: pin.left, top: pin.top, width: pin.width, height: PIN_HEIGHT, boxShadow: 'var(--shadow-raise)' }}>
                  <ArrowRight aria-hidden className="size-3 shrink-0" style={{ transform: `rotate(${pin.angle}deg)` }} />
                  <span className="min-w-0 max-w-[120px] truncate">{node.title}</span>
                  <span className="shrink-0 text-muted-foreground">{pin.id === centerId ? t('knowledgeMap.thisDoc') : typeLabel(node.type)}</span>
                </button>
              );
            })}
            {focused && cardId === focused.id && mode !== 'far' && <aside ref={cardRef} aria-label={t('knowledgeMap.nodeDetails')} className="absolute z-10 w-[236px] rounded-lg border border-border bg-background p-3 shadow-md" style={cardPosition}>
              <div className="flex items-center gap-2 text-meta text-muted-foreground"><span className="min-w-0 truncate">{attachment ? `${typeLabel(focused.type)} · ${attachment}` : typeLabel(focused.type)}</span>{output && citablePage && <span className="ml-auto shrink-0">{cited ? t('knowledgeMap.cited') : t('knowledgeMap.notCited')}</span>}</div>
              <h3 className="mt-1 break-words text-ui font-semibold">{focused.title}</h3>
              {focused.summary && !quote && <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{focused.summary}</p>}
              {quote && <blockquote aria-label={t('knowledgeMap.citedQuote')} className="mt-1 line-clamp-2 border-l-2 border-primary/30 pl-2 text-xs text-muted-foreground">{quote}</blockquote>}
              {!focused.available && <p className="mt-1 text-meta text-muted-foreground">{t('knowledgeMap.bookUnavailable')}</p>}
              <div className="mt-2 flex gap-1.5"><button type="button" disabled={!focused.available} className="h-6 rounded-md bg-foreground px-2.5 text-xs text-background disabled:opacity-40" onClick={() => open(focused)}>{t('knowledgeMap.open')}</button><button type="button" className="h-6 rounded-md border border-border px-2.5 text-xs hover:bg-muted" onClick={() => { if (selectedTopic === focused.id) frameTopic(focused.id); else viewRelations(focused.id); }}>{t('knowledgeMap.viewRelations')}</button>{output && citablePage && <button type="button" className="h-6 rounded-md border border-primary/30 bg-primary/10 px-2.5 text-xs text-primary hover:bg-primary/20" onMouseDown={event => event.preventDefault()} onClick={() => { restoreEmbeddedFocus.current = false; output.onCite(citablePage); }}>{t('knowledgeMap.cite')}</button>}</div>
            </aside>}
          </div>
        </div>
      </div>
      {drawer && <MapLegend className="px-1 pt-2.5" />}
    </div>, portalTarget,
  );
}
