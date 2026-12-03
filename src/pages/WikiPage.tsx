/**
 * WikiPage — wiki 页面（wiki 区域 · 批 1，版面见批 2b，无模式编辑见编辑器批 3）
 *
 * 没有「编辑」按钮：页面打开就是可写的，点哪儿光标就落哪儿（Notion/飞书那种无模式编辑）。
 * 正文位置放的是常驻编辑器，外面那圈版面（页头、元信息、关系图、审查条）照旧由
 * WikiReadingView 出。另留一个「源码」逃生口切成纯 textarea，改的仍是同一份正文草稿。
 *
 * 读-改-存-审那一整套在 useWikiDocument 里（预览栏共用同一只钩子），这一层只多两件事：
 * 源码模式（预览栏不给这个开关）与全局 dirty（wikiStore 的 dirty 是单值，只由主栏管）。
 *
 * 主题页是主题工作区（主题书架合并 · 批 4）：头部（总结切换、状态、⋯）与左栏资料树的动作
 * 都在这里——改状态、增删资料要走打开中文档的写入链路（setStatus / setBookIds / setMaterials），
 * 否则会和自动保存打架；开关标签、切左栏借外壳给的 TopicWorkspace。
 * 资料树里在某份资料下自建概念 / 实体（批 7）也在这里：落盘 → 刷新 → 开标签（直接可写、光标进正文）
 * → 左栏切回资料并高亮新行 → toast 撤销。
 * 主题概览下方按文档数分两态（文档列表 / 空状态）由 WikiReadingView 出，这里只给「新建文档」入口。
 * 工作台文档的删除也在这里：确认框 → 作废欠着的保存 → 删文件 → 关标签 → 刷新；这篇文档的新建撤销 toast 还开着就一并关掉。
 * 文档改名的编排也在这里（标题框在 WikiDocCard）：按起名规则判断 → 卡片 flush → 作废欠着的保存 → 建新删旧并改写反链
 * → 标签换 rel → 刷新 → 关掉这篇的新建撤销 toast。新建文档与「⋯ → 重命名」开标签时带「聚焦标题」意图。
 * 存量主题的正文迁移也在这里（主题不再是文档 · 批 2）：打开一个还没迁过的主题就跑一次——作废欠着的保存
 * → 正文转成工作台里的一篇文档「研究笔记」、主题只留页头与资料 → 打开中文档换基线 → 恢复保存 → 刷新。
 * 有待审查改动（只读）时不迁，正文照老样子渲染。
 */

import { useCallback, useEffect, useMemo, useRef, useState, useImperativeHandle, type ComponentProps, type Ref } from 'react';
import { ChevronLeft, Code, Eye } from '@/components/ui/icons';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { buildNameIndex } from '@/services/wiki/pageView';
import { pageTypeOf } from '@/services/wiki/wikiIndex';
import { pageTitleOfRel } from '@/services/wiki/wikiLayout';
import { type QuestionStatus } from '@/services/wiki/frontmatter';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { moveTopicMaterials } from '@/services/wiki/topicMaterials';
import { deleteFile, readFile, writeFile } from '@/services/wiki/wikiService';
import { createTopicFile, isValidTopicTitle, titleRuleMessage } from '@/services/topics/createTopic';
import { planTopicOutput, writePlannedOutput } from '@/services/topics/createOutput';
import { movePageToTopic } from '@/services/topics/movePageToTopic';
import { relocate } from '@/services/wiki/relocate';
import { migrateTopicNote } from '@/services/topics/migrateTopicNote';
import { caseOnlyMessage, planOutputRename } from '@/services/topics/renameOutput';
import { deleteEntries, makeFolder, moveEntries, renameEntry, undoMoves, type FileEntry } from '@/services/topics/topicFileOps';
import { renameTopic } from '@/services/topics/renameTopic';
import { moveBooksToTopic, revertBooksTopics, setBooksTopics, type TopicBooksChange } from '@/services/topics/setBooksTopics';
import { importDestDir, moveBooksToFolder } from '@/services/sources/bookFolders';
import { renameBookFiles } from '@/services/sources/bookRename';
import { useTreeImportStore, type TreeImportSummary } from '@/stores/treeImportStore';
import { removeFolderTopic } from '@/services/topics/deleteTopic';
import { isWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';
import { useBookStore } from '@/stores/bookStore';
import { createAlbum } from '@/services/photoService';
import { pinTopic, unpinTopic, useTopicPinsStore } from '@/stores/topicPinsStore';
import { useWikiStore } from '@/stores/wikiStore';
import { settleRenamedPages, useWikiIndex, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { seedWikiDocument } from '@/components/wiki/useWikiDocument';
import { discardWikiWrites, resumeWikiWrites } from '@/components/wiki/useWikiAutoSave';
import { WikiEditor, type WikiEditorHandle } from '@/components/wiki/WikiEditor';
import { WikiReadingView } from '@/components/wiki/WikiReadingView';
import { useOpenPeekOrNavigate, type OpenBook } from '@/components/wiki/peekContext';
import { SAVE_LABEL, useWikiDocument } from '@/components/wiki/useWikiDocument';
import type { TopicWorkspace } from '@/components/wiki/topicWorkspace';
import type { OpenBookRequest } from '@/components/wiki/WikiPageShell';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { cn } from '@/lib/utils';
import { needsDragRegion } from '@/lib/platform';
import { bookIdOfTabRel, bookTabRel } from '@/components/wiki/DocCard';
import { TopicMaterialsTable } from '@/components/wiki/TopicMaterialsTable';
import { TopicHomeCards } from '@/components/wiki/TopicHomeCards';
import { useTopicDraftIndex } from '@/components/wiki/useTopicDraftIndex';
import { AddMaterialsDialog } from '@/components/topics/AddMaterialsDialog';
import { DeleteMaterialDialog } from '@/components/materials/DeleteMaterialDialog';
import { TopicWorkspaceHeader } from '@/components/topics/TopicWorkspaceHeader';
import { truncateTitle } from '@/components/topics/topicVisuals';
import { LoadingVeil } from '@/components/LoadingVeil';
import { addBookRef, refsOfBook } from '@/services/sources/bookRefs';
import { TopicFileTree } from '@/components/topics/TopicFileTree';
import { setTreeOrderLevel, useTopicTreeOrder } from '@/services/topics/topicTreeOrder';
import { buildTopicTree, findTreeNode, treeBaseName, treeParentOf, type TopicTreeNode, type TreeOptimisticOp } from '@/components/topics/topicTreeModel';
import { useAgentStore } from '@/stores/agentStore';
import { topicDescriptionDoc, topicDescriptionOf } from '@/services/topics/topicDescription';

/**
 * 编辑器外面这一薄层只为拿到「开预览栏」：节点在 WikiPage 里构造，却渲染在 WikiPageShell 的
 * 栏区子树里，context 只有站在那个位置才读得到。于是正文里的 `[[链接]]` 宽屏点开一栏（与
 * 只读态一致），窄屏（外壳不给 provider）照旧整页跳转。
 */
function EditorSlot({ onOpenPage, ...rest }: ComponentProps<typeof WikiEditor>) {
  const openLink = useOpenPeekOrNavigate(onOpenPage);
  return <WikiEditor {...rest} onOpenPage={openLink} />;
}

/** rel → 文件名（去目录与 .md） */
const fileTitleOf = pageTitleOfRel;

export interface WikiPageNavigation {
  flush: () => Promise<boolean>;
}

export function WikiPage({ navigationRef, rel, onBack, onOpenTopicsRoot, onOpenPage, onOpenBook, onRenamed, onImport, importEvent, onImportConsumed, openBookRequest, onOpenBookHandled }: {
  navigationRef?: Ref<WikiPageNavigation>;
  rel: string;
  onBack: () => void;
  onOpenTopicsRoot?: () => void;
  /** 正文里的 wiki 链接、元信息里的关联页都走它跳转 */
  onOpenPage: (rel: string) => void;
  /** 打开一份资料：页头「回原文」、关系图与概念 / 实体页尾的书籍 chip、主题资料「⋯」都走它。
   *  App 把它落到书所在主题的专注态（主题页自己的会带上 from = 本主题）；带 position 的（正文里的书角标）由阅读器接着跳到那一处 */
  onOpenBook: OpenBook;
  /** 主题在工作区里改了名：换到新路径 */
  onRenamed?: (rel: string) => void;
  /** 主题工作台左栏导入入口；普通 wiki 页不使用 */
  onImport?: (folderId: string | null) => void;
  /** 当前主题发起的导入结果；由文档自身安全合并进 book_ids */
  importEvent?: { id: number; root: string; rel: string; ids: string[]; folderId?: string | null };
  onImportConsumed?: (id: number) => void;
  /** 主题页：App 递来的「打开这本书并进专注态」（见 WikiPageShell 的 OpenBookRequest） */
  openBookRequest?: OpenBookRequest;
  onOpenBookHandled?: () => void;
}) {
  const { t } = useTranslation('page');
  const setDirty = useWikiStore(s => s.setDirty);
  const root = useWikiStore(s => s.root);
  const refreshTree = useWikiStore(s => s.refreshTree);
  const wikiTree = useWikiStore(s => s.tree);
  // 编辑器的 NodeView 要靠它认 `[[链接]]`：与阅读态同一份索引，两态判断口径一致
  const { index, refresh: refreshIndex } = useWikiIndex();
  const names = useMemo(() => buildNameIndex(index), [index]);

  const doc = useWikiDocument(rel);
  useImperativeHandle(navigationRef, () => ({ flush: doc.flush }), [doc.flush]);
  const { content, draft, setDraft, setBookIds, materials, setMaterials, flush, loading, error, editorKey, review, saveState } = doc;
  const page = index.byRel.get(rel);
  const books = useBookStore(state => state.books);
  const loadBooks = useBookStore(state => state.loadBooks);
  const pins = useTopicPinsStore(state => state.pins);
  // 应用默认从主题页启动，引用资料不能依赖用户先访问一次资料列表。
  useEffect(() => { void loadBooks().catch(() => toast.error(t('topic.booksLoadFailed'))); }, [loadBooks, t]);
  const displayIndex = useTopicDraftIndex(index, rel,
    page?.type === 'question' && !loading && !error ? doc.fullText : null);
  const displayPage = displayIndex.byRel.get(rel);
  const topicBookIds = useMemo(() => displayPage?.bookIds ?? [], [displayPage?.bookIds]);
  /** 刚导入 / 刚新建的原文：首页分类卡那一行闪一下、照片集播一次落进文件夹的动效，2 秒后摘掉 */
  const [freshIds, setFreshIds] = useState<Set<string>>(() => new Set());
  /** 还在后台落盘的改名：文件树先显示新名字（失败就退回去），标签与索引跟上后摘掉 */
  const [treeRenames, setTreeRenames] = useState<Array<Extract<TreeOptimisticOp, { kind: 'rename' }>>>([]);
  /** 新建页面先挂进文件树的那一行（磁盘和树重列在后台，好了就摘掉） */
  const [treeAdds, setTreeAdds] = useState<Array<Extract<TreeOptimisticOp, { kind: 'add' }>>>([]);
  const treePendingOps = useMemo<TreeOptimisticOp[]>(() => [...treeRenames, ...treeAdds], [treeRenames, treeAdds]);
  const freshTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = freshTimers.current;
    return () => { timers.forEach(clearTimeout); timers.clear(); };
  }, []);
  const flashFresh = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setFreshIds(prev => new Set([...prev, ...ids]));
    const timer = setTimeout(() => {
      freshTimers.current.delete(timer);
      setFreshIds(prev => {
        const next = new Set(prev);
        ids.forEach(id => next.delete(id));
        return next;
      });
    }, 2000);
    freshTimers.current.add(timer);
  }, []);
  const [source, setSource] = useState(false);
  const [adding, setAdding] = useState(false);
  /** 地图列表里要删的原文（删原文不可撤销，走确认框）；确认后本主题这边走文档链路摘掉 */
  const [deletingBookId, setDeletingBookId] = useState<string | null>(null);
  const deleteBookWorkspace = useRef<TopicWorkspace | null>(null);
  /** 已经试过迁移的主题（root + rel）：迁失败不在本次会话里反复重试，下次打开再迁 */
  const migratedTopics = useRef(new Set<string>());
  const editorRef = useRef<WikiEditorHandle>(null);
  const consumedImportIds = useRef(new Set<number>());
  /** 外壳最近一次交出来的工作区能力：弹窗确认时要用它切左栏 */
  const workspaceRef = useRef<TopicWorkspace | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  /**
   * 新布局（主题即文件夹）：归属是原文文件所在的文件夹，页头不写 book_ids——多出来的挪进本主题文件夹、
   * 少掉的挪去待整理（setBooksTopics 经 relocate），一次挪完再挪下一批，免得两批挪同一个文件撞车。
   */
  const folderMoves = useRef<Promise<unknown>>(Promise.resolve());
  const changeTopicBooks = useCallback((bookIds: string[]) => {
    const next = [...new Set(bookIds)];
    if (root && isWikiLayoutV2(root)) {
      const current = latest.current.topicBookIds;
      const added = next.filter(id => !current.includes(id));
      const removed = current.filter(id => !next.includes(id));
      folderMoves.current = folderMoves.current.then(async () => {
        if (added.length > 0) await moveBooksToTopic(root, added, rel);
        if (removed.length > 0) await setBooksTopics(root, removed, [], [rel]);
      }).catch(e => toast.error(e instanceof Error && e.message ? e.message : t('topic.moveOutFailed')));
      return;
    }
    setBookIds(next);
  }, [rel, root, setBookIds, t]);
  // 撤销 toast 的回调可能在几秒后才触发：拿最新的草稿与写入口，免得用旧页头盖掉中间的改动
  const pageAlive = useRef(true);
  useEffect(() => {
    pageAlive.current = true;
    return () => { pageAlive.current = false; };
  }, [rel]);
  const latest = useRef({ doc, topicBookIds, materials, changeTopicBooks });
  latest.current = { doc, topicBookIds, materials, changeTopicBooks };

  useEffect(() => {
    if (page?.type !== 'question' || loading || !!error || !root || importEvent?.root !== root || !importEvent || importEvent.rel !== rel || consumedImportIds.current.has(importEvent.id)) return;
    consumedImportIds.current.add(importEvent.id);
    if (isWikiLayoutV2(root)) {
      // 新布局：导入时已经落进本主题文件夹（App 按主题算好目标文件夹交给导入弹窗），这里只补挪没落进来的
      changeTopicBooks([...topicBookIds, ...importEvent.ids]);
      flashFresh(importEvent.ids);
      onImportConsumed?.(importEvent.id);
      return;
    }
    changeTopicBooks([...topicBookIds, ...importEvent.ids]);
    flashFresh(importEvent.ids);
    // 单一归属：导入撞上书库里已有、且已在别的主题里的书，从原主题摘掉
    const bookTopics = buildBookTopicIndex(index);
    const otherRels = [...new Set(importEvent.ids.flatMap(id => (bookTopics.get(id) ?? []).filter(topicRel => topicRel !== rel)))];
    if (otherRels.length > 0) {
      void setBooksTopics(root, importEvent.ids, [], otherRels)
        .catch(e => toast.error(e instanceof Error ? e.message : t('topic.moveOutFailed')));
    }
    if (importEvent.folderId) {
      const destination = materials.folders.some(folder => folder.id === importEvent.folderId) ? importEvent.folderId : null;
      setMaterials(moveTopicMaterials(materials, importEvent.ids.map(id => `book:${id}`), destination));
    }
    onImportConsumed?.(importEvent.id);
  }, [changeTopicBooks, error, flashFresh, importEvent, index, loading, materials, onImportConsumed, page?.type, rel, root, setMaterials, t, topicBookIds]);

  // 存量主题打开就迁：正文（研究笔记）转成工作台里的一篇文档，主题只留页头与资料。
  useEffect(() => {
    if (!root || page?.type !== 'question' || loading || !!error) return;
    if (!displayPage || displayPage.noResearchNote) return;
    const key = `${root}\0${rel}`;
    if (migratedTopics.current.has(key)) return;
    migratedTopics.current.add(key);
    const title = displayPage.title;
    void (async () => {
      try {
        const taken = [...index.byRel.keys(), ...(useWikiStore.getState().tree ?? []).map(entry => entry.relPath)];
        // 作废欠着的保存（在路上的写完），迁完再恢复这一页的保存：文件还在，之后改状态、加资料照常存
        await discardWikiWrites(root, rel);
        let migration;
        try {
          migration = await migrateTopicNote(root, rel, title, taken);
          if (migration && mounted.current) latest.current.doc.adoptSavedContent(migration.topic);
        } finally {
          resumeWikiWrites(root, rel);
        }
        if (!migration) return;
        await refreshTree?.();
        await refreshIndex?.();
        if (migration.outputRel) toast(t('topic.noteMigrated', { title: truncateTitle(fileTitleOf(migration.outputRel), 16) }));
      } catch (e) {
        toast.error(e instanceof Error && e.message ? e.message : t('topic.noteMigrateFailed'));
      }
    })();
  }, [displayPage, error, index, loading, page?.type, refreshIndex, refreshTree, rel, root, t]);

  // 只有真的存失败了才算「有未保存的修改」——那时才该拦导航。
  // 正常情况改动最多在盘外待 800ms，外壳不必为此弹确认。
  useEffect(() => {
    setDirty(saveState === 'error');
    return () => setDirty(false);
  }, [saveState, setDirty]);

  // 换文件 = 回到所见即所得：源码是逃生口，不该跟着人带到下一页
  useEffect(() => { setSource(false); }, [rel]);

  // 两种编辑模式共用同一份正文草稿，来回切带着还没落盘的改动
  const { rebuildEditor } = doc;
  const toggleSource = useCallback(() => {
    setSource(prev => {
      if (prev) rebuildEditor();
      return !prev;
    });
  }, [rebuildEditor]);

  /** 离开当前页的动作先把正文存掉；存失败就留下并提示 */
  const afterFlush = (go: () => void, failure: string) => {
    void flush().then(ok => {
      if (!mounted.current || !root || useWikiStore.getState().root !== root) return;
      if (ok) go();
      else toast.error(failure);
    });
  };

  // 正文里的书链接：位置原样带走——主题工作区里由外壳开成原文标签（见 WikiPageShell），
  // 独立打开的 wiki 页没有标签区，交给整屏阅读器跳（App 写进阅读那一屏的 locate）。
  // 主题页还要把自己当作阅读屏的来处报上去：面包屑第二段写这个主题、返回也落回这一页。
  const openReferencedBook: OpenBook = (bookId, opts) => afterFlush(
    () => onOpenBook(bookId, pageTypeOf(rel) === 'question' ? { ...opts, from: { topic: rel } } : opts),
    t('topic.saveFailedBeforeRead'),
  );

  // ── 主题工作区动作 ──

  const refreshAll = async () => {
    await refreshTree?.();
    await refreshIndex?.();
  };

  const changeStatus = (status: QuestionStatus) => {
    if (!displayPage) return;
    const previous = (displayPage.status ?? '未解答') as QuestionStatus; // i18n-exception: 页头 status 的落盘值
    if (status === previous) return;
    doc.setStatus(status);
    toast(t('topic.statusChanged', { title: truncateTitle(displayPage.title, 14), status: STATUS_LABEL[status] }), {
      action: { label: t('undo'), onClick: () => latest.current.doc.setStatus(previous) },
    });
  };

  const pinned = !!root && (pins[root] ?? []).includes(rel);
  const togglePin = () => {
    if (!root || !displayPage) return;
    if (pinned) unpinTopic(root, rel);
    else pinTopic(root, rel, displayPage.title);
  };

  const addBooks = (bookIds: string[], message?: string) => {
    const before = latest.current.topicBookIds;
    const added = bookIds.filter(id => !before.includes(id));
    setAdding(false);
    if (added.length === 0) return;
    if (root && isWikiLayoutV2(root)) {
      // 新布局：放进本主题 = 把原文文件挪进主题文件夹（从哪儿来都一样），撤销挪回原处
      const bookTopics = buildBookTopicIndex(displayIndex);
      const fromOther = added.some(id => (bookTopics.get(id) ?? []).some(topicRel => topicRel !== rel));
      const moving = moveBooksToTopic(root, added, rel).catch(e => {
        toast.error(e instanceof Error && e.message ? e.message : t('topic.moveOutFailed'));
        return [] as TopicBooksChange[];
      });
      toast(message ?? (fromOther ? t('topic.booksAddedMoved', { count: added.length }) : t('topic.booksAdded', { count: added.length })), {
        action: {
          label: t('undo'),
          onClick: () => {
            void moving
              .then(changes => (changes.length > 0 ? revertBooksTopics(root, changes) : undefined))
              .catch(e => toast.error(e instanceof Error ? e.message : t('topic.undoFailed')));
          },
        },
      });
      return;
    }
    changeTopicBooks([...before, ...added]);
    // 单一归属：已在其他主题的资料从原主题摘掉（本主题这边走打开中文档的写入链路）
    const bookTopics = buildBookTopicIndex(displayIndex);
    const otherRels = [...new Set(added.flatMap(id => (bookTopics.get(id) ?? []).filter(topicRel => topicRel !== rel)))];
    const moving: Promise<TopicBooksChange[]> = root && otherRels.length > 0
      ? setBooksTopics(root, added, [], otherRels).catch(e => {
        toast.error(e instanceof Error ? e.message : t('topic.moveOutFailed'));
        return [];
      })
      : Promise.resolve([]);
    toast(message ?? (otherRels.length > 0 ? t('topic.booksAddedMoved', { count: added.length }) : t('topic.booksAdded', { count: added.length })), {
      action: {
        label: t('undo'),
        onClick: () => {
          const current = latest.current;
          current.changeTopicBooks(current.topicBookIds.filter(id => !added.includes(id)));
          void moving
            .then(changes => (root && changes.length > 0 ? revertBooksTopics(root, changes) : undefined))
            .catch(e => toast.error(e instanceof Error ? e.message : t('topic.undoFailed')));
        },
      },
    });
  };

  /** 「《标题》」：撤销提示里点名用；概念 / 实体用「」 */
  const quoted = (title: string, kind: 'book' | 'page' | 'knowledge' = 'page') =>
    kind === 'knowledge'
      ? t('topic.quoteKnowledge', { title: truncateTitle(title, 16) })
      // i18n-exception: 去掉标题自带的书名号（匹配用户内容）
      : t('topic.quoteTitle', { title: truncateTitle(title.replace(/^《|》$/g, ''), 16) });
  /** 移到别的主题后的提示：新建了目标主题就点名新主题，否则点名目标 */
  const movedMessage = (item: string, targetTitle: string, created?: string) => (created
    ? t('topic.movedToNewTopic', { topic: truncateTitle(created, 12), item })
    : t('topic.movedTo', { item, topic: truncateTitle(targetTitle, 12) }));
  const bookTitle = (bookId: string) => books.find(book => book.id === bookId)?.title ?? t('topic.sourceFallback');

  /**
   * 把一份资料从本主题摘掉（走打开中文档的写入链路，连同资料文件夹位置），关掉它相关的标签。
   * 返回「放回去」：撤销时用。
   */
  const detachBook = (bookId: string, workspace: TopicWorkspace) => {
    if (root && isWikiLayoutV2(root)) {
      // 新布局：移出 = 原文文件挪去待整理；放回去 = 挪回原处
      const moving = setBooksTopics(root, [bookId], [], [rel]).catch(e => {
        toast.error(e instanceof Error && e.message ? e.message : t('topic.moveOutFailed'));
        return [] as TopicBooksChange[];
      });
      workspace.closeTabs(tabRel => tabRel === `book:${bookId}`);
      return () => {
        void moving
          .then(changes => (changes.length > 0 ? revertBooksTopics(root, changes) : undefined))
          .catch(e => toast.error(e instanceof Error ? e.message : t('topic.undoFailed')));
      };
    }
    const { topicBookIds: currentIds, materials: currentMaterials } = latest.current;
    const key = `book:${bookId}`;
    const hadPlacement = Object.prototype.hasOwnProperty.call(currentMaterials.placements, key);
    const placement = currentMaterials.placements[key] ?? null;
    changeTopicBooks(currentIds.filter(id => id !== bookId));
    if (hadPlacement) {
      const placements = { ...currentMaterials.placements };
      delete placements[key];
      setMaterials({ ...currentMaterials, placements });
    }
    // 这份资料的原文标签一并关掉
    workspace.closeTabs(tabRel => tabRel === key);
    return () => {
      const current = latest.current;
      current.changeTopicBooks([...current.topicBookIds, bookId]);
      if (hadPlacement) {
        const folderId = placement && current.materials.folders.some(folder => folder.id === placement) ? placement : null;
        current.doc.setMaterials({ ...current.materials, placements: { ...current.materials.placements, [key]: folderId } });
      }
    };
  };

  /** 原文移到别的主题：本主题这边走文档链路摘掉，目标主题定点写盘；撤销两边都还原 */
  const moveBook = (bookId: string, targetRel: string, workspace: TopicWorkspace, created?: string) => {
    const targetTitle = created ?? displayIndex.byRel.get(targetRel)?.title;
    if (!root || !displayPage || !targetTitle) return;
    // 新布局：一次挪进目标主题文件夹就够了（不先挪去待整理），撤销挪回原处
    const folder = isWikiLayoutV2(root);
    if (folder) workspace.closeTabs(tabRel => tabRel === `book:${bookId}`);
    const restore = folder ? () => {} : detachBook(bookId, workspace);
    const moving: Promise<TopicBooksChange[]> = setBooksTopics(root, [bookId], [targetRel], []).catch(e => {
      toast.error(e instanceof Error && e.message ? e.message : t('topic.moveIntoTargetFailed'));
      return [];
    });
    toast(movedMessage(quoted(bookTitle(bookId), 'book'), targetTitle, created), {
      action: {
        label: t('undo'),
        onClick: () => {
          restore();
          void moving
            .then(changes => (changes.length > 0 ? revertBooksTopics(root, changes) : undefined))
            .then(() => (created ? dropCreatedTopic(targetRel) : undefined))
            .catch(e => toast.error(e instanceof Error && e.message ? e.message : t('topic.undoFailed')));
        },
      },
    });
  };

  /** 首页「新建照片集」：落库 → 放进书库 → 挂进本主题（走打开中文档的写入链路）；返回新照片集 id 让卡片进入改名态 */
  const createPhotoAlbum = async (): Promise<string | null> => {
    try {
      // 新布局：照片集文件夹直接建在本主题文件夹里
      const book = await createAlbum({ title: t('folders.untitled', { ns: 'photos' }), destDir: root && isWikiLayoutV2(root) ? importDestDir(rel) : undefined });
      useBookStore.getState().addImportedBook(book);
      const current = latest.current;
      current.changeTopicBooks([...current.topicBookIds, book.id]);
      flashFresh([book.id]);
      return book.id;
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : t('folders.createFailed', { ns: 'photos' }));
      return null;
    }
  };

  /** 照片集卡上原地改名 */
  const renamePhotoAlbum = async (bookId: string, title: string) => {
    try {
      // 落库 + 改书库里的那一行（bookService.updateBookMeta 加 patch）
      await useBookStore.getState().updateBookMeta(bookId, { title });
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : t('folders.renameFailed', { ns: 'photos' }));
    }
  };

  /** 撤销「新建主题并移过去」时把那个新主题删掉（连同侧栏固定） */
  const dropCreatedTopic = async (topicRel: string) => {
    if (!root) return;
    // 新布局删的是整个主题文件夹（原文已经挪回去了）
    if (isWikiLayoutV2(root)) await removeFolderTopic(root, useWikiIndexStore.getState().index, topicRel);
    else await deleteFile(root, topicRel);
    useTopicPinsStore.getState().removeRel(root, topicRel);
    await refreshAll();
  };

  /** 「移到其他主题…」里输入新名字回车：新建主题（同名已存在就直接用它），再把原文 / 总结移过去 */
  const createTopicMove = async (topicTitle: string, item: { bookId: string } | { rel: string }, workspace: TopicWorkspace) => {
    if (!root) return;
    const title = topicTitle.trim();
    if (!isValidTopicTitle(title)) {
      toast.error(titleRuleMessage());
      return;
    }
    const existing = displayIndex.byType.question.find(page => page.title === title);
    let targetRel = existing?.rel;
    try {
      if (!targetRel) {
        targetRel = await createTopicFile(root, title, '未解答'); // i18n-exception: 页头 status 的落盘值
        await refreshAll();
      }
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : t('topic.createTopicFailed'));
      return;
    }
    const created = existing ? undefined : title;
    if ('bookId' in item) moveBook(item.bookId, targetRel, workspace, created);
    else await movePage(item.rel, targetRel, workspace, created);
  };

  /**
   * 页面要被改写 / 删掉前：关掉它的标签，等卸载保存起跑、在路上的写完，再作废之后的保存。
   * 关标签后让一拍，卸载保存才来得及发出去——直接作废会把还没落盘的编辑丢掉。
   */
  const settlePage = async (pageRel: string, workspace: TopicWorkspace) => {
    if (!root) return;
    workspace.closeRel(pageRel);
    await new Promise(resolve => setTimeout(resolve, 0));
    await discardWikiWrites(root, pageRel);
  };

  /** 总结移到别的主题：定点改页头归属；撤销写回原文 */
  const movePage = async (pageRel: string, targetRel: string, workspace: TopicWorkspace, created?: string) => {
    const targetTitle = created ?? displayIndex.byRel.get(targetRel)?.title;
    const title = displayIndex.byRel.get(pageRel)?.title ?? fileTitleOf(pageRel);
    if (!root || !targetTitle) return;
    try {
      await settlePage(pageRel, workspace);
      const before = await readFile(root, pageRel);
      // 新布局：换主题 = 把文件挪进目标主题文件夹（movePageToTopic 经 relocate）；老布局定点改页头
      const movedTo = await movePageToTopic(root, displayIndex, pageRel, targetTitle);
      resumeWikiWrites(root, pageRel);
      await refreshAll();
      toast(movedMessage(quoted(title), targetTitle, created), {
        action: {
          label: t('undo'),
          onClick: () => void (async () => {
            try {
              if (movedTo !== pageRel) await relocate(root, [{ from: movedTo, to: pageRel }]);
              else await writeFile(root, pageRel, before);
              if (created) await dropCreatedTopic(targetRel);
              await refreshAll();
            } catch (e) {
              toast.error(e instanceof Error && e.message ? e.message : t('topic.undoFailedRetry'));
            }
          })(),
        },
      });
    } catch (e) {
      resumeWikiWrites(root, pageRel);
      toast.error(e instanceof Error && e.message ? e.message : t('topic.moveFailed'));
    }
  };

  /** 删本主题的一篇总结 / 概念 / 实体：不弹确认，删前存一份原文，撤销写回；别处的引用断开几处写在提示里 */
  const deletePage = async (pageRel: string, workspace: TopicWorkspace) => {
    const page = displayIndex.byRel.get(pageRel);
    if (!root || !page) return;
    const name = quoted(page.title, page.type === 'concept' || page.type === 'entity' ? 'knowledge' : 'page');
    try {
      await settlePage(pageRel, workspace);
      const [result] = await deleteEntries(root, displayIndex, [{ kind: 'page', rel: pageRel }], {}, { books });
      if (result.status !== 'deleted') throw new Error(result.reason);
      const before = result.content ?? '';
      const refs = result.danglingFrom?.length ?? 0;
      await refreshAll();
      toast(refs > 0 ? t('topic.deletedWithRefs', { name, count: refs }) : t('topic.deleted', { name }), {
        action: {
          label: t('undo'),
          onClick: () => void (async () => {
            try {
              await writeFile(root, pageRel, before);
              resumeWikiWrites(root, pageRel);
              await refreshAll();
            } catch (e) {
              toast.error(e instanceof Error && e.message ? e.message : t('topic.undoFailedRetry'));
            }
          })(),
        },
      });
    } catch (e) {
      resumeWikiWrites(root, pageRel);
      toast.error(e instanceof Error && e.message ? e.message : t('topic.deleteFailed'));
      if (mounted.current) await refreshAll().catch(() => {});
    }
  };

  /**
   * 新建页面：先改界面、后台落盘。名字和内容当场算好（不碰磁盘）→ 同一帧里文件树挂上这一行、索引记上这一页、
   * 标签打开、正文直接用已知的空内容 → 再写文件（git 提交在后台排队）→ 最后在后台重列树对账，摘掉先挂的那一行。
   * 不弹「已新建」提示：结果就在眼前。onPlanned 报出 rel，文件树据此让这一行淡入、下面的行顺势滑开。
   * 索引还没建好（拿不到这一页）时退回老路：落盘、对账之后再开标签。写文件失败（名字被外面占了）就撤回界面并报错。
   */
  const createOutput = async (workspace: TopicWorkspace, dirRel?: string, onPlanned?: (rel: string) => void): Promise<string | null> => {
    if (!root || !displayPage) return null;
    const taken = [...index.byRel.keys(), ...(useWikiStore.getState().tree ?? []).map(entry => entry.relPath)];
    const plan = planTopicOutput(root, displayPage.title, taken, dirRel ? { dirRel } : undefined);
    const outputRel = plan.rel;
    const add: Extract<TreeOptimisticOp, { kind: 'add' }> = {
      kind: 'add',
      node: { kind: 'page', rel: outputRel, name: treeBaseName(outputRel).replace(/\.md$/, ''), pageType: 'output' },
    };
    onPlanned?.(outputRel);
    setTreeAdds(prev => [...prev, add]);
    const dropAdd = () => setTreeAdds(prev => prev.filter(item => item !== add));
    useWikiIndexStore.getState().applyDraft(outputRel, plan.content);
    const indexed = useWikiIndexStore.getState().index.byRel.has(outputRel);
    if (indexed) {
      seedWikiDocument(root, outputRel, plan.content);
      workspace.openPeek(outputRel, { focusTitle: true });
    }
    try {
      await writePlannedOutput(root, plan);
    } catch (e) {
      dropAdd();
      workspace.closeTabs(tabRel => tabRel === outputRel);
      toast.error(e instanceof Error ? e.message : t('topic.createSummaryFailed'));
      await refreshAll().catch(() => {});
      return null;
    }
    if (!indexed) {
      await settleRenamedPages(root, [], [{ rel: outputRel, text: plan.content }]).catch(() => {});
      dropAdd();
      if (!mounted.current) return null;
      workspace.openPeek(outputRel, { focusTitle: true });
      return outputRel;
    }
    void settleRenamedPages(root, [], [{ rel: outputRel, text: plan.content }]).catch(() => {}).finally(dropAdd);
    return outputRel;
  };

  /**
   * 文档标题框提交：清洗 → 没变 / 清空取「未命名页面」→ 只改大小写不支持 → 查重；
   * 能改就 flush → 作废欠着的保存 → 建新删旧并改写反链 → 标签换 rel → 刷新 → 关掉新建撤销 toast。成功不弹 toast。
   */
  // ── 主题即文件夹：左栏文件树 ──

  const folderLayout = !!root && isWikiLayoutV2(root);
  const topicDir = folderLayout && displayPage?.type === 'question' ? treeParentOf(rel) : '';
  const treeOrder = useTopicTreeOrder(root, topicDir);
  const treeNodes = useMemo(
    () => (topicDir ? buildTopicTree(topicDir, wikiTree, displayIndex, books, treeOrder) : []),
    [topicDir, wikiTree, displayIndex, books, treeOrder],
  );
  /** 左栏一行 → 文件操作的一项 */
  const fileEntryOf = (node: TopicTreeNode): FileEntry => (node.kind === 'book'
    ? { kind: node.reference ? 'alias' : 'book', rel: node.rel, bookId: node.bookId }
    : { kind: node.kind, rel: node.rel });

  const treeMove = async (nodes: TopicTreeNode[], targetDir: string, workspace: TopicWorkspace): Promise<string[] | null> => {
    if (!root) return null;
    const targetName = targetDir === topicDir ? t('tree.topicRoot', { ns: 'topics' }) : treeBaseName(targetDir);
    try {
      const { results, undo } = await moveEntries(root, displayIndex, nodes.map(fileEntryOf), targetDir, { books });
      const failed = results.find(result => result.status === 'failed');
      if (failed) toast.error(failed.reason ?? '');
      const renames = nodes.flatMap((node, i) => {
        const result = results[i];
        const to = result.to ?? node.rel;
        return result.status === 'moved' && to !== node.rel ? [{ node, to }] : [];
      });
      for (const { node, to } of renames) if (node.kind === 'page') workspace.renameRel(node.rel, to);
      // 挪动时已经刷新过；只有摘替身这种没走挪动的才要自己刷
      if (!results.some(result => result.status === 'moved')) await refreshAll();
      if (renames.length === 0) return null;
      toast(t('tree.moved', { ns: 'topics', name: targetName }), {
        action: {
          label: t('undo'),
          onClick: () => void undoMoves(root, undo).then(() => {
            for (const { node, to } of renames) if (node.kind === 'page') workspace.renameRel(to, node.rel);
            return refreshAll();
          }),
        },
      });
      return renames.map(item => item.to);
    } catch (e) {
      toast.error(String(e instanceof Error ? e.message : e));
      return null;
    }
  };

  /**
   * 资料改名：各主题显示的都是书库里同一个标题，先改内存（所有主题立刻是新名字）再落库；
   * 磁盘上的文件名、摘录页、各主题的替身在后台排队跟上，只对改到的几个文件，不整库重读
   */
  const renameBook = async (bookId: string, input: string) => {
    const book = useBookStore.getState().books.find(item => item.id === bookId);
    const title = input.trim();
    if (!book || !title || title === book.title) return;
    const store = useBookStore.getState();
    store.patchBook(bookId, { title });
    try {
      await store.updateBookMeta(bookId, { title });
    } catch (e) {
      store.patchBook(bookId, { title: book.title });
      toast.error(t('topic.renameFailed', { error: e instanceof Error && e.message ? e.message : t('topic.tryAgain') }));
      return;
    }
    if (root) void renameBookFiles(root, bookId).catch(e => console.warn('[WikiPage] book file rename skipped:', e));
  };

  const treeRename = async (node: TopicTreeNode, name: string) => {
    if (!root) return;
    if (node.kind === 'book') { await renameBook(node.bookId, name); return; }
    // 出错的提示 renameOutputTitle 自己弹；成功返回的是新 rel，不是错误
    if (node.kind === 'page' && node.pageType === 'output') {
      await renameOutputTitle(node.rel, name, async () => true);
      return;
    }
    if (node.kind !== 'folder') return;
    const trimmed = name.trim();
    const settle = trimmed && trimmed !== node.name
      ? addTreeRename({ kind: 'rename', from: node.rel, to: `${treeParentOf(node.rel)}/${trimmed}`, name: trimmed, node })
      : () => {};
    try {
      // 收尾的重列树、重建索引 relocate 已经做了，这里不再来一遍
      await renameEntry(root, displayIndex, { kind: 'folder', rel: node.rel }, name, {}, { books });
    } catch (e) {
      toast.error(String(e instanceof Error ? e.message : e));
    } finally {
      settle();
    }
  };

  /**
   * 在主题里删一份资料：其他主题还在用的只拿掉本主题这一行（替身可撤销），没人用了才弹删除确认、真删。
   */
  const requestDeleteBook = async (bookId: string, workspace: TopicWorkspace) => {
    const book = books.find(item => item.id === bookId);
    const openConfirm = () => { deleteBookWorkspace.current = workspace; setDeletingBookId(bookId); };
    if (!root || !topicDir || !book) { openConfirm(); return; }
    try {
      const localRef = refsOfBook(displayIndex, bookId).find(ref => ref.startsWith(`${topicDir}/`));
      const entryRel = book.relPath?.startsWith(`${topicDir}/`) ? book.relPath : localRef;
      if (!entryRel) { openConfirm(); return; }
      const [result] = await deleteEntries(root, displayIndex, [{ kind: 'book', rel: entryRel, bookId }], { deleteUnusedBooks: false }, { books });
      if (result.status === 'needs_confirm') { openConfirm(); return; }
      if (result.status === 'failed') { toast.error(result.reason ?? ''); return; }
      workspace.closeTabs(tabRel => tabRel === bookTabRel(bookId));
      await refreshAll();
      // 文件交给了别的主题：说清交给了谁；撤销把文件挪回原处，那个主题照旧留一个替身
      if (result.status === 'handed_over' && result.movedTo && book.relPath) {
        const heirDir = result.movedTo;
        const homeDir = treeParentOf(book.relPath);
        toast(t('tree.handedOver', { ns: 'topics', name: book.title, topic: heirDir.split('/')[0] }), {
          action: {
            label: t('undo'),
            onClick: () => void moveBooksToFolder(root, [bookId], homeDir)
              .then(() => addBookRef(root, book, heirDir))
              .then(refreshAll)
              .catch(e => toast.error(String(e instanceof Error ? e.message : e))),
          },
        });
        return;
      }
      const destDir = localRef ? treeParentOf(localRef) : null;
      toast(t('tree.removedFromTopic', { ns: 'topics', name: book.title }), destDir ? {
        action: {
          label: t('undo'),
          onClick: () => void addBookRef(root, book, destDir).then(refreshAll),
        },
      } : undefined);
    } catch (e) {
      toast.error(String(e instanceof Error ? e.message : e));
    }
  };

  const treeDelete = async (node: TopicTreeNode, workspace: TopicWorkspace) => {
    if (!root) return;
    if (node.kind === 'page') { await deletePage(node.rel, workspace); return; }
    if (node.kind === 'book') { await requestDeleteBook(node.bookId, workspace); return; }
    try {
      const [result] = await deleteEntries(root, displayIndex, [{ kind: 'folder', rel: node.rel }], {}, { books });
      if (result.status === 'not_empty') { toast(t('tree.folderNotEmpty', { ns: 'topics' })); return; }
      if (result.status === 'failed') { toast.error(result.reason ?? ''); return; }
      await refreshAll();
    } catch (e) {
      toast.error(String(e instanceof Error ? e.message : e));
    }
  };

  /** 多选删除：用户已在确认框里同意；先收掉打开着的标签和欠着的保存，文件夹连里面一起删 */
  const treeDeleteMany = async (nodes: TopicTreeNode[], workspace: TopicWorkspace): Promise<boolean> => {
    if (!root) return false;
    try {
      const pages: string[] = [];
      const bookIds = new Set<string>();
      const collect = (node: TopicTreeNode) => {
        if (node.kind === 'page') pages.push(node.rel);
        else if (node.kind === 'book') bookIds.add(node.bookId);
        else node.children.forEach(collect);
      };
      nodes.forEach(collect);
      for (const pageRel of pages) await settlePage(pageRel, workspace);
      workspace.closeTabs(tabRel => bookIds.has(bookIdOfTabRel(tabRel) ?? ''));
      const results = await deleteEntries(root, displayIndex, nodes.map(fileEntryOf), { withContents: true }, { books });
      await refreshAll();
      const failed = results.filter(result => result.status === 'failed' || result.status === 'not_empty');
      if (failed.length > 0) toast.error(t('tree.deleteManyFailed', { ns: 'topics', n: failed.length }));
      return failed.length === 0;
    } catch (e) {
      toast.error(String(e instanceof Error ? e.message : e));
      return false;
    }
  };

  /** 拖入导入整批结束：合成一条提示。人已经离开这个主题时不出「打开」 */
  const announceTreeImport = ({ imported, failed, outcome, emptyFolders }: TreeImportSummary, workspace: TopicWorkspace, dir: string) => {
    const where = dir === topicDir ? displayPage?.title ?? '' : treeBaseName(dir);
    for (const name of emptyFolders) toast(t('tree.importEmptyFolder', { ns: 'topics', name }));
    for (const name of outcome.same) toast(t('tree.importSame', { ns: 'topics', name }));
    for (const ref of outcome.refs) toast(t('tree.importRef', { ns: 'topics', topic: ref.topic }));
    if (failed.length > 0 && imported.length > 0) {
      toast.error(t('tree.importedPartly', { ns: 'topics', n: imported.length, failed: failed.length }));
    } else if (failed.length === 1) {
      toast.error(t('tree.importFailedOne', { ns: 'topics', name: failed[0].name }), {
        action: { label: t('tree.importRetry', { ns: 'topics' }), onClick: () => useTreeImportStore.getState().retry(failed[0].id) },
      });
    } else if (failed.length > 1) {
      toast.error(t('tree.importFailedMany', { ns: 'topics', n: failed.length }));
    } else if (imported.length === 1) {
      const [{ bookId, title }] = imported;
      toast.success(t('tree.importedOne', { ns: 'topics', name: title }), pageAlive.current ? {
        action: { label: t('tree.importOpen', { ns: 'topics' }), onClick: () => workspace.openPeek(bookTabRel(bookId), { preview: true }) },
      } : undefined);
    } else if (imported.length > 1) {
      toast.success(t('tree.importedMany', { ns: 'topics', n: imported.length, name: where }));
    }
  };

  const treeAsk = (node: TopicTreeNode) => {
    if (!root) return;
    const agent = useAgentStore.getState();
    if (!(node.kind === 'book' && node.format === 'photos')) {
      const fileRel = node.kind === 'book' ? node.fileRel : node.rel;
      agent.addAttachments([{ name: treeBaseName(fileRel), path: `${root.replace(/\/+$/, '')}/${fileRel}` }]);
    }
    agent.setPanelOpen(true);
  };

  /** 名字在树里起好了才落盘（Esc 不留空壳）；重名在树里先拦过，这里再撞上就报错 */
  const treeNewFolder = async (dir: string, name: string): Promise<string | null> => {
    if (!root) return null;
    try {
      const rel = await makeFolder(root, dir, name, { exact: true }, { books });
      await refreshTree?.();
      return rel;
    } catch (e) {
      toast.error(String(e instanceof Error ? e.message : e));
      return null;
    }
  };

  /** 文件树当前高亮的那一行：页面就是标签的 rel，原文标签换成书的 rel_path */
  const addTreeRename = (op: Extract<TreeOptimisticOp, { kind: 'rename' }>) => {
    setTreeRenames(prev => [...prev, op]);
    return () => setTreeRenames(prev => prev.filter(item => item !== op));
  };

  const treeActiveRel = (workspace: TopicWorkspace): string | null => {
    const raw = workspace.activeRel;
    // 标签还记着旧名字时，高亮跟着改了名的那一行走
    const active = raw && (treeRenames.find(op => op.from === raw)?.to ?? raw);
    if (!active) return null;
    const bookId = bookIdOfTabRel(active);
    return bookId ? books.find(book => book.id === bookId)?.relPath ?? null : active;
  };

  const renameOutputTitle = async (outputRel: string, input: string, flushCard: () => Promise<boolean>): Promise<string | null> => {
    if (!root) return null;
    const plan = planOutputRename({ index, tree: useWikiStore.getState().tree ?? [], rel: outputRel, input });
    if (plan.kind === 'same') return outputRel;
    if (plan.kind === 'case') {
      toast.info(caseOnlyMessage());
      return null;
    }
    if (plan.kind === 'invalid') {
      toast.error(plan.message);
      return null;
    }
    if (plan.kind === 'taken') {
      toast.error(t('topic.pageNameTaken', { title: plan.title }));
      return null;
    }
    // 按回车那一刻文件树就换成新名字；改名、改引用、对索引都在后台，失败了这一行退回原名
    const node = findTreeNode(treeNodes, outputRel);
    const settle = node
      ? addTreeRename({ kind: 'rename', from: outputRel, to: `${outputRel.slice(0, outputRel.lastIndexOf('/') + 1)}${plan.title}.md`, name: plan.title, node })
      : () => {};
    try {
      // 改名收尾时树与索引已经按改到的几页对好（settleRenamedPages），不再整库重读
      const { rel: next } = await renameEntry(root, index, { kind: 'page', rel: outputRel }, plan.title, {
        beforeWrite: async pageRel => {
          if (!await flushCard()) throw new Error(t('topic.saveFailed'));
          await discardWikiWrites(root, pageRel);
        },
      }, { books });
      workspaceRef.current?.renameRel(outputRel, next);
      return next;
    } catch (e) {
      toast.error(t('topic.renameFailed', { error: e instanceof Error && e.message ? e.message : t('topic.tryAgain') }));
      return null;
    } finally {
      settle();
    }
  };

  // ── 在资料下自建概念 / 实体 ──

  /** 起名查重的补充：文件树里有、索引里没有的文件名 */

  /** 页头原地改名：不合规 / 重名 / 写盘失败返回原因（调用方弹 toast），成功返回 null */
  const handleRename = async (title: string): Promise<string | null> => {
    if (!root || !displayPage) return null;
    if (title === displayPage.title) return null;
    if (!isValidTopicTitle(title)) return titleRuleMessage();
    if (index.byType.question.some(item => item.rel !== rel && item.title === title)) return t('topic.topicNameTaken', { title });
    if (!await flush()) return t('topic.saveFailedBeforeRename');
    try {
      // 固定列表等按 rel 记的状态由 renameTopic 收尾时统一改键（relocate.rekeyRelState）
      const next = await renameTopic(root, index, rel, title);
      await refreshAll();
      if (!mounted.current) return null;
      toast.success(t('topic.renamed', { title: truncateTitle(title, 14) }));
      onRenamed?.(next);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : t('topic.renameTopicFailed');
    }
  };

  const editor = (
    <EditorSlot
      key={`${rel}:${editorKey}`}
      body={draft}
      onChange={setDraft}
      document={doc.document}
      onDocumentChange={doc.setDocument}
      editorRef={editorRef}
      names={names}
      rel={rel}
      fromType={doc.pageType}
      onOpenPage={onOpenPage}
      onOpenBook={openReferencedBook}
      library={{ books, index: displayIndex }}
      onSuggestingChange={doc.setSuggesting}
    />
  );

  const isTopic = displayPage?.type === 'question';
  const organizable = !loading && !error;
  /** 还没迁过的存量主题：打开就会先迁走正文，只有还没迁完或迁失败时才看到老正文 */
  const legacyNote = !displayPage?.noResearchNote;

  return (
    <div className="flex flex-col h-full bg-background">
      {/* 主题详情不显示独立顶栏；其余 wiki 页保留返回、源码开关和保存状态。 */}
      {pageTypeOf(rel) !== 'question' && <div
        data-tauri-drag-region={needsDragRegion ? 'deep' : undefined}
        className={cn(
          'flex items-center gap-2 h-14 pt-2 shrink-0 px-3 border-b border-border',
        )}
      >
        <button
          onClick={onBack}
          title={t('topic.back')}
          className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <ChevronLeft className="size-3.5" />
        </button>
        <div className="flex-1 min-w-0 text-ui font-semibold truncate" title={rel}>{rel}</div>
        {/* 源码是逃生口：所见即所得渲染不了或改不动的地方，切过去直接改正文原文 */}
        <button
          onClick={toggleSource}
          title={source ? t('topic.backToWysiwyg') : t('topic.editSource')}
          className={cn(
            'w-7 h-7 shrink-0 flex items-center justify-center rounded-md transition-colors',
            source
              ? 'bg-muted text-foreground'
              : 'text-fg-4 hover:bg-muted hover:text-foreground',
          )}
        >
          {source ? <Eye className="size-3" /> : <Code className="size-3" />}
        </button>
        <span
          title={t('autosaveTitle')}
          className={cn(
            'shrink-0 text-meta tabular-nums transition-colors',
            saveState === 'error' ? 'text-destructive' : 'text-fg-4',
          )}
        >
          {SAVE_LABEL[saveState]}
        </span>
      </div>}

      <div className="flex-1 min-h-0 overflow-hidden">
        {loading ? (
          <div className="relative h-full"><LoadingVeil label={t('topic.reading')} /></div>
        ) : error ? (
          <div className="h-full flex items-center justify-center text-ui text-muted-foreground">{error}</div>
        ) : source ? (
          <textarea
            value={draft}
            onChange={e => setDraft(e.target.value)}
            spellCheck={false}
            className="w-full h-full resize-none bg-background px-6 py-5 font-mono text-xs leading-prose text-foreground outline-none"
          />
        ) : (
          <WikiReadingView
            rel={rel}
            index={displayIndex}
            content={content}
            onOpenPage={onOpenPage}
            onOpenBook={openReferencedBook}
            onFlush={flush}
            review={review}
            editor={legacyNote ? editor : undefined}
            onRenameOutput={isTopic && root ? renameOutputTitle : undefined}
            openBookRequest={isTopic ? openBookRequest : undefined}
            onOpenBookHandled={onOpenBookHandled}
            tree={topicDir ? workspace => (
              <TopicFileTree
                topicDir={topicDir}
                wikiRoot={root}
                title={displayPage?.title ?? ''}
                status={(displayPage?.status ?? '未解答') as QuestionStatus} // i18n-exception: 页头 status 的落盘值
                nodes={treeNodes}
                activeRel={treeActiveRel(workspace)}
                homeActive={workspace.homeActive}
                pendingOps={treePendingOps}
                order={treeOrder}
                onOrderChange={root ? (dir, names) => void setTreeOrderLevel(root, dir, names) : undefined}
                readOnly={!organizable}
                onGoHome={workspace.openNote}
                onOpen={(node, pin) => workspace.openPeek(node.kind === 'book' ? bookTabRel(node.bookId) : node.rel, { preview: !pin })}
                onOpenBeside={node => workspace.openBeside(node.kind === 'book' ? bookTabRel(node.bookId) : node.rel)}
                onMove={(nodes, dir) => treeMove(nodes, dir, workspace)}
                canRename={node => node.kind === 'folder' || node.kind === 'book' || (node.kind === 'page' && node.pageType === 'output')}
                onRename={(node, name) => void treeRename(node, name)}
                onDelete={node => void treeDelete(node, workspace)}
                onDeleteMany={nodes => treeDeleteMany(nodes, workspace)}
                onAsk={treeAsk}
                onNewSummary={(dir, onPlanned) => createOutput(workspace, dir, onPlanned)}
                onNewFolder={treeNewFolder}
                onImport={dir => onImport?.(dir === topicDir ? null : dir.slice(topicDir.length + 1))}
                onDropFiles={root ? (files, dir) => useTreeImportStore.getState().enqueue(root, dir, files, summary => announceTreeImport(summary, workspace, dir)) : undefined}
                onCollapse={workspace.toggleTree}
              />
            ) : undefined}
            homeEmptyActions={topicDir && organizable ? workspace => ({
              onNewSummary: () => void createOutput(workspace, topicDir),
              onImport: onImport ? () => onImport(null) : undefined,
            }) : undefined}
            materialsTab={isTopic ? workspace => (
              <TopicMaterialsTable
                topic={displayPage}
                graph={workspace.mapGraph}
                index={displayIndex}
                onOpen={target => workspace.openPeek(target)}
                onMoveBook={root ? (bookId, topicRel) => moveBook(bookId, topicRel, workspace) : undefined}
                onMovePage={root ? (pageRel, topicRel) => movePage(pageRel, topicRel, workspace) : undefined}
                onCreateTopicMove={root && organizable ? (topicTitle, item) => createTopicMove(topicTitle, item, workspace) : undefined}
                onDeletePage={root ? pageRel => deletePage(pageRel, workspace) : undefined}
                onDetachBook={bookId => detachBook(bookId, workspace)}
              />
            ) : undefined}
            topicMeta={isTopic ? {
              editable: organizable,
              pinned,
              onRename: async title => { const error = await handleRename(title); if (error) toast.error(error); },
              onSetStatus: changeStatus,
              onTogglePin: togglePin,
              description: topicDir ? {
                text: topicDescriptionOf(doc.document),
                onChange: text => doc.setDocument(topicDescriptionDoc(text)),
                onDraft: () => {
                  if (!root) return;
                  const agent = useAgentStore.getState();
                  agent.addAttachments([{ name: treeBaseName(rel), path: `${root.replace(/\/+$/, '')}/${treeParentOf(rel)}/主题.tiptap.json` }]); // i18n-exception: 落盘文件名
                  agent.setPanelOpen(true);
                  toast(t('description.draftHint', { ns: 'topics' }));
                },
              } : undefined,
            } : undefined}
            head={isTopic ? workspace => {
              workspaceRef.current = workspace;
              return (
                // 开着标签时这一行不出：标签条顶上来当最上面一行（‹ 回首页、地图都在它上面）。
                // 有文件树时首页也是一个标签，这一行只在专注态出；回主题列表走全局侧栏
                (workspace.mapInline && !topicDir) || workspace.focus ? (
                  <TopicWorkspaceHeader
                    focus={workspace.focus}
                    onOpenTopicsRoot={() => afterFlush(() => onOpenTopicsRoot?.(), t('topic.saveFailedBeforeTopics'))}
                  />
                ) : null
              );
            } : undefined}
            left={isTopic ? (openLink, _focusedRel, workspace) => {
              workspaceRef.current = workspace;
              // 只有铺在主题首页时地图下面接分类卡；地图抽屉里只放地图，不再列文字版清单
              return workspace.mapInline ? (
                <TopicHomeCards
                  topic={displayPage}
                  graph={workspace.mapGraph}
                  books={books}
                  freshIds={freshIds}
                  disabled={!organizable}
                  onOpen={item => openLink(item.bookId && item.type === 'book' ? bookTabRel(item.bookId) : item.rel!)}
                  onViewAll={category => workspace.openMaterials?.(category)}
                  onAddExisting={() => setAdding(true)}
                  onImport={onImport ? () => onImport(null) : undefined}
                  newPage={{ onNewSummary: () => void createOutput(workspace) }}
                  onCreateAlbum={createPhotoAlbum}
                  onRenameAlbum={renamePhotoAlbum}
                  onDeleteAlbum={bookId => void requestDeleteBook(bookId, workspace)}
                />
              ) : null;
            } : undefined}
          />
        )}
      </div>

      {isTopic && (
        <>
          <DeleteMaterialDialog
            book={deletingBookId ? books.find(book => book.id === deletingBookId) ?? null : null}
            skipTopicRels={[rel]}
            onOpenChange={open => { if (!open) setDeletingBookId(null); }}
            onDeleted={bookId => {
              // 本主题这边的 book_ids 由打开中的文档摘（别从盘上改，免得被自动保存盖回去）；新布局下文件已随书删掉，只关标签
              if (root && isWikiLayoutV2(root)) deleteBookWorkspace.current?.closeTabs(tabRel => tabRel === `book:${bookId}`);
              else if (deleteBookWorkspace.current) detachBook(bookId, deleteBookWorkspace.current);
              setDeletingBookId(null);
            }}
          />
          <AddMaterialsDialog
            open={adding}
            topicTitle={displayPage.title}
            topicRel={rel}
            existingBookIds={topicBookIds}
            index={displayIndex}
            onOpenChange={setAdding}
            onImport={() => { setAdding(false); onImport?.(null); }}
            onConfirm={addBooks}
          />
        </>
      )}
    </div>
  );
}
