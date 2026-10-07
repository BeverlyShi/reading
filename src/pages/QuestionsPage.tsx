/**
 * QuestionsPage — 主题首页（主题书架合并 · 批 2；工作台首页拆出后只剩主题这一块）
 *
 * 照已验收原型（.design/topic-merge-demo 的 home.js + views.css；页头照 .design/workbench-home 的 TopicsHome）：
 * 标题行左边是面包屑「工作台 › 主题」（不另起大标题，只留 sr-only 的 h1），右边搜索 /「显示」/「地图」/ 新建主题。
 * 状态分组（.design/topic-status-groups）：「显示」面板选布局（文件夹 / 列表 / 看板）、分组（按状态 / 不分组）、排序（最近编辑 / 名称），
 * 偏好连同各组收起落 localStorage（services/topics/topicsDisplayPrefs）。按状态分组时 研究中 → 待研究 → 阶段完成（默认收起），
 * 文件夹布局每组一条吸顶分组条（TopicStatusBand），列表布局是平铺不分组的表格（TopicsTable：表头排序、状态筛选只在列表、行内改状态），
 * 看板（TopicsBoard）固定按状态分列 待研究 → 研究中 → 阶段完成、占满剩余高度列内各自滚动，拖卡片跨列改状态；
 * 三种布局改状态都走 handleSetStatus（带撤销）。全程不报数。「地图」是独立开关，进整库地图，再点回到原布局。
 * 改名是原地的（InlineTopicTitle）：三种布局点标题文字、或「⋯」菜单里的「重命名」，标题就地变输入框，回车保存；
 * 同时只改一个（editingRel），搜索、切布局、进地图都会收掉。改名成功不弹 toast，卡片一闪就够。
 * 旧分组横幅在各布局的内容最上方。
 *
 * 资料托盘与审查提示条已搬走：资料走侧栏「资料」，审查提示条在工作台首页（WorkbenchHomePage）。
 * 所有写盘都记人工编辑（markUserEdit），免得索引对账把自己的改动当成 AI 写的。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChevronRight, Plus, Search } from 'lucide-react';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useBookStore } from '@/stores/bookStore';
import { pinTopic, selectPinnedRels, unpinTopic, useTopicPinsStore } from '@/stores/topicPinsStore';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { setQuestionStatus, type QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { createFile, deleteFile, readFile, writeFile } from '@/services/wiki/wikiService';
import { createTopicFile, isValidTopicTitle, TITLE_RULE_MESSAGE } from '@/services/topics/createTopic';
import { renameTopic } from '@/services/topics/renameTopic';
import {
  exclusiveTopicBookIds, exclusiveTopicOutputs, topicMaterialBookIds,
  unclassifiedBooks,
} from '@/services/topics/topicStats';
import {
  legacyGroups, legacyGroupTitle, migrateLegacyGroups, readLegacyGroupsMark, writeLegacyGroupsMark,
  type LegacyGroup,
} from '@/services/topics/legacyGroups';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { WikiRootPrompt, useWikiTree } from '@/components/wiki/WikiTabShared';
import { KnowledgeMap } from '@/components/wiki/KnowledgeMap';
import { useRelationMap } from '@/components/wiki/useRelationMap';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { TopicsFolders } from '@/components/topics/TopicsFolders';
import { TopicsTable } from '@/components/topics/TopicsTable';
import { TopicsBoard } from '@/components/topics/TopicsBoard';
import { TopicsDisplayMenu, TopicsMapToggle } from '@/components/topics/TopicsDisplayMenu';
import { useTopicsDisplay } from '@/components/topics/useTopicsDisplay';
import type { TopicEntry, TopicGroupControls, TopicItemHandlers } from '@/components/topics/topicsLayout';
import { compareTopics } from '@/services/topics/topicsDisplayPrefs';
import { LegacyGroupsBanner } from '@/components/topics/LegacyGroupsBanner';
import { DeleteTopicDialog, MigrateGroupsDialog, NewTopicDialog } from '@/components/topics/TopicDialogs';
import { flashElement, truncateTitle } from '@/components/topics/topicVisuals';

type MaterialsFilter = 'unclassified' | 'all';

function titleOf(rel: string): string {
  return (rel.split('/').pop() ?? '').replace(/\.md$/i, '');
}

const ZONE_HEAD = 'mb-3.5 flex min-h-9 items-center gap-2';
/** .crumbs button */
const CRUMB = 'rounded-md px-1.5 py-[3px] whitespace-nowrap hover:bg-muted hover:text-foreground';

export function QuestionsPage({ onOpenPage, onOpenBook, onOpenWorkbenchHome }: {
  onOpenPage: (rel: string) => void;
  /** 进整屏阅读（地图里点书）；from 给面包屑用 */
  onOpenBook: (bookId: string, from: MaterialsFilter) => void;
  /** 面包屑「工作台」：回工作台首页 */
  onOpenWorkbenchHome: () => void;
}) {
  const { root } = useWikiTree();
  const refreshTree = useWikiStore(s => s.refreshTree);
  const { index, refresh: refreshIndex } = useWikiIndex();
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const books = useBookStore(s => s.books);
  const booksLoaded = useBookStore(s => s.loaded);
  const pins = useTopicPinsStore(s => s.pins);
  const scrollRef = useRef<HTMLDivElement>(null);

  const [mapOn, setMapOn] = useState(false);
  const [query, setQuery] = useState('');
  const display = useTopicsDisplay();
  const { prefs, update: updateDisplay, expand: expandGroup } = display;
  const [creating, setCreating] = useState<QuestionStatus | null>(null);
  const [editingRel, setEditingRel] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<WikiPage | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [migrateOpen, setMigrateOpen] = useState(false);
  const [groups, setGroups] = useState<LegacyGroup[]>([]);
  const [markTick, setMarkTick] = useState(0);

  // 未归类（旧分组迁移的 toast 报数用）要等索引对上当前根、书库加载过一次才算，免得先报一个错的数
  const indexReady = !root || indexedRoot === root;
  const unclassified = useMemo(
    () => (indexReady && booksLoaded ? unclassifiedBooks(index, books) : null),
    [indexReady, booksLoaded, index, books],
  );

  const booksById = useMemo(() => new Map(books.map(book => [book.id, book])), [books]);
  const entries = useMemo<TopicEntry[]>(() => index.byType.question
    .map(page => ({
      page,
      materials: topicMaterialBookIds(page, books).map(id => booksById.get(id)!),
    })),
  [index, books, booksById]);

  const pinned = useMemo(() => new Set(selectPinnedRels(pins, root, index)), [pins, root, index]);

  // ── 旧分组横幅 ──
  useEffect(() => {
    if (!root) return;
    let alive = true;
    legacyGroups().then(next => { if (alive) setGroups(next); }).catch(() => { /* 读不到旧表就不提示 */ });
    return () => { alive = false; };
  }, [root, books]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const mark = useMemo(() => (root ? readLegacyGroupsMark(root) : null), [root, markTick]);
  const setMark = useCallback((next: 'migrated' | 'dismissed' | null) => {
    if (!root) return;
    writeLegacyGroupsMark(root, next);
    setMarkTick(n => n + 1);
  }, [root]);
  const showBanner = !!root && mark === null && groups.some(group => group.bookIds.length > 0);

  const flashCard = useCallback((rel: string) => {
    flashElement(() => [...(scrollRef.current?.querySelectorAll<HTMLElement>('[data-topic-card]') ?? [])]
      .find(el => el.dataset.topicCard === rel));
  }, []);

  const refreshAll = useCallback(async () => {
    await refreshTree();
    await refreshIndex();
  }, [refreshTree, refreshIndex]);

  // ── 新建 ──
  const createTopic = useCallback(async (title: string, status: QuestionStatus): Promise<boolean> => {
    if (!root) return false;
    if (!isValidTopicTitle(title)) {
      toast.error(TITLE_RULE_MESSAGE);
      return false;
    }
    try {
      const rel = await createTopicFile(root, title, status);
      await refreshAll();
      setCreating(null);
      expandGroup(status);
      toast('已新建主题', {
        action: {
          label: '撤销',
          onClick: () => {
            void (async () => {
              try {
                await deleteFile(root, rel);
                useTopicPinsStore.getState().removeRel(root, rel);
                await refreshAll();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : '撤销失败，请手动删除');
              }
            })();
          },
        },
      });
      flashCard(rel);
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '新建主题失败，请重试');
      return false;
    }
  }, [root, refreshAll, flashCard, expandGroup]);

  // ── 改状态：只动页头 status 那一行，撤销 = 把改之前的原文写回去 ──
  const writeBack = useCallback(async (rel: string, text: string) => {
    if (!root) return;
    await writeFile(root, rel, text);
    await markUserEdit(root, rel, text).catch(() => { /* 归属记不上不影响写入 */ });
    await refreshIndex();
  }, [root, refreshIndex]);

  const handleSetStatus = useCallback(async (page: WikiPage, status: QuestionStatus) => {
    if (!root) return;
    try {
      const text = await readFile(root, page.rel);
      await writeBack(page.rel, setQuestionStatus(text, status));
      expandGroup(status);
      toast(`「${truncateTitle(page.title, 14)}」改为${STATUS_LABEL[status]}`, {
        action: {
          label: '撤销',
          onClick: () => { void writeBack(page.rel, text).catch(e => toast.error(e instanceof Error ? e.message : '撤销失败')); },
        },
      });
      flashCard(page.rel);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '改状态失败，请重试');
    }
  }, [root, writeBack, flashCard, expandGroup]);

  // ── 删除：主题文件 + 只链到它的文档。删之前把原文读下来，读全了才给撤销 ──
  const deleteTarget = useMemo(() => {
    if (!deleting) return null;
    return {
      title: deleting.title,
      outputs: exclusiveTopicOutputs(index, deleting.rel).length,
      materials: topicMaterialBookIds(deleting, books).length,
      exclusive: exclusiveTopicBookIds(deleting, index, books).length,
    };
  }, [deleting, index, books]);

  const confirmDelete = useCallback(async () => {
    if (!root || !deleting || deleteBusy) return;
    const page = deleting;
    const rels = [page.rel, ...exclusiveTopicOutputs(index, page.rel).map(output => output.rel)];
    setDeleteBusy(true);
    let backups: Array<{ rel: string; text: string }> | null = [];
    try {
      for (const rel of rels) backups.push({ rel, text: await readFile(root, rel) });
    } catch {
      backups = null;
    }
    const pinsBefore = useTopicPinsStore.getState().pins[root] ?? [];
    const pinAt = pinsBefore.indexOf(page.rel);
    try {
      for (const rel of rels) await deleteFile(root, rel);
      useTopicPinsStore.getState().removeRel(root, page.rel);
      await refreshAll();
      setDeleting(null);
      const restore = backups;
      toast(`已删除主题「${truncateTitle(page.title, 14)}」，资料都还在`, restore ? {
        action: {
          label: '撤销',
          onClick: () => {
            void (async () => {
              try {
                for (const { rel, text } of restore) {
                  await createFile(root, rel, text);
                  await markUserEdit(root, rel, text).catch(() => { /* 归属记不上不影响恢复 */ });
                }
                if (pinAt !== -1) {
                  const store = useTopicPinsStore.getState();
                  store.pin(root, page.rel);
                  store.move(root, page.rel, pinAt);
                }
                await refreshAll();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : '恢复失败');
              }
            })();
          },
        },
      } : undefined);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除主题失败，请重试');
      await refreshAll().catch(() => {});
    } finally {
      setDeleteBusy(false);
    }
  }, [root, deleting, deleteBusy, index, refreshAll]);

  // ── 重命名（原地）──
  const validateRename = useCallback((page: WikiPage, title: string): string | null => {
    if (!title) return '标题不能为空';
    if (!isValidTopicTitle(title)) return TITLE_RULE_MESSAGE;
    if (index.byType.question.some(other => other.rel !== page.rel && other.title === title)) return `已有同名主题「${title}」`;
    return null;
  }, [index]);

  const renamePage = useCallback(async (page: WikiPage, title: string): Promise<string | null> => {
    if (!root) return null;
    if (title === page.title) { setEditingRel(null); return null; }
    const invalid = validateRename(page, title);
    if (invalid) return invalid;
    try {
      const next = await renameTopic(root, index, page.rel, title);
      useTopicPinsStore.getState().renameRel(root, page.rel, next);
      await refreshAll();
      setEditingRel(null);
      flashCard(next);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : '重命名失败，请重试';
    }
  }, [root, index, validateRename, refreshAll, flashCard]);

  // ── 旧分组迁移 ──
  const dismissBanner = useCallback(() => {
    setMark('dismissed');
    toast('横幅已收起', { action: { label: '撤销', onClick: () => setMark(null) } });
  }, [setMark]);

  const confirmMigrate = useCallback(async (groupIds: string[]) => {
    if (!root) return;
    const picked = groups.filter(group => groupIds.includes(group.id));
    const before = unclassified ?? unclassifiedBooks(index, books);
    try {
      const { createdRels, skipped } = await migrateLegacyGroups(root, picked);
      setMark('migrated');
      await refreshAll();
      setMigrateOpen(false);
      const createdTitles = new Set(createdRels.map(titleOf));
      const moved = new Set(picked.filter(group => createdTitles.has(legacyGroupTitle(group.name))).flatMap(group => group.bookIds));
      const after = before.filter(book => !moved.has(book.id)).length;
      toast(`已新建 ${createdRels.length} 个待研究主题，未归类从 ${before.length} 份降到 ${after} 份${skipped ? `，${skipped} 个重名已跳过` : ''}`, {
        action: {
          label: '撤销',
          onClick: () => {
            void (async () => {
              try {
                for (const rel of createdRels) {
                  await deleteFile(root, rel);
                  useTopicPinsStore.getState().removeRel(root, rel);
                }
                setMark(null);
                await refreshAll();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : '撤销失败');
              }
            })();
          },
        },
      });
      flashElement(() => scrollRef.current?.querySelector('[data-topic-section="未解答"]'));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '转换失败，请重试');
      await refreshAll().catch(() => {});
    }
  }, [root, groups, unclassified, index, books, setMark, refreshAll]);

  // ── 地图 ──
  const map = useRelationMap(index);
  const [mapContainer, setMapContainer] = useState<HTMLDivElement | null>(null);

  // ── 布局 ──
  const q = query.trim().toLowerCase();
  const visible = useMemo(() => entries
    .filter(entry => !q || entry.page.title.toLowerCase().includes(q))
    .sort((a, b) => compareTopics(prefs.sort)(a.page, b.page)),
  [entries, q, prefs.sort]);

  const handlers = useMemo<TopicItemHandlers>(() => ({
    onOpen: page => onOpenPage(page.rel),
    onTogglePin: page => {
      if (!root) return;
      if (pinned.has(page.rel)) unpinTopic(root, page.rel);
      else pinTopic(root, page.rel, page.title);
    },
    onSetStatus: (page, next) => void handleSetStatus(page, next),
    onDelete: setDeleting,
    editingRel,
    onStartRename: page => setEditingRel(page.rel),
    validateRename,
    onCommitRename: renamePage,
    onCancelRename: () => setEditingRel(null),
  }), [root, pinned, onOpenPage, handleSetStatus, editingRel, validateRename, renamePage]);

  const groupControls = useMemo<TopicGroupControls>(() => ({
    collapsed: prefs.collapsed,
    onToggleGroup: display.toggleCollapsed,
    onCreate: setCreating,
  }), [prefs.collapsed, display.toggleCollapsed]);

  // 看板占满剩余高度、列内各自滚动：滚动容器与主题区改成纵向 flex，看板吃掉剩下的高度（太矮时至少 420，整页才滚）
  const boardOn = !!root && !mapOn && prefs.layout === 'board';

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      <div data-tauri-drag-region className="h-7 shrink-0" />
      <div ref={scrollRef} className={cn('min-h-0 flex-1 overflow-auto px-6', boardOn ? 'flex flex-col pb-6' : 'pb-[110px]')}>
        {/* 上边距放在里面：滚动容器自己带 padding-top 时吸顶的分组条 / 表头会停在留白下沿，卡片从缝里透出来 */}
        <section aria-label="主题" className={cn('pt-2', boardOn && 'flex flex-1 flex-col')}>
          <h1 className="sr-only">主题</h1>
          <div className={ZONE_HEAD}>
            <nav aria-label="主题首页导航" className="flex items-center gap-0.5 text-xs text-muted-foreground">
              <button type="button" onClick={onOpenWorkbenchHome} className={CRUMB}>工作台</button>
              <ChevronRight aria-hidden="true" className="size-3 shrink-0" />
              <span aria-current="page" className="px-1.5 py-[3px] text-foreground">主题</span>
            </nav>
            <span className="flex-1" />
            {!mapOn && (
              <label className="flex h-8 w-[220px] items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-muted-foreground">
                <Search aria-hidden="true" className="size-3.5" />
                <input
                  value={query}
                  onChange={event => { setQuery(event.target.value); setEditingRel(null); }}
                  placeholder="搜索主题"
                  aria-label="搜索主题"
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
                />
              </label>
            )}
            <TopicsDisplayMenu
              prefs={prefs}
              mapOn={mapOn}
              onPickLayout={layout => { updateDisplay(() => ({ layout })); setMapOn(false); setEditingRel(null); }}
              onSetGroup={group => updateDisplay(() => ({ group }))}
              onSetSort={sort => updateDisplay(() => ({ sort }))}
              onReset={display.reset}
            />
            <TopicsMapToggle on={mapOn} onToggle={() => { setMapOn(on => !on); setEditingRel(null); }} />
            <Button disabled={!root} onClick={() => setCreating('未解答')} className="h-8 gap-1.5 px-3 text-[13px]">
              <Plus className="size-3.5" />新建主题
            </Button>
          </div>

          {!root ? (
            <WikiRootPrompt hint="选择知识库目录后，这里会列出你的学习主题。" />
          ) : mapOn ? (
            <div data-testid="topics-map" className="h-[calc(100vh-180px)] min-h-[540px] overflow-hidden rounded-xl border border-border bg-background p-3">
              <div ref={setMapContainer} className="h-full" />
              {map.root && (
                <KnowledgeMap
                  key={map.root}
                  {...map}
                  root={map.root}
                  embedded
                  container={mapContainer}
                  onClose={() => {}}
                  onOpenPage={onOpenPage}
                  onOpenBook={id => onOpenBook(id, 'all')}
                />
              )}
            </div>
          ) : (
            <>
              {showBanner && (
                <LegacyGroupsBanner groups={groups} onPick={() => setMigrateOpen(true)} onDismiss={dismissBanner} />
              )}
              {prefs.layout === 'board' ? (
                <div className="flex min-h-[420px] flex-1 flex-col">
                  <TopicsBoard
                    entries={visible}
                    searching={!!q}
                    pinned={pinned}
                    handlers={handlers}
                    groups={groupControls}
                  />
                </div>
              ) : prefs.layout === 'list' ? (
                <TopicsTable
                  entries={visible}
                  searching={!!q}
                  sort={prefs.sort}
                  onSort={sort => updateDisplay(() => ({ sort }))}
                  pinned={pinned}
                  handlers={handlers}
                />
              ) : (
                <TopicsFolders
                  entries={visible}
                  grouped={prefs.group === 'status'}
                  searching={!!q}
                  pinned={pinned}
                  handlers={handlers}
                  groups={groupControls}
                />
              )}
            </>
          )}
        </section>
      </div>

      <NewTopicDialog
        open={creating !== null}
        initialStatus={creating ?? '未解答'}
        onOpenChange={open => { if (!open) setCreating(null); }}
        onCreate={createTopic}
      />
      <DeleteTopicDialog
        target={deleteTarget}
        busy={deleteBusy}
        onOpenChange={open => { if (!open) setDeleting(null); }}
        onConfirm={() => void confirmDelete()}
      />
      <MigrateGroupsDialog
        open={migrateOpen}
        groups={groups}
        onOpenChange={setMigrateOpen}
        onConfirm={confirmMigrate}
      />
    </div>
  );
}
