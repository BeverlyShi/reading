/**
 * WikiPage — wiki 页面（wiki 区域 · 批 1，版面见批 2b，无模式编辑见编辑器批 3）
 *
 * 没有「编辑」按钮：页面打开就是可写的，点哪儿光标就落哪儿（Notion/飞书那种无模式编辑）。
 * 正文位置放的是常驻编辑器，外面那圈版面（页头、元信息、关系图、审查条）照旧由
 * WikiReadingView 出。另留一个「源码」逃生口切成纯 textarea，改的仍是同一份正文草稿。
 *
 * 读-改-存-审那一整套在 useWikiDocument 里（预览栏共用同一只钩子），这一层只多两件事：
 * 源码模式（预览栏不给这个开关）与全局 dirty（wikiStore 的 dirty 是单值，只由主栏管）。
 */

import { useCallback, useEffect, useMemo, useRef, useState, useImperativeHandle, type ComponentProps, type Ref } from 'react';
import { ChevronLeft, Code2, Eye } from 'lucide-react';
import { buildNameIndex } from '@/services/wiki/pageView';
import { pageTypeOf } from '@/services/wiki/wikiIndex';
import { useBookStore } from '@/stores/bookStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { WikiEditor, type WikiEditorHandle } from '@/components/wiki/WikiEditor';
import { WikiReadingView } from '@/components/wiki/WikiReadingView';
import { useOpenPeekOrNavigate } from '@/components/wiki/peekContext';
import { SAVE_LABEL, useWikiDocument } from '@/components/wiki/useWikiDocument';
import { cn } from '@/lib/utils';
import { isMac } from '@/lib/platform';
import { TopicMaterialsRail } from '@/components/wiki/TopicMaterialsRail';
import { useTopicDraftIndex } from '@/components/wiki/useTopicDraftIndex';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { toast } from 'sonner';
import { moveTopicMaterials } from '@/services/wiki/topicMaterials';

/**
 * 编辑器外面这一薄层只为拿到「开预览栏」：节点在 WikiPage 里构造，却渲染在 WikiPageShell 的
 * 栏区子树里，context 只有站在那个位置才读得到。于是正文里的 `[[链接]]` 宽屏点开一栏（与
 * 只读态一致），窄屏（外壳不给 provider）照旧整页跳转。
 */
function EditorSlot({ onOpenPage, ...rest }: ComponentProps<typeof WikiEditor>) {
  const openLink = useOpenPeekOrNavigate(onOpenPage);
  return <WikiEditor {...rest} onOpenPage={openLink} />;
}

export interface WikiPageNavigation {
  flush: () => Promise<boolean>;
}

export function WikiPage({ navigationRef, rel, onBack, onOpenTopicsRoot, onOpenPage, onOpenBook, onImport, importEvent, onImportConsumed }: {
  navigationRef?: Ref<WikiPageNavigation>;
  rel: string;
  onBack: () => void;
  onOpenTopicsRoot?: () => void;
  /** 正文里的 wiki 链接、元信息里的关联页都走它跳转 */
  onOpenPage: (rel: string) => void;
  /** 来源页背后的书：页头「回原文」与关系图上的书籍 chip 走它开整屏阅读页 */
  onOpenBook: (bookId: string) => void;
  /** 主题工作台左栏导入入口；普通 wiki 页不使用 */
  onImport?: (folderId: string | null) => void;
  /** 当前主题发起的导入结果；由文档自身安全合并进 book_ids */
  importEvent?: { id: number; root: string; rel: string; ids: string[]; folderId?: string | null };
  onImportConsumed?: (id: number) => void;
}) {
  const setDirty = useWikiStore(s => s.setDirty);
  const root = useWikiStore(s => s.root);
  // 编辑器的 NodeView 要靠它认 `[[链接]]`：与阅读态同一份索引，两态判断口径一致
  const { index } = useWikiIndex();
  const names = useMemo(() => buildNameIndex(index), [index]);

  const doc = useWikiDocument(rel);
  useImperativeHandle(navigationRef, () => ({ flush: doc.flush }), [doc.flush]);
  const { content, draft, setDraft, setBookIds, materials, setMaterials, flush, loading, error, editorKey, editable, review, saveState } = doc;
  const page = index.byRel.get(rel);
  const books = useBookStore(state => state.books);
  const loadBooks = useBookStore(state => state.loadBooks);
  // 应用默认从主题页启动，引用资料不能依赖用户先访问一次资料库。
  useEffect(() => { void loadBooks().catch(() => toast.error('资料库读取失败，请重新打开主题重试')); }, [loadBooks]);
  const displayIndex = useTopicDraftIndex(index, rel,
    page?.type === 'question' && !loading && !error && editable ? doc.fullText : null);
  const displayPage = displayIndex.byRel.get(rel);
  const topicBookIds = useMemo(() => displayPage?.bookIds ?? [], [displayPage?.bookIds]);
  const [source, setSource] = useState(false);
  const editorRef = useRef<WikiEditorHandle>(null);
  const consumedImportIds = useRef(new Set<number>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const changeTopicBooks = useCallback((bookIds: string[]) => {
    const next = [...new Set(bookIds)];
    setBookIds(next);
  }, [setBookIds]);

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

  const openReferencedBook = (bookId: string) => {
    void flush().then(ok => {
      if (!mounted.current || !root || useWikiStore.getState().root !== root) return;
      if (ok) onOpenBook(bookId);
      else toast.error('正文保存失败，请重试后阅读原文');
    });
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
            review={review}
            editor={editable ? editor : undefined}
            breadcrumb={page?.type === 'question' && onOpenTopicsRoot ? (
              <Breadcrumb aria-label="主题导航" className="mb-3">
                <BreadcrumbList className="flex-nowrap">
                  <BreadcrumbItem className="shrink-0">
                    <BreadcrumbLink
                      render={<button type="button" />}
                      className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => {
                        void flush().then(ok => {
                          if (!mounted.current || !root || useWikiStore.getState().root !== root) return;
                          if (ok) onOpenTopicsRoot();
                          else toast.error('正文保存失败，请重试后返回主题');
                        });
                      }}
                    >
                      主题
                    </BreadcrumbLink>
                  </BreadcrumbItem>
                  <BreadcrumbSeparator />
                  <BreadcrumbItem className="min-w-0">
                    <BreadcrumbPage className="truncate" title={page.title}>{page.title}</BreadcrumbPage>
                  </BreadcrumbItem>
                </BreadcrumbList>
              </Breadcrumb>
            ) : undefined}
            left={displayPage?.type === 'question' ? (openLink, focusedRel) => (
              <TopicMaterialsRail
                page={displayPage}
                index={displayIndex}
                bookIds={topicBookIds}
                focusedRel={focusedRel}
                materials={materials}
                onChangeMaterials={setMaterials}
                disabled={!editable || loading || !!error}
                onChangeBookIds={changeTopicBooks}
                onOpenBook={bookId => {
                  void flush().then(ok => {
                    if (!mounted.current || !root || useWikiStore.getState().root !== root) return;
                    if (ok) onOpenBook(bookId);
                    else toast.error('正文保存失败，请重试后阅读原文');
                  });
                }}
                onOpenPage={openLink}
                onInsertLink={target => editorRef.current?.insertWikiLink(target)}
                onImport={onImport}
              />
            ) : undefined}
          />
        )}
      </div>
    </div>
  );
}
