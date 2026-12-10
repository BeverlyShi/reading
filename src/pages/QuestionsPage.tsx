/**
 * QuestionsPage — 主题首页（主题书架合并 · 批 2；工作台首页拆出后只剩主题这一块）
 *
 * 照已验收原型（.design/topic-merge-demo 的 home.js + views.css；页头照 .design/workbench-home 的 TopicsHome）：
 * 标题行不放页名（侧栏「主题」已高亮，页名只留给读屏的隐藏 h1），控件靠左：搜索 /「显示」/「资料」/「地图」，新建主题留在最右。
 * 2026-10-22 起（原型「主题首页改版」方案 B）只留文件夹布局、不再按状态分组，卡片标题前带状态圈；
 * 2026-11-04 起（原型「主题首页优化」Page 2）状态筛选收进页头「状态」下拉（TopicsStatusFilter，可多选，空 = 全部），
 * 原来页头下那一排分段筛选和分隔线去掉；页头「排序」下拉（最近编辑 / 名称）。
 * 筛选与排序落 localStorage（services/topics/topicsDisplayPrefs）。列表 / 看板 / 分组条已退役。
 * 改状态走 handleSetStatus（带撤销），改到筛选之外的状态卡片随之消失。全程不报数。「地图」是独立开关，进整库地图，再点回到文件夹。
 * 改名是原地的（InlineTopicTitle）：点标题文字、或「⋯」菜单里的「重命名」，标题就地变输入框，回车保存；
 * 同时只改一个（editingRel），搜索、切筛选、进地图都会收掉。改名成功不弹 toast，卡片一闪就够。
 * 旧分组横幅在页头下方、栅格上方。
 *
 * 多选（主题首页批 2）：文件夹卡可勾选（勾选框悬停出现、有选中时常驻；Cmd/Ctrl+点击切换、Shift+点击按栅格渲染顺序选区间，
 * 已有选中时普通点击就是切换）。选中状态在这里：selected（rel，按插入顺序）+ anchor（上次点的那项，区间起点）。
 * 搜索、进地图、换知识库、按 Esc 都清空；批量操作做完也清空，操作条随之消失（改状态、看板多选拖拽放下、删除成功；
 * 删除弹窗点取消保留）；切筛选清空；索引刷新后剔掉已不存在的。
 * 有选中时底部浮出操作条（TopicsSelectionBar）：取消选择 / 改状态（handleSetStatusMany，撤销写回全部原文）/
 * 删除（同一个删除确认弹窗，多个主题时汇总计数：资料按整批删完后算，文档只计各自独占的；confirmDelete 逐个删、
 * 撤销恢复全部文件与固定位置）。除删除弹窗与删除 toast 外不报选了几个。
 *
 * 资料托盘与审查提示条已搬走：资料走侧栏「资料」，审查提示条在工作台首页（WorkbenchHomePage）。
 * 所有写盘都记人工编辑（markUserEdit），免得索引对账把自己的改动当成 AI 写的。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Plus, Search } from '@/components/ui/icons';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { pinTopic, selectPinnedRels, unpinTopic, useTopicPinsStore } from '@/stores/topicPinsStore';
import { useTopicsHomeRequestStore } from '@/stores/topicsHomeRequestStore';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import { parsePage, setQuestionStatus, type QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { deleteFile, readFile, writeFile } from '@/services/wiki/wikiService';
import { createTopicFile, isValidTopicTitle, titleRuleMessage } from '@/services/topics/createTopic';
import { dropTopicIntros, restoreTopicIntros, syncTopicIntroStatuses } from '@/services/topics/topicIntro';
import { renameTopic } from '@/services/topics/renameTopic';
import {
  exclusiveBookIdsForTopics, exclusiveTopicOutputs, topicMaterialBookIds,
  unclassifiedBooks,
} from '@/services/topics/topicStats';
import { matchesMaterialQuery } from '@/services/library/materialsFilter';
import {
  legacyGroups, legacyGroupTitle, migrateLegacyGroups, readLegacyGroupsMark, writeLegacyGroupsMark,
  type LegacyGroup,
} from '@/services/topics/legacyGroups';
import { Button } from '@/components/ui/button';
import { WikiRootPrompt, useWikiTree } from '@/components/wiki/WikiTabShared';
import { KnowledgeMap } from '@/components/wiki/KnowledgeMap';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import { cn } from '@/lib/utils';
import { useRelationMap } from '@/components/wiki/useRelationMap';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { TopicsFolders } from '@/components/topics/TopicsFolders';
import { TopicsMapToggle, TopicsSortMenu, TopicsStatusFilter } from '@/components/topics/TopicsDisplayMenu';
import { TopicsSelectionBar } from '@/components/topics/TopicsSelectionBar';
import { useTopicsDisplay } from '@/components/topics/useTopicsDisplay';
import type { TopicEntry, TopicItemHandlers } from '@/components/topics/topicsLayout';
import { compareTopics, matchesStatuses } from '@/services/topics/topicsDisplayPrefs';
import { LegacyGroupsBanner } from '@/components/topics/LegacyGroupsBanner';
import { DeleteTopicDialog, MigrateGroupsDialog, NewTopicDialog } from '@/components/topics/TopicDialogs';
import { flashElement, truncateTitle } from '@/components/topics/topicVisuals';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import { isFolderTopicRel, pageTitleOfRel as titleOf } from '@/services/wiki/wikiLayout';
import { folderTopicPageRels, removeFolderTopic, restorePageBackup } from '@/services/topics/deleteTopic';
import { useBooks, useLibraryReady } from '@/hooks/data';

const ZONE_HEAD = 'mb-3.5 flex min-h-9 items-center gap-2';

export function QuestionsPage({ onOpenPage, onOpenBook }: {
  onOpenPage: (rel: string) => void;
  /** 进整屏阅读（地图里点书）：落到这本书所在的主题 */
  onOpenBook: (bookId: string) => void;
}) {
  const { t } = useTranslation('topics');
  const { root } = useWikiTree();
  const refreshTree = useWikiStore(s => s.refreshTree);
  const { index, refresh: refreshIndex } = useWikiIndex();
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const books = useBooks();
  const booksLoaded = useLibraryReady();
  const pins = useTopicPinsStore(s => s.pins);
  const scrollRef = useRef<HTMLDivElement>(null);

  const [mapOn, setMapOn] = useState(false);
  const [query, setQuery] = useState('');
  const { prefs, update: updateDisplay } = useTopicsDisplay();
  const [creating, setCreating] = useState<QuestionStatus | null>(null);
  // 侧栏「置顶主题」旁的「+」：先切到这一页再请求新建，到了就开弹窗并消费掉
  const newTopicPending = useTopicsHomeRequestStore(st => st.newTopicPending);
  useEffect(() => {
    if (!newTopicPending || !root) return;
    useTopicsHomeRequestStore.getState().consumeNewTopic();
    setCreating('未解答'); // i18n-exception: 状态是落盘的 frontmatter 值
  }, [newTopicPending, root]);
  const [editingRel, setEditingRel] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<WikiPage[]>([]);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [migrateOpen, setMigrateOpen] = useState(false);
  const [groups, setGroups] = useState<LegacyGroup[]>([]);
  const [markTick, setMarkTick] = useState(0);
  const [selected, setSelected] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<string | null>(null);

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

  // ── 多选 ──
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const selecting = selected.length > 0;
  const clearSelection = useCallback(() => {
    setSelected(prev => (prev.length ? [] : prev));
    setAnchor(null);
  }, []);

  const selectTopic = useCallback((page: WikiPage, { range }: { range: boolean }, order: string[]) => {
    const rel = page.rel;
    const from = anchor ? order.indexOf(anchor) : -1;
    const to = order.indexOf(rel);
    if (range && from !== -1 && to !== -1) {
      const span = order.slice(Math.min(from, to), Math.max(from, to) + 1);
      setSelected(prev => [...prev, ...span.filter(r => !prev.includes(r))]);
    } else if (range) {
      setSelected(prev => (prev.includes(rel) ? prev : [...prev, rel]));
    } else {
      setSelected(prev => (prev.includes(rel) ? prev.filter(r => r !== rel) : [...prev, rel]));
    }
    setAnchor(rel);
  }, [anchor]);

  // 换知识库清空；索引刷新后剔掉已不存在的主题
  useEffect(() => { clearSelection(); }, [root, clearSelection]);
  useEffect(() => {
    const alive = new Set(index.byType.question.map(page => page.rel));
    setSelected(prev => (prev.every(rel => alive.has(rel)) ? prev : prev.filter(rel => alive.has(rel))));
  }, [index]);

  const selectedPages = useMemo(() => {
    const byRel = new Map(index.byType.question.map(page => [page.rel, page]));
    return selected.map(rel => byRel.get(rel)).filter((page): page is WikiPage => !!page);
  }, [selected, index]);

  // ── 旧分组横幅 ──
  useEffect(() => {
    if (!root) return;
    let alive = true;
    // 多数时候读回来还是空表：内容没变就留着原数组，别让整页白渲染一次（切进主题页时正撞在进场动效里）
    legacyGroups().then(next => {
      if (alive) setGroups(prev => (prev.length === 0 && next.length === 0 ? prev : next));
    }).catch(() => { /* 读不到旧表就不提示 */ });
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
  const createTopic = useCallback(async (title: string, intro: string, status: QuestionStatus): Promise<boolean> => {
    if (!root) return false;
    if (!isValidTopicTitle(title)) {
      toast.error(titleRuleMessage());
      return false;
    }
    try {
      const rel = await createTopicFile(root, title, status, [], { intro });
      await refreshAll();
      setCreating(null);
      // 新主题不在当前筛选里就切回「全部」，一闪高亮才看得见
      if (!matchesStatuses(prefs.statuses, status)) updateDisplay({ statuses: [] });
      toast(i18n.t('topics:home.created'), {
        action: {
          label: i18n.t('topics:undo'),
          onClick: () => {
            void (async () => {
              try {
                await deleteFile(root, rel);
                await dropTopicIntros(root, [title]).catch(() => { /* 简介行删不掉不影响撤销 */ });
                useTopicPinsStore.getState().removeRel(root, rel);
                await refreshAll();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : i18n.t('topics:assign.undoCreateFailed'));
              }
            })();
          },
        },
      });
      flashCard(rel);
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : i18n.t('topics:errors.createTopicFailed'));
      return false;
    }
  }, [root, refreshAll, flashCard, prefs.statuses, updateDisplay]);

  // ── 改状态：只动页头 status 那一行，撤销 = 把改之前的原文写回去 ──
  // 批量：跳过已是该状态的，逐个读原文 → 写回，最后刷一次索引；部分失败时成功的保留、另报错。撤销 = 把所有原文写回
  const handleSetStatusMany = useCallback(async (pages: WikiPage[], status: QuestionStatus) => {
    if (!root) return;
    // i18n-exception: 缺省状态是落盘的 frontmatter 值
    const todo = pages.filter(page => (page.status ?? '未解答') !== status);
    if (!todo.length) return;
    const done: Array<{ rel: string; text: string }> = [];
    let failure: unknown = null;
    for (const page of todo) {
      try {
        const text = await readFile(root, page.rel);
        const next = setQuestionStatus(text, status);
        await writeFile(root, page.rel, next);
        await markUserEdit(root, page.rel, next).catch(() => { /* 归属记不上不影响写入 */ });
        done.push({ rel: page.rel, text });
      } catch (e) {
        failure ??= e;
      }
    }
    if (done.length) {
      // 「主题介绍.md」那几行的状态跟着改
      await syncTopicIntroStatuses(root, done.map(({ rel }) => ({ title: titleOf(rel), status })))
        .catch(e => console.warn('[QuestionsPage] failed to sync topic intro status, skipped:', e));
      await refreshIndex().catch(() => {});
      const restore = done;
      const message = todo.length === 1
        ? i18n.t('topics:home.statusChangedOne', { title: truncateTitle(todo[0].title, 14), status: STATUS_LABEL[status] })
        : i18n.t('topics:home.statusChangedMany', { status: STATUS_LABEL[status] });
      toast(message, {
        action: {
          label: i18n.t('topics:undo'),
          onClick: () => {
            void (async () => {
              try {
                for (const { rel, text } of restore) {
                  await writeFile(root, rel, text);
                  await markUserEdit(root, rel, text).catch(() => { /* 归属记不上不影响写入 */ });
                }
                await syncTopicIntroStatuses(root, restore.map(({ rel, text }) => ({ title: titleOf(rel), status: parsePage(text).meta.status })))
                  .catch(() => { /* 简介行改不回不影响撤销 */ });
                await refreshIndex();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : i18n.t('topics:undoFailed'));
              }
            })();
          },
        },
      });
      if (todo.length === 1) flashCard(todo[0].rel);
    }
    if (failure) {
      const fallback = done.length ? i18n.t('topics:home.statusPartialFailed') : i18n.t('topics:home.statusFailed');
      toast.error(failure instanceof Error && !done.length ? failure.message : fallback);
    }
  }, [root, refreshIndex, flashCard]);

  const handleSetStatus = useCallback(
    (page: WikiPage, status: QuestionStatus) => handleSetStatusMany([page], status),
    [handleSetStatusMany],
  );

  // ── 删除：主题文件 + 归属它的文档（可一次删多个）。删之前把原文读下来，读全了才给撤销 ──
  const deleteTarget = useMemo(() => {
    if (!deleting.length) return null;
    // 单一归属：这批主题的资料全部回到「待整理」（没有主题的资料列表），文档只删页头归属它们的（正文里只是引用的不删不计）
    const outputs = new Set<string>();
    const materials = new Set<string>();
    for (const page of deleting) {
      for (const output of exclusiveTopicOutputs(index, page.rel)) outputs.add(output.rel);
      for (const id of topicMaterialBookIds(page, books)) materials.add(id);
    }
    return {
      titles: deleting.map(page => page.title),
      outputs: outputs.size,
      materials: materials.size,
      exclusive: exclusiveBookIdsForTopics(deleting, index, books).length,
    };
  }, [deleting, index, books]);

  const confirmDelete = useCallback(async () => {
    if (!root || !deleting.length || deleteBusy) return;
    const pages = deleting;
    // 每个主题连同它独占的文档一组，整体按 rel 去重
    const seen = new Set<string>();
    const plan = pages.map(page => ({
      page,
      // 新布局：主题是文件夹，删的是整个文件夹（里面的页都读下来给撤销；原文挪到待整理，见 removeFolderTopic）
      rels: (isFolderTopicRel(page.rel) ? folderTopicPageRels(index, page.rel) : [page.rel, ...exclusiveTopicOutputs(index, page.rel).map(output => output.rel)]).filter(rel => {
        if (seen.has(rel)) return false;
        seen.add(rel);
        return true;
      }),
    }));
    setDeleteBusy(true);
    let backups: Array<{ rel: string; text: string }> | null = [];
    try {
      for (const { rels } of plan) for (const rel of rels) backups.push({ rel, text: await readFile(root, rel) });
    } catch {
      backups = null;
    }
    const pinsBefore = useTopicPinsStore.getState().pins[root] ?? [];
    const pinSpots = pages
      .map(page => ({ rel: page.rel, at: pinsBefore.indexOf(page.rel) }))
      .filter(spot => spot.at !== -1)
      .sort((a, b) => a.at - b.at);
    const removed = new Set<string>();
    try {
      for (const { page, rels } of plan) {
        if (isFolderTopicRel(page.rel)) await removeFolderTopic(root, index, page.rel);
        else for (const rel of rels) await deleteFile(root, rel);
        useTopicPinsStore.getState().removeRel(root, page.rel);
        removed.add(page.rel);
      }
      const intros = await dropTopicIntros(root, pages.map(page => page.title)).catch(e => {
        console.warn('[QuestionsPage] failed to remove topic intro lines, skipped:', e);
        return [];
      });
      await refreshAll();
      setDeleting([]);
      clearSelection();
      const restore = backups;
      const message = pages.length === 1
        ? i18n.t('topics:home.deletedOne', { title: truncateTitle(pages[0].title, 14) })
        : i18n.t('topics:home.deletedMany', { count: pages.length });
      toast(message, restore ? {
        action: {
          label: i18n.t('topics:undo'),
          onClick: () => {
            void (async () => {
              try {
                for (const { rel, text } of restore) await restorePageBackup(root, rel, text);
                await restoreTopicIntros(root, intros).catch(() => { /* 简介插不回不影响恢复主题 */ });
                const store = useTopicPinsStore.getState();
                for (const { rel, at } of pinSpots) {
                  store.pin(root, rel);
                  store.move(root, rel, at);
                }
                await refreshAll();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : i18n.t('topics:home.restoreFailed'));
              }
            })();
          },
        },
      } : undefined);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : i18n.t('topics:home.deleteFailed'));
      await refreshAll().catch(() => {});
      // 已删掉的不再留在弹窗与选择里，重试只针对剩下的
      if (removed.size) {
        setDeleting(prev => prev.filter(page => !removed.has(page.rel)));
        setSelected(prev => prev.filter(rel => !removed.has(rel)));
      }
    } finally {
      setDeleteBusy(false);
    }
  }, [root, deleting, deleteBusy, index, refreshAll, clearSelection]);

  // ── 重命名（原地）──
  const validateRename = useCallback((page: WikiPage, title: string): string | null => {
    if (!title) return i18n.t('topics:errors.titleEmpty');
    if (!isValidTopicTitle(title)) return titleRuleMessage();
    if (index.byType.question.some(other => other.rel !== page.rel && other.title === title)) return i18n.t('topics:errors.topicNameTaken', { title });
    return null;
  }, [index]);

  const renamePage = useCallback(async (page: WikiPage, title: string): Promise<string | null> => {
    if (!root) return null;
    if (title === page.title) { setEditingRel(null); return null; }
    const invalid = validateRename(page, title);
    if (invalid) return invalid;
    try {
      // 固定列表等按 rel 记的状态由 renameTopic 收尾时统一改键（relocate.rekeyRelState）
      const next = await renameTopic(root, index, page.rel, title);
      setSelected(prev => (prev.includes(page.rel) ? prev.map(rel => (rel === page.rel ? next : rel)) : prev));
      await refreshAll();
      setEditingRel(null);
      flashCard(next);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : i18n.t('topics:inlineTitle.renameFailed');
    }
  }, [root, index, validateRename, refreshAll, flashCard]);

  // ── 旧分组迁移 ──
  const dismissBanner = useCallback(() => {
    setMark('dismissed');
    toast(i18n.t('topics:home.bannerDismissed'), { action: { label: i18n.t('topics:undo'), onClick: () => setMark(null) } });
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
      const migratedMessage = skipped
        ? i18n.t('topics:home.migratedWithSkipped', { count: createdRels.length, before: before.length, after, skipped })
        : i18n.t('topics:home.migrated', { count: createdRels.length, before: before.length, after });
      toast(migratedMessage, {
        action: {
          label: i18n.t('topics:undo'),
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
                toast.error(e instanceof Error ? e.message : i18n.t('topics:undoFailed'));
              }
            })();
          },
        },
      });
      // 新建的都是待研究：当前筛选看不到就切回「全部」
      // i18n-exception: 状态是落盘的 frontmatter 值
      if (!matchesStatuses(prefs.statuses, '未解答')) updateDisplay({ statuses: [] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : i18n.t('topics:home.migrateFailed'));
      await refreshAll().catch(() => {});
    }
  }, [root, groups, unclassified, index, books, setMark, refreshAll, prefs.statuses, updateDisplay]);

  // ── 布局 ──
  // 搜索同时搜主题名和资料（标题 / 来源域名）：资料没有跨主题的表了，搜到的资料就落在它所在的主题上
  const q = query.trim().toLowerCase();
  const visible = useMemo(() => entries
    .filter(entry => matchesStatuses(prefs.statuses, entry.page.status))
    .filter(entry => !q || entry.page.title.toLowerCase().includes(q) || entry.materials.some(book => matchesMaterialQuery(book, q)))
    .sort((a, b) => compareTopics(prefs.sort)(a.page, b.page)),
  [entries, q, prefs.statuses, prefs.sort]);

  const setStatuses = useCallback((statuses: QuestionStatus[]) => {
    updateDisplay({ statuses });
    setEditingRel(null);
    clearSelection();
  }, [updateDisplay, clearSelection]);

  const handlers = useMemo<TopicItemHandlers>(() => ({
    onOpen: page => onOpenPage(page.rel),
    onTogglePin: page => {
      if (!root) return;
      if (pinned.has(page.rel)) unpinTopic(root, page.rel);
      else pinTopic(root, page.rel, page.title);
    },
    onSetStatus: (page, next) => void handleSetStatus(page, next),
    onDelete: page => setDeleting([page]),
    editingRel,
    onStartRename: page => setEditingRel(page.rel),
    validateRename,
    onCommitRename: renamePage,
    onCancelRename: () => setEditingRel(null),
    selected: selectedSet,
    selecting,
    onSelect: selectTopic,
  }), [
    root, pinned, onOpenPage, handleSetStatus, editingRel, validateRename, renamePage,
    selectedSet, selecting, selectTopic,
  ]);

  // Esc 清空选择：有选中、没有弹窗 / 菜单开着、焦点不在输入框里才算
  const dialogOpen = creating !== null || deleting.length > 0 || migrateOpen;
  useEffect(() => {
    if (!selecting) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || dialogOpen) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) return;
      const active = document.activeElement;
      if (active instanceof HTMLElement && (active.matches('input, textarea, select') || active.isContentEditable)) return;
      clearSelection();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selecting, dialogOpen, clearSelection]);

  return (
    <div className="relative flex h-full min-h-0 flex-col bg-background">
      {/* 不放页名（侧栏「主题」已高亮），控件行比其它页低 8px，和红绿灯错开、上方整条留给拖窗 */}
      <div data-drag-region="deep" className="h-5.5 shrink-0" />
      <div ref={scrollRef} className={cn('min-h-0 flex-1 overflow-auto px-6', mapOn ? 'pb-6' : 'pb-[110px]')}>
        <section aria-label={t('home.title')}>
          {/* 地图视图：返回行和地图工具条算同一组，去掉区头下边距，留出来的约 10px 只是两行按钮各自的上下余量 */}
          <div data-drag-region="deep" className={cn(ZONE_HEAD, mapOn && 'mb-0')}>
            <h1 className="sr-only">{t('home.title')}</h1>
            {!mapOn && (
              <label className="flex h-7 w-[220px] items-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-muted-foreground">
                <Search aria-hidden="true" className="size-3" />
                <input
                  value={query}
                  onChange={event => { setQuery(event.target.value); setEditingRel(null); clearSelection(); }}
                  placeholder={t('home.search')}
                  aria-label={t('home.search')}
                  className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
                />
              </label>
            )}
            {!mapOn && <TopicsStatusFilter value={prefs.statuses} onChange={setStatuses} />}
            {!mapOn && <TopicsSortMenu sort={prefs.sort} onSetSort={sort => updateDisplay({ sort })} />}
            <TopicsMapToggle on={mapOn} onToggle={() => { setMapOn(on => !on); setEditingRel(null); clearSelection(); }} />
            <span className="flex-1" />
            {/* 只筛着一个状态时新建默认就是该状态；i18n-exception: 状态是落盘的 frontmatter 值 */}
            {!mapOn && <Button disabled={!root} onClick={() => setCreating(prefs.statuses.length === 1 ? prefs.statuses[0] : '未解答')} className="h-7 gap-1.5 px-3 text-xs">
              <Plus className="size-3" />{t('newTopic')}
            </Button>}
          </div>

          {!root ? (
            <WikiRootPrompt hint={t('home.rootHint')} />
          ) : mapOn ? (
            <TopicsMapPanel index={index} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />
          ) : (
            <>
              {showBanner && (
                <LegacyGroupsBanner onPick={() => setMigrateOpen(true)} onDismiss={dismissBanner} />
              )}
              <TopicsFolders
                entries={visible}
                searching={!!q}
                filtered={prefs.statuses.length > 0}
                pinned={pinned}
                handlers={handlers}
              />
            </>
          )}
        </section>
      </div>

      {root && !mapOn && (
        <TopicsSelectionBar
          open={selecting}
          onClear={clearSelection}
          onSetStatus={status => { clearSelection(); void handleSetStatusMany(selectedPages, status); }}
          onDelete={() => setDeleting(selectedPages)}
        />
      )}

      <NewTopicDialog
        open={creating !== null}
        // i18n-exception: 状态是落盘的 frontmatter 值
        initialStatus={creating ?? '未解答'}
        onOpenChange={open => { if (!open) setCreating(null); }}
        onCreate={createTopic}
      />
      <DeleteTopicDialog
        target={deleteTarget}
        busy={deleteBusy}
        onOpenChange={open => { if (!open) setDeleting([]); }}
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

/**
 * 主题首页的地图视图。关系图（useRelationMap）只在打开地图时才建：它挂上就要整库算一遍关系、再去服务批量读书目，
 * 读回来整页再渲染一次。放在主题首页本体里时，每次从侧栏切到「主题」都白算一遍，第二次渲染正好撞在进场动效中间，
 * 看着像「顿一下」（2026-12-10 用户验收 PR #841 时发现）。
 */
function TopicsMapPanel({ index, onOpenPage, onOpenBook }: {
  index: WikiIndex;
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
}) {
  const map = useRelationMap(index);
  const [mapContainer, setMapContainer] = useState<HTMLDivElement | null>(null);
  return (
    <div data-testid="topics-map" className="h-[calc(100vh-82px)] min-h-[420px] overflow-hidden">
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
          onOpenBook={id => onOpenBook(id)}
        />
      )}
    </div>
  );
}
