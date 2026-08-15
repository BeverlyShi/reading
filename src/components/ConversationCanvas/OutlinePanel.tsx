/**
 * OutlinePanel — 研究侧栏「大纲」Tab 的内容（大纲 2.0 · 阶段 3b 第一批）
 *
 * 呈现「章节 → 观点 / 问题 → 材料」的写作层级与顺序（PRD 12.3），只读：
 *  - 每行主体 = 陈述句（簇标题，未命名回退代表节点 label）；问题行走低饱和暖色，不上类型标签；
 *  - 行尾「N 条材料」是折叠入口，点开就地展开材料正文（canvas_materials，旧卡回退节点详情）；
 *  - 每条语义关系只在**起点观点**下显示一次，点击定位画布到目标观点；
 *  - 底部固定「待整理区」折叠段：inbox 哨兵岛下的簇 + 无岛簇。
 *
 * 数据全部来自 canvasStore（store 一变即重算）+ 一次 canvas_materials 批量取数；
 * 顺序口径走 services/canvas/order.ts 的比较器（见 buildSidebarOutline）。
 * 版本号 / 统计不进 UI——那是给模型的（services/canvas/outlineRead.ts）。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Inbox } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useCanvasStore } from '@/stores/canvasStore';
import { loadMaterialsByClusters } from '@/services/canvas/materials';
import { legacyMaterialsOf, type OutlineMaterialView } from '@/services/canvas/outlineRead';
import { REL_LABEL_CN, type CanvasCluster } from '@/services/canvasService';
import { buildSidebarOutline, type SidebarOutlineNode } from './canvasOutline';

const CN_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
const chapterNo = (i: number): string => CN_NUM[i] ?? String(i + 1);

/** 待整理区折叠段的分组键（与章节 id 同一套 collapsed 集合共用）。 */
const INBOX_KEY = '__inbox__';

/** 一行的语义关系（只取本节点为起点的那些：每条关系在大纲里只露一次）。 */
interface OutgoingRelation {
  id: string;
  label: string;
  targetId: string;
  targetText: string;
}

export function OutlinePanel() {
  const islands = useCanvasStore(s => s.islands);
  const clusters = useCanvasStore(s => s.clusters);
  const nodes = useCanvasStore(s => s.nodes);
  const edges = useCanvasStore(s => s.edges);
  const activeClusterId = useCanvasStore(s => s.activeClusterId);
  const setActiveClusterId = useCanvasStore(s => s.setActiveClusterId);
  const requestFocusCluster = useCanvasStore(s => s.requestFocusCluster);

  const outline = useMemo(() => buildSidebarOutline(islands, clusters, nodes), [islands, clusters, nodes]);
  const clusterById = useMemo(() => new Map<string, CanvasCluster>(clusters.map(c => [c.id, c])), [clusters]);

  // 材料：一次批量取本镜头全部（内容是归纳后的短文本，取回即可同时喂计数与展开）。
  // 没有 canvas_materials 行的旧卡回退节点详情——口径复用 outlineRead 的详情档，不另写一套。
  const clusterIdsKey = useMemo(() => clusters.map(c => c.id).sort().join(','), [clusters]);
  const [materialRows, setMaterialRows] = useState<Map<string, OutlineMaterialView[]>>(new Map());
  useEffect(() => {
    let alive = true;
    const ids = clusterIdsKey ? clusterIdsKey.split(',') : [];
    loadMaterialsByClusters(ids)
      .then(rows => {
        if (!alive) return;
        const byCluster = new Map<string, OutlineMaterialView[]>();
        for (const m of rows) {
          const arr = byCluster.get(m.clusterId) ?? [];
          arr.push({ id: m.id, content: m.content, ...(m.role ? { role: m.role } : {}) });
          byCluster.set(m.clusterId, arr);
        }
        setMaterialRows(byCluster);
      })
      .catch(e => console.warn('[outline] 读取材料失败:', e));
    return () => { alive = false; };
  }, [clusterIdsKey]);

  const materialsOf = useCallback((clusterId: string): OutlineMaterialView[] => {
    const rows = materialRows.get(clusterId);
    if (rows && rows.length > 0) return rows;
    const cluster = clusterById.get(clusterId);
    return cluster ? legacyMaterialsOf(cluster, nodes) : [];
  }, [materialRows, clusterById, nodes]);

  // 陈述句索引（关系行的目标摘要用它，避免另写一套标题兜底口径）
  const textById = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (list: SidebarOutlineNode[]) => {
      for (const n of list) { map.set(n.id, n.title); walk(n.children); }
    };
    outline.chapters.forEach(ch => walk(ch.nodes));
    walk(outline.inbox);
    return map;
  }, [outline]);

  // 语义关系：只按起点归集（终点侧不重复占大纲空间，PRD 12.3）
  const relationsBySource = useMemo(() => {
    const map = new Map<string, OutgoingRelation[]>();
    for (const edge of edges) {
      if (edge.sourceKind !== 'cluster' || edge.targetKind !== 'cluster') continue;
      if (!textById.has(edge.targetNodeId)) continue; // 端点已不在本主题
      const label = edge.relationshipLabel?.trim()
        || (edge.relationshipType ? REL_LABEL_CN[edge.relationshipType] : '')
        || '关联';
      const arr = map.get(edge.sourceNodeId) ?? [];
      arr.push({
        id: edge.id,
        label,
        targetId: edge.targetNodeId,
        targetText: textById.get(edge.targetNodeId)!,
      });
      map.set(edge.sourceNodeId, arr);
    }
    return map;
  }, [edges, textById]);

  // 折叠态（章 / 节点 / 待整理区共用一套；默认全展开）与材料展开态，均为侧栏私有视图态、不落库
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const toggleCollapsed = useCallback((id: string) => {
    setCollapsedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);
  const [materialsOpenIds, setMaterialsOpenIds] = useState<Set<string>>(new Set());
  const toggleMaterials = useCallback((id: string) => {
    setMaterialsOpenIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }, []);

  // 点大纲行 / 关系行 = 画布定位到那个簇（本批只读，不改结构）
  const locate = useCallback((clusterId: string) => {
    setActiveClusterId(clusterId);
    requestFocusCluster(clusterId);
  }, [setActiveClusterId, requestFocusCluster]);

  const empty = outline.chapters.length === 0 && outline.inbox.length === 0;

  const renderNodes = (list: SidebarOutlineNode[], depth: number) => list.map(node => (
    <OutlineRow
      key={node.id}
      node={node}
      depth={depth}
      activeId={activeClusterId}
      collapsed={collapsedIds.has(node.id)}
      onToggleCollapse={toggleCollapsed}
      materials={materialsOf(node.id)}
      materialsOpen={materialsOpenIds.has(node.id)}
      onToggleMaterials={toggleMaterials}
      relations={relationsBySource.get(node.id) ?? []}
      onLocate={locate}
      renderChildren={renderNodes}
    />
  ));

  return (
    <div className="h-full overflow-auto p-2.5">
      {empty ? (
        <div className="px-3 py-10 text-center text-xs leading-relaxed text-muted-foreground/70">
          还没有内容。<br />在画布里提炼一些卡片，<br />大纲会自动浮现。
        </div>
      ) : (
        <>
          {outline.chapters.map((ch, i) => {
            const chapterCollapsed = collapsedIds.has(ch.islandId);
            return (
              <div key={ch.islandId} className="mb-3">
                <button
                  type="button"
                  onClick={() => toggleCollapsed(ch.islandId)}
                  className="flex w-full items-center gap-1 rounded-md px-1 py-0.5 text-left text-[13px] font-semibold text-[var(--canvas-title)] hover:bg-[var(--canvas-th)]"
                >
                  {chapterCollapsed
                    ? <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--canvas-sum)]" />
                    : <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--canvas-sum)]" />}
                  <span className="truncate">{chapterNo(i)}、{ch.title}</span>
                </button>
                {!chapterCollapsed && <div className="mt-0.5">{renderNodes(ch.nodes, 0)}</div>}
              </div>
            );
          })}

          {/* 待整理区：正式章节之外的折叠段，恒在底部（PRD 5.7；空着就不占地方） */}
          {outline.inbox.length > 0 && (
            <div className="mt-1 border-t border-[var(--canvas-rule)] pt-2">
              <button
                type="button"
                onClick={() => toggleCollapsed(INBOX_KEY)}
                className="flex w-full items-center gap-1 rounded-md px-1 py-0.5 text-left text-[13px] font-semibold text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)]"
              >
                {collapsedIds.has(INBOX_KEY)
                  ? <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                  : <ChevronDown className="h-3.5 w-3.5 shrink-0" />}
                <Inbox className="h-3.5 w-3.5 shrink-0" />
                <span className="truncate">待整理区</span>
                <span className="ml-auto text-[11px] font-normal tabular-nums">{outline.inbox.length}</span>
              </button>
              {!collapsedIds.has(INBOX_KEY) && <div className="mt-0.5">{renderNodes(outline.inbox, 0)}</div>}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function OutlineRow({
  node, depth, activeId, collapsed, onToggleCollapse,
  materials, materialsOpen, onToggleMaterials, relations, onLocate, renderChildren,
}: {
  node: SidebarOutlineNode;
  depth: number;
  activeId: string | null;
  collapsed: boolean;
  onToggleCollapse: (id: string) => void;
  materials: OutlineMaterialView[];
  materialsOpen: boolean;
  onToggleMaterials: (id: string) => void;
  relations: OutgoingRelation[];
  onLocate: (clusterId: string) => void;
  renderChildren: (list: SidebarOutlineNode[], depth: number) => React.ReactNode;
}) {
  const isQuestion = node.kind === 'question';
  const isActive = activeId === node.id;
  const hasKids = node.children.length > 0;
  const indent = 10 + depth * 12;

  return (
    <div>
      <div
        className={cn(
          'group flex items-start gap-1 rounded-md py-1 pr-1.5 text-[13px] leading-[1.5] transition-colors',
          // 问题：低饱和暖色（同 PRD 12.7 问题卡的同色系弱化版），不上类型标签
          isQuestion && 'bg-[var(--canvas-question-bg)] text-[var(--canvas-question-tx)] ring-1 ring-inset ring-[var(--canvas-question-bd)]/45',
          !isQuestion && 'text-[var(--canvas-body)]',
          isActive && 'bg-[var(--canvas-accent-tint)] text-[var(--canvas-accent-title)]',
          !isActive && !isQuestion && 'hover:bg-[var(--canvas-th)]',
        )}
        style={{ paddingLeft: indent }}
      >
        {hasKids ? (
          <button
            type="button"
            onClick={() => onToggleCollapse(node.id)}
            title={collapsed ? '展开' : '折叠'}
            className="mt-0.5 grid h-4 w-4 shrink-0 place-items-center rounded text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)]"
          >
            {collapsed ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        ) : (
          <span className="mt-0.5 h-4 w-4 shrink-0" />
        )}
        <button
          type="button"
          onClick={() => onLocate(node.id)}
          className="min-w-0 flex-1 text-left"
        >
          {node.title}
        </button>
        {materials.length > 0 && (
          <button
            type="button"
            onClick={() => onToggleMaterials(node.id)}
            title={materialsOpen ? '收起材料' : '展开材料'}
            className="mt-0.5 shrink-0 rounded px-1 text-[11px] tabular-nums text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)] hover:text-[var(--canvas-accent-title)]"
          >
            {materials.length} 条材料
          </button>
        )}
      </div>

      {materialsOpen && materials.length > 0 && (
        <ul className="mb-0.5 space-y-1 pr-1.5" style={{ paddingLeft: indent + 20 }}>
          {materials.map(m => (
            <li key={m.id} className="border-l-2 border-[var(--canvas-rule)] pl-2 text-[12px] leading-[1.55] text-[var(--canvas-sum)]">
              {m.content}
            </li>
          ))}
        </ul>
      )}

      {relations.map(rel => (
        <button
          key={rel.id}
          type="button"
          onClick={() => onLocate(rel.targetId)}
          title={`定位到「${rel.targetText}」`}
          className="flex w-full items-baseline gap-1 rounded-md py-0.5 pr-1.5 text-left text-[11px] text-[var(--canvas-sum)] hover:bg-[var(--canvas-th)] hover:text-[var(--canvas-accent-title)]"
          style={{ paddingLeft: indent + 20 }}
        >
          <span className="shrink-0">→ {rel.label}</span>
          <span className="truncate">{rel.targetText}</span>
        </button>
      ))}

      {hasKids && !collapsed && renderChildren(node.children, depth + 1)}
    </div>
  );
}
