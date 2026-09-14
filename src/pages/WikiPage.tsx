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
 * 主题页是主题工作区（主题书架合并 · 批 4）：头部（状态、添加资料、新建产出、图钉、⋯）与左栏资料树的动作
 * 都在这里——改状态、增删资料要走打开中文档的写入链路（setStatus / setBookIds / setMaterials），
 * 否则会和自动保存打架；开关标签、切左栏借外壳给的 TopicWorkspace。
 * 资料树里在某份资料下自建内容总结 / 概念 / 实体（批 7）也在这里：落盘 → 刷新 → 开标签（直接可写、光标进正文）
 * → 左栏切回资料并高亮新行 → toast 撤销。
 * 工作台产出的删除也在这里：确认框 → 作废欠着的保存 → 删文件 → 关标签 → 刷新；这篇产出的新建撤销 toast 还开着就一并关掉。
 * 产出改名的编排也在这里（标题框在 WikiDocCard）：按起名规则判断 → 卡片 flush → 作废欠着的保存 → 建新删旧并改写反链
 * → 标签换 rel → 刷新 → 关掉这篇的新建撤销 toast。新建产出与「⋯ → 重命名」开标签时带「聚焦标题」意图。
 * 研究笔记的删除与新建也在这里（主题保留，只动正文）：删除 = 确认框 → 作废欠着的保存 → 改写主题文件 → 打开中文档换基线
 * → 恢复保存 → 刷新；主标签不关，内容换成空状态。新建 = 先 flush → 改写 → 换基线 → 刷新 → 回主标签、光标进正文。
 */

import { useCallback, useEffect, useMemo, useRef, useState, useImperativeHandle, type ComponentProps, type Ref } from 'react';
import { ChevronLeft, Code2, Eye, FileText, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { buildNameIndex } from '@/services/wiki/pageView';
import { pageTypeOf } from '@/services/wiki/wikiIndex';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { referencedBookIds } from '@/services/wiki/bookReference';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { moveTopicMaterials } from '@/services/wiki/topicMaterials';
import { deleteFile } from '@/services/wiki/wikiService';
import { isValidTopicTitle, TITLE_RULE_MESSAGE } from '@/services/topics/createTopic';
import {
  createKnowledgePage, createSummaryPage, KNOWLEDGE_LABEL, linkKnowledgeToBook, treeFileTitles, unlinkKnowledgeFromBook,
  type KnowledgeKind,
} from '@/services/topics/createKnowledge';
import { createTopicOutput } from '@/services/topics/createOutput';
import { deleteTopicFiles, restoreTopicFiles } from '@/services/topics/deleteTopic';
import { CASE_ONLY_MESSAGE, planOutputRename, renameOutput } from '@/services/topics/renameOutput';
import { renameTopic } from '@/services/topics/renameTopic';
import { createResearchNote, deleteResearchNote } from '@/services/topics/researchNote';
import { exclusiveTopicBookIds, exclusiveTopicOutputs, topicMaterialBookIds } from '@/services/topics/topicStats';
import { useBookStore } from '@/stores/bookStore';
import { pinTopic, unpinTopic, useTopicPinsStore } from '@/stores/topicPinsStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { discardWikiWrites, resumeWikiWrites } from '@/components/wiki/useWikiAutoSave';
import { WikiEditor, type WikiEditorHandle } from '@/components/wiki/WikiEditor';
import { WikiReadingView } from '@/components/wiki/WikiReadingView';
import { useOpenPeekOrNavigate } from '@/components/wiki/peekContext';
import { SAVE_LABEL, useWikiDocument } from '@/components/wiki/useWikiDocument';
import type { TopicWorkspace } from '@/components/wiki/topicWorkspace';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { cn } from '@/lib/utils';
import { isMac } from '@/lib/platform';
import { TopicMaterialsRail } from '@/components/wiki/TopicMaterialsRail';
import { useTopicDraftIndex } from '@/components/wiki/useTopicDraftIndex';
import { AddMaterialsDialog } from '@/components/topics/AddMaterialsDialog';
import { NewKnowledgeDialog, type NewKnowledgeTarget } from '@/components/topics/NewKnowledgeDialog';
import { treeRowOf } from '@/components/topics/workspaceTree';
import { DeleteNoteDialog, DeleteOutputDialog, DeleteTopicDialog, RenameTopicDialog } from '@/components/topics/TopicDialogs';
import { TopicWorkspaceHeader } from '@/components/topics/TopicWorkspaceHeader';
import { flashElement, truncateTitle } from '@/components/topics/topicVisuals';
import { Button } from '@/components/ui/button';

/**
 * 编辑器外面这一薄层只为拿到「开预览栏」：节点在 WikiPage 里构造，却渲染在 WikiPageShell 的
 * 栏区子树里，context 只有站在那个位置才读得到。于是正文里的 `[[链接]]` 宽屏点开一栏（与
 * 只读态一致），窄屏（外壳不给 provider）照旧整页跳转。
 */
function EditorSlot({ onOpenPage, ...rest }: ComponentProps<typeof WikiEditor>) {
  const openLink = useOpenPeekOrNavigate(onOpenPage);
  return <WikiEditor {...rest} onOpenPage={openLink} />;
}

const NO_ENTRIES: never[] = [];

/** 研究笔记删掉之后主标签正文位置的空状态：页头照旧由外壳出 */
function NoteEmptyState({ disabled, onCreate }: { disabled: boolean; onCreate: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border px-6 py-12 text-center">
      <FileText aria-hidden="true" className="size-6 text-muted-foreground/60" />
      <p className="text-[13px] text-muted-foreground">还没有研究笔记</p>
      <Button size="sm" disabled={disabled} onClick={onCreate}>
        <Plus />新建研究笔记
      </Button>
    </div>
  );
}

/** rel → 文件名（去目录与 .md） */
const fileTitleOf = (rel: string) => (rel.split('/').pop() ?? rel).replace(/\.md$/, '');

/** 资料树里这份资料下对应这一页的那一行：同一页可能挂在几份资料下，只高亮刚建到的那份 */
function flashMaterialRow(bookId: string, rel: string) {
  flashElement(() => {
    const material = [...document.querySelectorAll<HTMLElement>('[data-material]')].find(el => el.dataset.material === bookId);
    return treeRowOf(rel, material ?? document);
  });
}

export interface WikiPageNavigation {
  flush: () => Promise<boolean>;
}

export function WikiPage({ navigationRef, rel, onBack, onOpenTopicsRoot, onOpenPage, onOpenBook, onOpenBookSpace, onRenamed, onImport, importEvent, onImportConsumed }: {
  navigationRef?: Ref<WikiPageNavigation>;
  rel: string;
  onBack: () => void;
  onOpenTopicsRoot?: () => void;
  /** 正文里的 wiki 链接、元信息里的关联页都走它跳转 */
  onOpenPage: (rel: string) => void;
  /** 来源页背后的书：页头「回原文」与关系图上的书籍 chip 走它开整屏阅读页 */
  onOpenBook: (bookId: string) => void;
  /** 资料页：主题资料「⋯」里的「资料页」、概念 / 实体页尾的资料 chip */
  onOpenBookSpace?: (bookId: string) => void;
  /** 主题在工作区里改了名：换到新路径 */
  onRenamed?: (rel: string) => void;
  /** 主题工作台左栏导入入口；普通 wiki 页不使用 */
  onImport?: (folderId: string | null) => void;
  /** 当前主题发起的导入结果；由文档自身安全合并进 book_ids */
  importEvent?: { id: number; root: string; rel: string; ids: string[]; folderId?: string | null };
  onImportConsumed?: (id: number) => void;
}) {
  const setDirty = useWikiStore(s => s.setDirty);
  const root = useWikiStore(s => s.root);
  const refreshTree = useWikiStore(s => s.refreshTree);
  const tree = useWikiStore(s => s.tree) ?? NO_ENTRIES;
  // 编辑器的 NodeView 要靠它认 `[[链接]]`：与阅读态同一份索引，两态判断口径一致
  const { index, refresh: refreshIndex } = useWikiIndex();
  const names = useMemo(() => buildNameIndex(index), [index]);

  const doc = useWikiDocument(rel);
  useImperativeHandle(navigationRef, () => ({ flush: doc.flush }), [doc.flush]);
  const { content, draft, setDraft, setBookIds, materials, setMaterials, flush, loading, error, editorKey, editable, review, saveState } = doc;
  const page = index.byRel.get(rel);
  const books = useBookStore(state => state.books);
  const loadBooks = useBookStore(state => state.loadBooks);
  const pins = useTopicPinsStore(state => state.pins);
  // 应用默认从主题页启动，引用资料不能依赖用户先访问一次资料列表。
  useEffect(() => { void loadBooks().catch(() => toast.error('资料读取失败，请重新打开主题重试')); }, [loadBooks]);
  const displayIndex = useTopicDraftIndex(index, rel,
    page?.type === 'question' && !loading && !error && editable ? doc.fullText : null);
  const displayPage = displayIndex.byRel.get(rel);
  const topicBookIds = useMemo(() => displayPage?.bookIds ?? [], [displayPage?.bookIds]);
  const [source, setSource] = useState(false);
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [knowledgeTarget, setKnowledgeTarget] = useState<NewKnowledgeTarget | null>(null);
  const [knowledgeBusy, setKnowledgeBusy] = useState(false);
  const [deletingOutput, setDeletingOutput] = useState<{ rel: string; title: string } | null>(null);
  const [deleteOutputBusy, setDeleteOutputBusy] = useState(false);
  const [deletingNote, setDeletingNote] = useState(false);
  const [deleteNoteBusy, setDeleteNoteBusy] = useState(false);
  const [creatingNote, setCreatingNote] = useState(false);
  /** 新建研究笔记连点只建一次 */
  const noteInFlight = useRef(false);
  /** 新建的研究笔记还欠一次聚焦：编辑器挂上后光标进正文 */
  const [noteFocusPending, setNoteFocusPending] = useState(false);
  /**
   * 新建产出的撤销 toast：产出 rel → toast id。toast 关掉或撤销后注销；这篇产出被删或改名时
   * 要先把它关掉，免得用户还能点撤销去删一个已经不在的文件。
   */
  const createdOutputToasts = useRef(new Map<string, string | number>());
  /** 正在建内容总结的资料：连点两下会各建一篇（第二篇撞名加「 2」），在建时不再触发 */
  const summaryInFlight = useRef(new Set<string>());
  const editorRef = useRef<WikiEditorHandle>(null);
  const consumedImportIds = useRef(new Set<number>());
  /** 外壳最近一次交出来的工作区能力：弹窗确认时要用它切左栏 */
  const workspaceRef = useRef<TopicWorkspace | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const changeTopicBooks = useCallback((bookIds: string[]) => {
    const next = [...new Set(bookIds)];
    setBookIds(next);
  }, [setBookIds]);
  // 撤销 toast 的回调可能在几秒后才触发：拿最新的草稿与写入口，免得用旧页头盖掉中间的改动
  const latest = useRef({ doc, topicBookIds, materials, changeTopicBooks });
  latest.current = { doc, topicBookIds, materials, changeTopicBooks };

  useEffect(() => {
    if (page?.type !== 'question' || loading || !!error || !editable || !root || importEvent?.root !== root || !importEvent || importEvent.rel !== rel || consumedImportIds.current.has(importEvent.id)) return;
    consumedImportIds.current.add(importEvent.id);
    changeTopicBooks([...topicBookIds, ...importEvent.ids]);
    if (importEvent.folderId) {
      const destination = materials.folders.some(folder => folder.id === importEvent.folderId) ? importEvent.folderId : null;
      setMaterials(moveTopicMaterials(materials, importEvent.ids.map(id => `book:${id}`), destination));
    }
    onImportConsumed?.(importEvent.id);
  }, [changeTopicBooks, editable, error, importEvent, loading, materials, onImportConsumed, page?.type, rel, root, setMaterials, topicBookIds]);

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

  // 正文里的书链接：整屏阅读接不住位置，带 `?pos=` 的（摘录页「原文位置」）在工作区标签里由外壳自己接
  const openReferencedBook = (bookId: string) => afterFlush(() => onOpenBook(bookId), '正文保存失败，请重试后阅读原文');
  const openBookSpace = onOpenBookSpace
    ? (bookId: string) => afterFlush(() => onOpenBookSpace(bookId), '正文保存失败，请重试后打开资料页')
    : undefined;

  // ── 主题工作区动作 ──

  const refreshAll = async () => {
    await refreshTree?.();
    await refreshIndex?.();
  };

  const changeStatus = (status: QuestionStatus) => {
    if (!displayPage) return;
    const previous = (displayPage.status ?? '未解答') as QuestionStatus;
    if (status === previous) return;
    doc.setStatus(status);
    toast(`「${truncateTitle(displayPage.title, 14)}」改为${STATUS_LABEL[status]}`, {
      action: { label: '撤销', onClick: () => latest.current.doc.setStatus(previous) },
    });
  };

  const pinned = !!root && (pins[root] ?? []).includes(rel);
  const togglePin = () => {
    if (!root || !displayPage) return;
    if (pinned) unpinTopic(root, rel);
    else pinTopic(root, rel, displayPage.title);
  };

  const addBooks = (bookIds: string[]) => {
    const before = latest.current.topicBookIds;
    const added = bookIds.filter(id => !before.includes(id));
    setAdding(false);
    if (added.length === 0) return;
    changeTopicBooks([...before, ...added]);
    toast(`已添加 ${added.length} 份资料`, {
      action: {
        label: '撤销',
        onClick: () => {
          const current = latest.current;
          current.changeTopicBooks(current.topicBookIds.filter(id => !added.includes(id)));
        },
      },
    });
    workspaceRef.current?.revealMaterials();
    flashElement(() => document.querySelector('[data-materials-group]'));
  };

  const removeBook = (bookId: string, workspace: TopicWorkspace) => {
    if (!displayPage) return;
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
    // 这份资料相关的标签一并关掉：原文、内容总结
    const sourceRels = displayIndex.bookIdToSources.get(bookId) ?? [];
    workspace.closeTabs(tabRel => tabRel === key || sourceRels.includes(tabRel));
    const elsewhere = (buildBookTopicIndex(displayIndex).get(bookId) ?? []).some(topicRel => topicRel !== rel);
    const referenced = referencedBookIds(displayPage.linkNames).includes(bookId);
    toast(elsewhere || referenced ? '已移出本主题，资料还在其他主题和「全部资料」里' : '已移出本主题，资料回到了「未归类」', {
      action: {
        label: '撤销',
        onClick: () => {
          const current = latest.current;
          current.changeTopicBooks([...current.topicBookIds, bookId]);
          if (hadPlacement) {
            const folderId = placement && current.materials.folders.some(folder => folder.id === placement) ? placement : null;
            current.doc.setMaterials({ ...current.materials, placements: { ...current.materials.placements, [key]: folderId } });
          }
        },
      },
    });
  };

  /** 注销新建产出的撤销 toast；同一 rel 可能已被后来新建的同名产出重新登记，id 对得上才删 */
  const forgetCreatedOutputToast = (outputRel: string, toastId: string | number) => {
    if (createdOutputToasts.current.get(outputRel) === toastId) createdOutputToasts.current.delete(outputRel);
  };

  /** 这篇产出的新建撤销 toast 还开着就关掉并注销 */
  const dismissCreatedOutputToast = (outputRel: string) => {
    const toastId = createdOutputToasts.current.get(outputRel);
    if (toastId === undefined) return;
    createdOutputToasts.current.delete(outputRel);
    toast.dismiss(toastId);
  };

  const createOutput = async (workspace: TopicWorkspace) => {
    if (!root || !displayPage) return;
    const taken = [...index.byRel.keys(), ...(useWikiStore.getState().tree ?? []).map(entry => entry.relPath)];
    try {
      const outputRel = await createTopicOutput(root, displayPage.title, taken);
      await refreshAll();
      if (!mounted.current) return;
      workspace.openPeek(outputRel, { focusTitle: true });
      workspace.revealMaterials();
      const toastId: string | number = toast('已新建产出，挂在这个主题的工作台里', {
        onDismiss: () => forgetCreatedOutputToast(outputRel, toastId),
        onAutoClose: () => forgetCreatedOutputToast(outputRel, toastId),
        action: {
          label: '撤销',
          onClick: () => {
            forgetCreatedOutputToast(outputRel, toastId);
            workspace.closeTabs(tabRel => tabRel === outputRel);
            void (async () => {
              try {
                // 关标签会触发卸载保存：先让这一页欠着的保存作废、在路上的写完，删掉之后才不会被写回来
                await discardWikiWrites(root, outputRel);
                await deleteFile(root, outputRel);
                await refreshAll();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : '撤销失败，请手动删除');
              }
            })();
          },
        },
      });
      createdOutputToasts.current.set(outputRel, toastId);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '新建产出失败，请重试');
    }
  };

  const deleteOutputTarget = deletingOutput ? {
    title: deletingOutput.title,
    backlinks: new Set((displayIndex.backlinks.get(deletingOutput.rel) ?? []).filter(from => from !== deletingOutput.rel)).size,
  } : null;

  /** 删产出：作废欠着的保存（在路上的写完）→ 删文件（自带 git 提交）→ 关标签 → 刷新；不级联、不给撤销 */
  const confirmDeleteOutput = async () => {
    const target = deletingOutput;
    if (!root || !target || deleteOutputBusy) return;
    setDeleteOutputBusy(true);
    try {
      await discardWikiWrites(root, target.rel);
      await deleteFile(root, target.rel);
      workspaceRef.current?.closeRel(target.rel);
      dismissCreatedOutputToast(target.rel);
      await refreshAll();
      toast.success(`已删除「${truncateTitle(target.title, 16)}」`);
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : '删除产出失败，请重试');
      if (mounted.current) await refreshAll().catch(() => {});
    } finally {
      if (mounted.current) {
        setDeleteOutputBusy(false);
        setDeletingOutput(null);
      }
    }
  };

  /**
   * 产出标题框提交：清洗 → 没变 / 清空取「未命名产出」→ 只改大小写不支持 → 查重；
   * 能改就 flush → 作废欠着的保存 → 建新删旧并改写反链 → 标签换 rel → 刷新 → 关掉新建撤销 toast。成功不弹 toast。
   */
  const renameOutputTitle = async (outputRel: string, input: string, flushCard: () => Promise<boolean>): Promise<string | null> => {
    if (!root) return null;
    const plan = planOutputRename({ index, tree: useWikiStore.getState().tree ?? [], rel: outputRel, input });
    if (plan.kind === 'same') return outputRel;
    if (plan.kind === 'case') {
      toast.info(CASE_ONLY_MESSAGE);
      return null;
    }
    if (plan.kind === 'invalid') {
      toast.error(plan.message);
      return null;
    }
    if (plan.kind === 'taken') {
      toast.error(`已有同名页面「${plan.title}」，没有改名`);
      return null;
    }
    try {
      if (!await flushCard()) throw new Error('正文保存失败，请重试');
      await discardWikiWrites(root, outputRel);
      const next = await renameOutput(root, index, outputRel, plan.title);
      workspaceRef.current?.renameRel(outputRel, next);
      await refreshAll();
      dismissCreatedOutputToast(outputRel);
      return next;
    } catch (e) {
      toast.error(`改名失败：${e instanceof Error && e.message ? e.message : '请重试'}`);
      return null;
    }
  };

  // ── 研究笔记（主题保留，只动正文）──

  /**
   * 删研究笔记：作废欠着的保存（在路上的写完）→ 读盘改写（并入正文引用的资料、清空正文、打标记）→ 打开中文档换成这一版
   * → 恢复这一页的保存（文件还在，之后改状态、加资料照常存）→ 刷新；不给撤销，失败也刷新
   */
  const confirmDeleteNote = async () => {
    if (!root || deleteNoteBusy) return;
    setDeleteNoteBusy(true);
    try {
      await discardWikiWrites(root, rel);
      try {
        const next = await deleteResearchNote(root, rel);
        if (mounted.current) doc.adoptSavedContent(next);
      } finally {
        resumeWikiWrites(root, rel);
      }
      await refreshAll();
      toast.success('已删除研究笔记');
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : '删除研究笔记失败，请重试');
      if (mounted.current) await refreshAll().catch(() => {});
    } finally {
      if (mounted.current) {
        setDeleteNoteBusy(false);
        setDeletingNote(false);
      }
    }
  };

  /** 新建研究笔记：先把手上的页头改动存掉 → 读盘改写（去标记、换初始正文）→ 换基线 → 刷新 → 回主标签、光标进正文 */
  const createNote = async () => {
    if (!root || noteInFlight.current) return;
    noteInFlight.current = true;
    setCreatingNote(true);
    try {
      if (!await flush()) throw new Error('主题保存失败，请重试后再新建研究笔记');
      const next = await createResearchNote(root, rel);
      if (!mounted.current) return;
      doc.adoptSavedContent(next);
      await refreshAll();
      if (!mounted.current) return;
      workspaceRef.current?.openNote();
      setNoteFocusPending(true);
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : '新建研究笔记失败，请重试');
    } finally {
      noteInFlight.current = false;
      if (mounted.current) setCreatingNote(false);
    }
  };

  // ── 在资料下自建内容总结 / 概念 / 实体 ──

  /** 起名查重的补充：文件树里有、索引里没有的文件名 */
  const extraTitles = useMemo(() => treeFileTitles(tree, index.byRel), [tree, index]);

  /** 新建的撤销，同新建产出：关标签 → 作废欠着的保存 → 删文件 → 刷新 */
  const undoCreatedPage = (wikiRoot: string, pageRel: string, workspace: TopicWorkspace | null) => {
    workspace?.closeTabs(tabRel => tabRel === pageRel);
    void (async () => {
      try {
        await discardWikiWrites(wikiRoot, pageRel);
        await deleteFile(wikiRoot, pageRel);
        await refreshAll();
      } catch {
        toast.error('撤销失败，请手动删除');
      }
    })();
  };

  const createSummary = async (bookId: string, workspace: TopicWorkspace) => {
    if (!root || summaryInFlight.current.has(bookId)) return;
    const book = books.find(item => item.id === bookId);
    if (!book) return;
    const takenTitles = [
      ...[...index.byRel.values()].map(item => item.title),
      ...treeFileTitles(useWikiStore.getState().tree ?? []),
    ];
    summaryInFlight.current.add(bookId);
    try {
      const summaryRel = await createSummaryPage(root, { bookId, bookTitle: book.title, takenTitles });
      await refreshAll();
      if (!mounted.current) return;
      workspace.openPeek(summaryRel, { editing: true });
      workspace.revealMaterials();
      flashMaterialRow(bookId, summaryRel);
      toast(`已新建内容总结「${truncateTitle(fileTitleOf(summaryRel), 16)}」`, {
        action: { label: '撤销', onClick: () => undoCreatedPage(root, summaryRel, workspace) },
      });
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : '新建内容总结失败，请重试');
    } finally {
      summaryInFlight.current.delete(bookId);
    }
  };

  const openNewKnowledge = (kind: KnowledgeKind, bookId: string) => {
    const book = books.find(item => item.id === bookId);
    if (!book) return;
    setKnowledgeTarget({ kind, bookId, bookTitle: book.title });
  };

  const createKnowledge = async (name: string) => {
    const target = knowledgeTarget;
    if (!root || !target || knowledgeBusy) return;
    const label = KNOWLEDGE_LABEL[target.kind];
    setKnowledgeBusy(true);
    try {
      const pageRel = await createKnowledgePage(root, { kind: target.kind, name, bookId: target.bookId });
      await refreshAll();
      if (!mounted.current) return;
      setKnowledgeTarget(null);
      const workspace = workspaceRef.current;
      workspace?.openPeek(pageRel, { editing: true });
      workspace?.revealMaterials();
      flashMaterialRow(target.bookId, pageRel);
      toast(`已新建${label}「${truncateTitle(name, 12)}」，挂在这份资料下`, {
        action: { label: '撤销', onClick: () => undoCreatedPage(root, pageRel, workspace) },
      });
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : `新建${label}失败，请重试`);
    } finally {
      if (mounted.current) setKnowledgeBusy(false);
    }
  };

  const attachKnowledge = async (pageRel: string) => {
    const target = knowledgeTarget;
    if (!root || !target || knowledgeBusy) return;
    const label = KNOWLEDGE_LABEL[target.kind];
    const title = index.byRel.get(pageRel)?.title ?? fileTitleOf(pageRel);
    setKnowledgeBusy(true);
    try {
      const wrote = await linkKnowledgeToBook(root, pageRel, target.bookId);
      await refreshAll();
      if (!mounted.current) return;
      setKnowledgeTarget(null);
      workspaceRef.current?.openPeek(pageRel);
      flashMaterialRow(target.bookId, pageRel);
      if (wrote) {
        toast(`已把${label}「${truncateTitle(title, 12)}」挂到这份资料下`, {
          action: {
            label: '撤销',
            onClick: () => {
              void (async () => {
                try {
                  await unlinkKnowledgeFromBook(root, pageRel, target.bookId);
                  await refreshAll();
                } catch (e) {
                  toast.error(e instanceof Error && e.message ? e.message : '撤销失败，请重试');
                }
              })();
            },
          },
        });
      }
    } catch (e) {
      toast.error(e instanceof Error && e.message ? e.message : `挂到这份资料下失败，请重试`);
    } finally {
      if (mounted.current) setKnowledgeBusy(false);
    }
  };

  const openKnowledge = (pageRel: string) => {
    const target = knowledgeTarget;
    setKnowledgeTarget(null);
    workspaceRef.current?.openPeek(pageRel);
    if (target) flashMaterialRow(target.bookId, pageRel);
  };

  const handleRename = async (title: string): Promise<string | null> => {
    if (!root || !displayPage) return null;
    if (title === displayPage.title) { setRenaming(false); return null; }
    if (!isValidTopicTitle(title)) return TITLE_RULE_MESSAGE;
    if (index.byType.question.some(item => item.rel !== rel && item.title === title)) return `已有同名主题「${title}」`;
    if (!await flush()) return '正文保存失败，请重试后再改名';
    try {
      const next = await renameTopic(root, index, rel, title);
      useTopicPinsStore.getState().renameRel(root, rel, next);
      await refreshAll();
      if (!mounted.current) return null;
      setRenaming(false);
      toast.success(`已重命名为「${truncateTitle(title, 14)}」`);
      onRenamed?.(next);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : '重命名失败，请重试';
    }
  };

  const deleteTarget = deleting && displayPage ? {
    title: displayPage.title,
    outputs: exclusiveTopicOutputs(index, rel).length,
    materials: topicMaterialBookIds(displayPage, books).length,
    exclusive: exclusiveTopicBookIds(displayPage, displayIndex, books).length,
  } : null;

  const confirmDelete = async () => {
    if (!root || !displayPage || deleteBusy) return;
    const title = displayPage.title;
    setDeleteBusy(true);
    try {
      if (!await flush()) {
        toast.error('正文保存失败，请重试后再删除');
        return;
      }
      const pinsBefore = useTopicPinsStore.getState().pins[root] ?? [];
      const pinAt = pinsBefore.indexOf(rel);
      const backups = await deleteTopicFiles(root, index, rel);
      useTopicPinsStore.getState().removeRel(root, rel);
      await refreshAll();
      toast(`已删除主题「${truncateTitle(title, 14)}」，资料都还在`, backups ? {
        action: {
          label: '撤销',
          onClick: () => {
            void (async () => {
              try {
                await restoreTopicFiles(root, backups);
                if (pinAt !== -1) {
                  const store = useTopicPinsStore.getState();
                  store.pin(root, rel);
                  store.move(root, rel, pinAt);
                }
                await useWikiStore.getState().refreshTree();
                await refreshIndex?.();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : '恢复失败');
              }
            })();
          },
        },
      } : undefined);
      if (!mounted.current) return;
      setDeleting(false);
      onOpenTopicsRoot?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除主题失败，请重试');
      await refreshAll().catch(() => {});
    } finally {
      if (mounted.current) setDeleteBusy(false);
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
      focusEnd={noteFocusPending}
      onFocusedEnd={() => setNoteFocusPending(false)}
    />
  );

  const isTopic = displayPage?.type === 'question';
  const organizable = editable && !loading && !error;
  const hasNote = !displayPage?.noResearchNote;

  return (
    <div className="flex flex-col h-full bg-background">
      {/* 主题详情不显示独立顶栏；其余 wiki 页保留返回、源码开关和保存状态。 */}
      {pageTypeOf(rel) !== 'question' && <div
        data-tauri-drag-region={isMac || undefined}
        className={cn(
          'flex items-center gap-2 h-12 shrink-0 px-3 border-b border-border',
          // pt-4 让开 macOS overlay 标题栏那条；Windows 有原生标题栏，留一点点即可
          isMac ? 'pt-4' : 'pt-1',
        )}
      >
        <button
          onClick={onBack}
          title="返回"
          className="w-7 h-7 shrink-0 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
        >
          <ChevronLeft className="h-4 w-4" />
        </button>
        <div className="flex-1 min-w-0 text-sm font-semibold truncate" title={rel}>{rel}</div>
        {/* 源码是逃生口：所见即所得渲染不了或改不动的地方，切过去直接改正文原文 */}
        <button
          onClick={toggleSource}
          title={source ? '回到所见即所得' : '改源码'}
          className={cn(
            'w-7 h-7 shrink-0 flex items-center justify-center rounded-md transition-colors',
            source
              ? 'bg-muted text-foreground'
              : 'text-muted-foreground/60 hover:bg-muted hover:text-foreground',
          )}
        >
          {source ? <Eye className="h-3.5 w-3.5" /> : <Code2 className="h-3.5 w-3.5" />}
        </button>
        <span
          title="自动保存：停笔即落盘，稍后记入 git"
          className={cn(
            'shrink-0 text-[12px] tabular-nums transition-colors',
            saveState === 'error' ? 'text-danger' : 'text-muted-foreground/70',
          )}
        >
          {SAVE_LABEL[saveState]}
        </span>
      </div>}

      <div className="flex-1 min-h-0 overflow-hidden">
        {loading ? (
          <div className="h-full flex items-center justify-center text-sm text-muted-foreground">读取中…</div>
        ) : error ? (
          <div className="h-full flex items-center justify-center text-sm text-muted-foreground">{error}</div>
        ) : source ? (
          <textarea
            value={draft}
            onChange={e => setDraft(e.target.value)}
            // 源码模式是逃生口，但一样守「先审查再写」
            readOnly={!editable}
            spellCheck={false}
            className="w-full h-full resize-none bg-background px-6 py-5 font-mono text-[13px] leading-relaxed text-foreground outline-none"
          />
        ) : (
          <WikiReadingView
            rel={rel}
            index={displayIndex}
            content={content}
            onOpenPage={onOpenPage}
            onOpenBook={openReferencedBook}
            onOpenBookSpace={openBookSpace}
            onFlush={flush}
            review={review}
            editor={editable && hasNote ? editor : undefined}
            onRenameOutput={isTopic && root ? renameOutputTitle : undefined}
            noteEmpty={isTopic ? <NoteEmptyState disabled={creatingNote || !organizable} onCreate={() => void createNote()} /> : undefined}
            head={isTopic ? workspace => {
              workspaceRef.current = workspace;
              return (
                <TopicWorkspaceHeader
                  title={displayPage.title}
                  status={(displayPage.status ?? '未解答') as QuestionStatus}
                  pinned={pinned}
                  outlineOpen={workspace.outlineOpen}
                  editable={organizable}
                  showOutline={hasNote}
                  onOpenTopicsRoot={() => afterFlush(() => onOpenTopicsRoot?.(), '正文保存失败，请重试后返回主题')}
                  onToggleOutline={workspace.toggleOutline}
                  onSetStatus={changeStatus}
                  onAddMaterial={() => setAdding(true)}
                  onNewOutput={() => void createOutput(workspace)}
                  onTogglePin={togglePin}
                  onRename={() => setRenaming(true)}
                  onDelete={() => setDeleting(true)}
                />
              );
            } : undefined}
            left={isTopic ? (openLink, focusedRel, workspace) => {
              workspaceRef.current = workspace;
              return (
                <TopicMaterialsRail
                  page={displayPage}
                  index={displayIndex}
                  bookIds={topicBookIds}
                  focusedRel={focusedRel}
                  materials={materials}
                  onChangeMaterials={setMaterials}
                  disabled={!organizable}
                  onOpenPage={openLink}
                  onOpenNote={workspace.openNote}
                  onNewOutput={() => void createOutput(workspace)}
                  onAddExisting={() => setAdding(true)}
                  onImport={onImport}
                  onInsertLink={target => editorRef.current?.insertWikiLink(target)}
                  onOpenMaterialPage={openBookSpace}
                  onOpenTopic={onOpenPage}
                  onRemoveBook={bookId => removeBook(bookId, workspace)}
                  onNewSummary={root ? bookId => void createSummary(bookId, workspace) : undefined}
                  onNewKnowledge={root ? openNewKnowledge : undefined}
                  onRenameOutput={root ? output => workspace.openPeek(output.rel, { focusTitle: true }) : undefined}
                  onDeleteOutput={root ? output => setDeletingOutput({ rel: output.rel, title: output.title }) : undefined}
                  onDeleteNote={root && !loading && !error ? () => setDeletingNote(true) : undefined}
                  onNewNote={root && organizable && !creatingNote ? () => void createNote() : undefined}
                />
              );
            } : undefined}
          />
        )}
      </div>

      {isTopic && (
        <>
          <AddMaterialsDialog
            open={adding}
            topicTitle={displayPage.title}
            topicRel={rel}
            existingBookIds={[...new Set([...topicBookIds, ...referencedBookIds(displayPage.linkNames)])]}
            index={displayIndex}
            onOpenChange={setAdding}
            onImport={() => { setAdding(false); onImport?.(null); }}
            onConfirm={addBooks}
          />
          <RenameTopicDialog
            title={renaming ? displayPage.title : null}
            onOpenChange={open => { if (!open) setRenaming(false); }}
            onRename={handleRename}
          />
          <NewKnowledgeDialog
            target={knowledgeTarget}
            index={displayIndex}
            extraTitles={extraTitles}
            busy={knowledgeBusy}
            onCancel={() => setKnowledgeTarget(null)}
            onCreate={name => void createKnowledge(name)}
            onAttach={pageRel => void attachKnowledge(pageRel)}
            onOpen={openKnowledge}
          />
          <DeleteTopicDialog
            target={deleteTarget}
            busy={deleteBusy}
            onOpenChange={open => { if (!open) setDeleting(false); }}
            onConfirm={() => void confirmDelete()}
          />
          <DeleteOutputDialog
            target={deleteOutputTarget}
            busy={deleteOutputBusy}
            onOpenChange={open => { if (!open) setDeletingOutput(null); }}
            onConfirm={() => void confirmDeleteOutput()}
          />
          <DeleteNoteDialog
            open={deletingNote}
            unreviewed={review.state === 'dirty'}
            busy={deleteNoteBusy}
            onOpenChange={open => { if (!open) setDeletingNote(false); }}
            onConfirm={() => void confirmDeleteNote()}
          />
        </>
      )}
    </div>
  );
}
