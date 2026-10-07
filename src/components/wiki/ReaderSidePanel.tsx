/**
 * ReaderSidePanel — 阅读器左栏「相关知识」（阅读器三栏 · 批 2）
 *
 * 与主题工作台的 TopicSidePanel 同一张皮：sidebar 底色、右边一条 1px 分隔线、展开 288 收起 48。
 * 列的是这本书的内容总结 / 摘录 / 概念 / 实体，点一条不再进单页预览——外壳把它在阅读区开成一个标签，
 * 已经开着的那条在列表里高亮。这一栏接了资料页左栏的角色，所以也带自建入口：没有内容总结时那一行
 * 可点「＋ 写一篇」，概念 / 实体组标题右边一枚「＋」弹起名框（落盘编排在承载页）；摘录只由阅读器里
 * 选中原文产出，这一组不给「＋」。
 *
 * 收起状态全局只记一个值（不按书分），默认展开：它现在是这本书的目录，不只是一条附属侧栏。
 */

import { useMemo, useRef } from 'react';
import { FileText, PanelLeftClose, PanelLeftOpen, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { PendingSummaryNode, TREE_ACTION } from '@/components/topics/workspaceTree';
import { KNOWLEDGE_LABEL, type KnowledgeKind } from '@/services/topics/createKnowledge';
import { collectBookKnowledge } from '@/services/wiki/bookKnowledge';
import { useWikiIndex, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { cn } from '@/lib/utils';

const COLLAPSED_KEY = 'readerSideCollapsed';

/** 无痕模式下 localStorage 读写都会抛，读不到就按默认展开 */
export function loadSideCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveSideCollapsed(collapsed: boolean): void {
  try {
    localStorage.setItem(COLLAPSED_KEY, String(collapsed));
  } catch {
    // 存不下就算了，这一次会话里照常用
  }
}

export function ReaderSidePanel({ bookId, collapsed, onCollapsedChange, onOpenPage, openRels, onCreateSummary, onNewKnowledge }: {
  bookId: string;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  /** 点一条知识页：外壳把它开成新标签 */
  onOpenPage: (rel: string) => void;
  /** 已经开着的标签：列表里对应那条高亮 */
  openRels?: Set<string>;
  /** 不传就不出「＋ 写一篇」（没有知识库目录时） */
  onCreateSummary?: () => void;
  /** 不传就不出概念 / 实体组标题右边那枚「＋」 */
  onNewKnowledge?: (kind: KnowledgeKind) => void;
}) {
  const root = useWikiStore(s => s.root);
  const { index, loading } = useWikiIndex();
  const error = useWikiIndexStore(s => s.error);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const groups = useMemo(() => collectBookKnowledge(index, bookId), [index, bookId]);
  const collapseButton = useRef<HTMLButtonElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const toggleCollapsed = () => {
    onCollapsedChange(!collapsed);
    requestAnimationFrame(() => (collapsed ? collapseButton : expandButton).current?.focus());
  };

  return (
    <aside aria-label="相关知识" className={cn(
      // 底色跟全局侧栏同一档：与阅读区靠右边那条 1px 分隔线分开
      'h-full shrink-0 border-r border-border/40 bg-sidebar',
      collapsed ? 'w-12' : 'w-[288px]',
    )}>
      <div hidden={!collapsed} className="p-2">
        <Button ref={expandButton} variant="ghost" size="icon-sm" title="展开相关知识" aria-label="展开相关知识" aria-expanded={false} onClick={toggleCollapsed}>
          <PanelLeftOpen />
        </Button>
      </div>
      <div hidden={collapsed} className="flex h-full min-h-0 flex-col">
        <div className="flex shrink-0 items-center gap-2 px-3 pt-4 pb-3">
          <h2 className="min-w-0 flex-1 text-sm font-semibold">相关知识</h2>
          <Button ref={collapseButton} variant="ghost" size="icon-sm" title="收起相关知识" aria-label="收起相关知识" aria-expanded={true} onClick={toggleCollapsed}>
            <PanelLeftClose />
          </Button>
        </div>
        {!root ? <p className="px-4 py-2 text-[11px] text-muted-foreground">尚未设置知识库目录。</p>
          : error ? <p role="alert" className="px-4 py-2 text-[11px] text-destructive">相关知识读取失败，请稍后重试。</p>
            : loading || indexedRoot !== root ? <p className="px-4 py-2 text-[11px] text-muted-foreground">正在加载相关知识…</p>
              : (
                <ScrollArea className="min-h-0 flex-1">
                  <div className="space-y-5 px-3 pb-5">
                    {index.readFailures.length > 0 && <p role="status" className="text-[11px] text-muted-foreground">部分知识页读取失败，列表可能不完整。</p>}
                    {groups.map(group => (
                      <section key={group.label} aria-label={group.label}>
                        <h3 className="mb-1 flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground">
                          <span className="min-w-0 flex-1 truncate">{group.label} <span className="tabular-nums">{group.pages.length}</span></span>
                          {(group.type === 'concept' || group.type === 'entity') && onNewKnowledge && (
                            <button
                              type="button"
                              aria-label={`新建${KNOWLEDGE_LABEL[group.type]}`}
                              title={`新建${KNOWLEDGE_LABEL[group.type]}`}
                              onClick={() => onNewKnowledge(group.type)}
                              className={cn(TREE_ACTION, 'size-6')}
                            >
                              <Plus className="size-3" />
                            </button>
                          )}
                        </h3>
                        {group.pages.length === 0 ? (
                          group.type === 'source' && onCreateSummary
                            // 没有内容总结：这一行直接可点，写一篇去
                            ? <PendingSummaryNode iconClassName="size-3.5" onClick={onCreateSummary} />
                            : <p className="px-1 py-2 text-[11px] leading-relaxed text-muted-foreground">{group.type === 'source' ? '这份资料还没有整理成内容总结。' : group.type === 'excerpt' ? '还没有摘录，选中原文点「摘录」即可加入。' : `暂无直接关联的${group.label}。`}</p>
                        ) : group.pages.map(page => (
                          <Button
                            key={page.rel}
                            variant="ghost"
                            className={cn(
                              'h-auto min-h-8 w-full justify-start py-2 text-left text-[11px] font-normal hover:bg-sidebar-accent',
                              openRels?.has(page.rel) && 'bg-sidebar-accent text-foreground',
                            )}
                            title={page.title}
                            aria-label={`打开：${page.title}`}
                            aria-current={openRels?.has(page.rel) ? 'page' : undefined}
                            onClick={() => onOpenPage(page.rel)}
                          >
                            <FileText className="size-3 text-muted-foreground" />
                            <span className="truncate">{page.title}</span>
                          </Button>
                        ))}
                      </section>
                    ))}
                  </div>
                </ScrollArea>
              )}
      </div>
    </aside>
  );
}
