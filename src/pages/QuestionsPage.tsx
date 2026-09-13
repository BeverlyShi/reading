/**
 * QuestionsPage — 主题首页（主题书架合并 · 批 2）
 *
 * 照已验收原型（.design/topic-merge-demo 的 home.js + views.css）分两层：
 *   · 上层「资料」：未归类、全部资料两个灰色托盘，标题行放全局导入；
 *   · 下层「主题」：按状态分组（研究中 → 待研究 → 阶段完成，最后一组默认收起）的文件夹卡，
 *     可切到整库地图。旧分组横幅在文件夹视图的标题行下方。
 *
 * 全库有未审查改动的页面仍在页顶报数（审查入口，批 4b），一个都没有时整条不占位。
 * 所有写盘都记人工编辑（markUserEdit），免得索引对账把自己的改动当成 AI 写的。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChevronDown, ChevronRight, Download, Hash, LayoutGrid, Library, Plus, Search, Share2 } from 'lucide-react';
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
  exclusiveTopicBookIds, exclusiveTopicOutputs, formatRelativeEdited, topicMaterialBookIds, topicOutputs,
  unclassifiedBooks,
} from '@/services/topics/topicStats';
import {
  legacyGroups, legacyGroupTitle, migrateLegacyGroups, readLegacyGroupsMark, writeLegacyGroupsMark,
  type LegacyGroup,
} from '@/services/topics/legacyGroups';
import type { Book } from '@/types/book';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { WikiRootPrompt, useWikiTree } from '@/components/wiki/WikiTabShared';
import { ReviewBanner } from '@/components/wiki/ReviewAnnotation';
import { KnowledgeMap } from '@/components/wiki/KnowledgeMap';
import { useRelationMap } from '@/components/wiki/useRelationMap';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { MaterialTrays } from '@/components/topics/MaterialTrays';
import { TopicFolderCard } from '@/components/topics/TopicFolderCard';
import { LegacyGroupsBanner } from '@/components/topics/LegacyGroupsBanner';
import { DeleteTopicDialog, MigrateGroupsDialog, NewTopicDialog, RenameTopicDialog } from '@/components/topics/TopicDialogs';
import { flashElement, HOME_STATUS_ORDER, StatusDot, truncateTitle } from '@/components/topics/topicVisuals';

type MaterialsFilter = 'unclassified' | 'all';

interface TopicEntry {
  page: WikiPage;
  materials: Book[];
  outputCount: number;
}

function titleOf(rel: string): string {
  return (rel.split('/').pop() ?? '').replace(/\.md$/i, '');
}

const ZONE_HEAD = 'mb-3.5 flex min-h-9 items-center gap-2';

export function QuestionsPage({ onOpenPage, onOpenMaterials, onOpenBookSpace, onImport }: {
  onOpenPage: (rel: string) => void;
  /** 进资料列表（未归类 / 全部资料） */
  onOpenMaterials: (filter: MaterialsFilter) => void;
  /** 进资料页；from 给面包屑用 */
  onOpenBookSpace: (bookId: string, from: MaterialsFilter) => void;
  /** 全局导入：结果落在未归类 */
  onImport: () => void;
}) {
  const { root } = useWikiTree();
  const refreshTree = useWikiStore(s => s.refreshTree);
  const { index, reviewStates, refresh: refreshIndex } = useWikiIndex();
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const books = useBookStore(s => s.books);
  const booksLoaded = useBookStore(s => s.loaded);
  const pins = useTopicPinsStore(s => s.pins);
  const scrollRef = useRef<HTMLDivElement>(null);

  const [view, setView] = useState<'folders' | 'map'>('folders');
  const [query, setQuery] = useState('');
  const [doneOpen, setDoneOpen] = useState(false);
  const [creating, setCreating] = useState<QuestionStatus | null>(null);
  const [renaming, setRenaming] = useState<WikiPage | null>(null);
  const [deleting, setDeleting] = useState<WikiPage | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [migrateOpen, setMigrateOpen] = useState(false);
  const [groups, setGroups] = useState<LegacyGroup[]>([]);
  const [markTick, setMarkTick] = useState(0);

  const dirtyPages = useMemo(
    () => [...reviewStates]
      .filter(([, state]) => state === 'dirty')
      .map(([rel]) => index.byRel.get(rel))
      .filter((p): p is NonNullable<typeof p> => p !== undefined),
    [reviewStates, index],
  );

  // 未归类要等索引对上当前根、书库加载过一次才报数，免得先闪一个错的数
  const indexReady = !root || indexedRoot === root;
  const unclassified = useMemo(
    () => (indexReady && booksLoaded ? unclassifiedBooks(index, books) : null),
    [indexReady, booksLoaded, index, books],
  );

  const booksById = useMemo(() => new Map(books.map(book => [book.id, book])), [books]);
  const entries = useMemo<TopicEntry[]>(() => index.byType.question
    .map(page => ({
      page,
      materials: topicMaterialBookIds(page, index, books).map(id => booksById.get(id)!),
      outputCount: topicOutputs(index, page.rel).length,
    }))
    .sort((a, b) => (b.page.mtimeMs ?? -Infinity) - (a.page.mtimeMs ?? -Infinity)),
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
      if (status === '已回答') setDoneOpen(true);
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
  }, [root, refreshAll, flashCard]);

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
      if (status === '已回答') setDoneOpen(true);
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
  }, [root, writeBack, flashCard]);

  // ── 删除：主题文件 + 只链到它的产出。删之前把原文读下来，读全了才给撤销 ──
  const deleteTarget = useMemo(() => {
    if (!deleting) return null;
    return {
      title: deleting.title,
      outputs: exclusiveTopicOutputs(index, deleting.rel).length,
      materials: topicMaterialBookIds(deleting, index, books).length,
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

  // ── 重命名 ──
  const handleRename = useCallback(async (title: string): Promise<string | null> => {
    if (!root || !renaming) return null;
    if (title === renaming.title) { setRenaming(null); return null; }
    if (!isValidTopicTitle(title)) return TITLE_RULE_MESSAGE;
    if (index.byType.question.some(page => page.rel !== renaming.rel && page.title === title)) return `已有同名主题「${title}」`;
    try {
      const next = await renameTopic(root, index, renaming.rel, title);
      useTopicPinsStore.getState().renameRel(root, renaming.rel, next);
      await refreshAll();
      setRenaming(null);
      toast.success(`已重命名为「${truncateTitle(title, 14)}」`);
      flashCard(next);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : '重命名失败，请重试';
    }
  }, [root, renaming, index, refreshAll, flashCard]);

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

  const q = query.trim().toLowerCase();

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto px-6 pt-4 pb-[110px]">
        {root && <ReviewBanner pages={dirtyPages} onOpenPage={onOpenPage} />}

        <section aria-label="资料" className="mb-[30px]">
          <div className={ZONE_HEAD}>
            <Library aria-hidden="true" className="size-4 text-muted-foreground" />
            <h2 className="text-base font-semibold">资料</h2>
            <span className="flex-1" />
            <Button variant="outline" onClick={onImport} className="h-8 gap-1.5 px-3 text-[13px]">
              <Download className="size-3.5" />导入资料
            </Button>
          </div>
          <MaterialTrays
            books={books}
            loaded={booksLoaded}
            unclassified={unclassified}
            onOpenMaterials={onOpenMaterials}
            onOpenBook={bookId => onOpenBookSpace(bookId, 'unclassified')}
          />
        </section>

        <section aria-label="主题" className="border-t border-border pt-6">
          <div className={ZONE_HEAD}>
            <Hash aria-hidden="true" className="size-4 text-muted-foreground" />
            <h2 className="text-base font-semibold">主题</h2>
            <span className="flex-1" />
            {view === 'folders' && (
              <label className="flex h-8 w-[220px] items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-muted-foreground">
                <Search aria-hidden="true" className="size-3.5" />
                <input
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  placeholder="搜索主题"
                  aria-label="搜索主题"
                  className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
                />
              </label>
            )}
            <div className="inline-flex h-8 gap-0.5 rounded-lg border border-black/[0.035] bg-muted p-[3px]">
              {([['folders', '文件夹', LayoutGrid], ['map', '地图', Share2]] as const).map(([key, label, Icon]) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={view === key}
                  onClick={() => setView(key)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md px-2.5 text-[13px] text-muted-foreground',
                    view === key && 'bg-background text-foreground shadow-[0_1px_2px_rgba(0,0,0,.08)]',
                  )}
                >
                  <Icon aria-hidden="true" className="size-3.5" />{label}
                </button>
              ))}
            </div>
            <Button disabled={!root} onClick={() => setCreating('未解答')} className="h-8 gap-1.5 px-3 text-[13px]">
              <Plus className="size-3.5" />新建主题
            </Button>
          </div>

          {!root ? (
            <WikiRootPrompt hint="选择知识库目录后，这里会列出你的学习主题。" />
          ) : view === 'map' ? (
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
                  onOpenBook={id => onOpenBookSpace(id, 'all')}
                />
              )}
            </div>
          ) : (
            <>
              {showBanner && (
                <LegacyGroupsBanner groups={groups} onPick={() => setMigrateOpen(true)} onDismiss={dismissBanner} />
              )}
              {HOME_STATUS_ORDER.map(status => {
                const list = entries.filter(entry => entry.page.status === status && (!q || entry.page.title.toLowerCase().includes(q)));
                const folded = status === '已回答' && !doneOpen && !q;
                return (
                  <section key={status} data-topic-section={status} aria-label={STATUS_LABEL[status]} className="mb-[22px]">
                    <div className="mb-2.5 flex h-7 items-center gap-2">
                      <StatusDot status={status} />
                      <h3 className="text-[13px] font-semibold">{STATUS_LABEL[status]}</h3>
                      <span className="text-[11px] text-muted-foreground tabular-nums">{list.length}</span>
                      {status === '已回答' ? (
                        <button
                          type="button"
                          aria-expanded={!folded}
                          onClick={() => setDoneOpen(open => !open)}
                          className="inline-flex items-center gap-1 rounded-md px-1.5 py-[3px] text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          {folded ? '展开' : '收起'}
                          {folded ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
                        </button>
                      ) : (
                        <button
                          type="button"
                          aria-label={`在「${STATUS_LABEL[status]}」新建`}
                          title={`在「${STATUS_LABEL[status]}」新建`}
                          onClick={() => setCreating(status)}
                          className="flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
                        >
                          <Plus className="size-3.5" />
                        </button>
                      )}
                    </div>
                    {!folded && (
                      <div className="grid grid-cols-[repeat(auto-fill,minmax(172px,1fr))] gap-x-5 gap-y-[22px]">
                        {list.length === 0 ? (
                          <div className="px-0.5 py-1 text-xs text-muted-foreground">{q ? '没有匹配的主题' : '暂无'}</div>
                        ) : list.map(({ page, materials, outputCount }) => (
                          <TopicFolderCard
                            key={page.rel}
                            page={page}
                            materials={materials}
                            outputCount={outputCount}
                            pinned={pinned.has(page.rel)}
                            edited={formatRelativeEdited(page.mtimeMs)}
                            onOpen={() => onOpenPage(page.rel)}
                            onTogglePin={() => {
                              if (pinned.has(page.rel)) unpinTopic(root, page.rel);
                              else pinTopic(root, page.rel, page.title);
                            }}
                            onSetStatus={next => void handleSetStatus(page, next)}
                            onRename={() => setRenaming(page)}
                            onDelete={() => setDeleting(page)}
                          />
                        ))}
                      </div>
                    )}
                  </section>
                );
              })}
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
      <RenameTopicDialog
        title={renaming?.title ?? null}
        onOpenChange={open => { if (!open) setRenaming(null); }}
        onRename={handleRename}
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
