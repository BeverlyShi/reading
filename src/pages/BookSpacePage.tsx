import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, type Ref } from 'react';
import { ArrowLeft, BookOpen, ChevronRight, FileText, FolderOpen } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/ui/breadcrumb';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { ScrollArea } from '@/components/ui/scroll-area';
import { useBookStore } from '@/stores/bookStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { collectBookKnowledge } from '@/services/wiki/bookKnowledge';
import { cn } from '@/lib/utils';
import { WikiPage, type WikiPageNavigation } from './WikiPage';

/** 只组织现有资料和 wiki 关系；选中路径由导航栈保留，文档仍只有 WikiPage 持有。 */
export function BookSpacePage({ bookId, from, selectedRel, onSelectPage, onBack, onOpenBook, onOpenPage, navigationRef }: {
  bookId: string;
  /** 从哪个资料列表进来：面包屑第一段与返回按钮的文案跟着它走，缺省按全部资料 */
  from?: 'unclassified' | 'all';
  /** undefined 自动选首个来源；null 表示用户主动选中原文。 */
  selectedRel?: string | null;
  onSelectPage: (rel: string | null) => void;
  onBack: () => void;
  onOpenBook: (bookId: string) => void;
  onOpenPage: (rel: string) => void;
  navigationRef?: Ref<WikiPageNavigation>;
}) {
  const book = useBookStore(s => s.books.find(item => item.id === bookId));
  const booksLoading = useBookStore(s => s.loading);
  const booksError = useBookStore(s => s.error);
  const root = useWikiStore(s => s.root);
  const loadRoot = useWikiStore(s => s.loadRoot);
  const { index, loading } = useWikiIndex();
  const error = useWikiIndexStore(s => s.error);
  const indexedRoot = useWikiIndexStore(s => s.indexedRoot);
  const refresh = useWikiIndexStore(s => s.refresh);
  const listLabel = from === 'unclassified' ? '未归类' : '全部资料';
  const docRef = useRef<WikiPageNavigation>(null);
  const mounted = useRef(true);
  useEffect(() => { void loadRoot(); }, [loadRoot]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const groups = useMemo(() => collectBookKnowledge(index, bookId), [index, bookId]);
  const ready = !!root && indexedRoot === root && !loading && !error;
  useEffect(() => {
    if (selectedRel === undefined && ready) onSelectPage(groups[0].pages[0]?.rel ?? null);
  }, [groups, onSelectPage, ready, selectedRel]);
  const activeRel = selectedRel === undefined ? (ready ? groups[0].pages[0]?.rel ?? null : null) : selectedRel;

  const flush = useCallback(async () => {
    const saved = await (docRef.current?.flush() ?? Promise.resolve(true));
    if (!mounted.current || useWikiStore.getState().root !== root) return false;
    if (!saved) toast.error('正文保存失败，请重试后离开');
    return saved;
  }, [root]);
  useImperativeHandle(navigationRef, () => ({ flush }), [flush]);

  const selectPage = async (rel: string | null) => {
    if (rel === activeRel) return;
    if (await flush()) onSelectPage(rel);
  };
  const back = async () => { if (await flush()) onBack(); };

  if (!book) return (
    <div className="flex h-full flex-col items-center justify-center gap-4 text-sm text-muted-foreground">
      <p role={booksError ? 'alert' : 'status'}>{booksLoading ? '正在加载资料…' : booksError ? `资料读取失败，请返回${listLabel}重试。` : '这份资料已不存在。'}</p>
      <Button variant="outline" onClick={() => void back()}><ArrowLeft />返回{listLabel}</Button>
    </div>
  );

  return (
    <div className="flex h-full min-h-0 bg-background max-sm:flex-col">
      <aside aria-label="书籍空间目录" className="flex h-full w-[288px] shrink-0 flex-col border-r border-border/40 bg-muted max-sm:h-auto max-sm:max-h-[40%] max-sm:w-full max-sm:border-r-0 max-sm:border-b">
        <ScrollArea className="min-h-0 flex-1 px-3 pt-3 pb-5">
          <Collapsible defaultOpen>
            <CollapsibleTrigger className="group flex min-h-10 w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm font-medium hover:bg-background/60 focus-visible:outline-2 focus-visible:outline-ring">
              <ChevronRight className="size-3.5 shrink-0 transition-transform group-data-panel-open:rotate-90" />
              <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
              <span className="truncate" title={book.title}>{book.title}</span>
            </CollapsibleTrigger>
            <CollapsibleContent className="ml-3 border-l border-border/60 pl-2">
              <Button variant="ghost" className={cn('my-1 w-full justify-start text-[13px] font-normal', activeRel === null && 'bg-background')} aria-current={activeRel === null ? 'page' : undefined} onClick={() => void selectPage(null)}>
                <BookOpen className="size-4 text-muted-foreground" />原文
              </Button>
              {groups.map(group => (
                <Collapsible key={group.label} defaultOpen>
                  <CollapsibleTrigger className="group flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-background/60 focus-visible:outline-2 focus-visible:outline-ring">
                    <ChevronRight className="size-3.5 shrink-0 transition-transform group-data-panel-open:rotate-90" />
                    <span>{group.label}</span>
                    <span className="ml-auto text-xs tabular-nums text-muted-foreground">{ready ? group.pages.length : '—'}</span>
                  </CollapsibleTrigger>
                  <CollapsibleContent className="ml-3 border-l border-border/60 pl-2">
                    {ready && (group.pages.length ? group.pages.map(page => (
                      <Button key={page.rel} variant="ghost" className={cn('my-0.5 h-auto min-h-8 w-full justify-start py-2 text-[13px] font-normal', activeRel === page.rel && 'bg-background')} title={page.title} aria-current={activeRel === page.rel ? 'page' : undefined} onClick={() => void selectPage(page.rel)}>
                        <FileText className="size-3.5 shrink-0 text-muted-foreground" /><span className="truncate">{page.title}</span>
                      </Button>
                    )) : <p className="px-2 py-2 text-xs leading-relaxed text-muted-foreground">{group.type === 'source' ? '尚未整理内容总结' : `暂无关联${group.label}`}</p>)}
                  </CollapsibleContent>
                </Collapsible>
              ))}
            </CollapsibleContent>
          </Collapsible>
          {!root ? <p className="px-2 py-3 text-xs text-muted-foreground">尚未设置知识库目录，仍可阅读原文。</p>
            : error ? <div role="alert" className="px-2 py-3 text-xs text-muted-foreground">相关知识读取失败。<Button variant="link" size="sm" onClick={() => void refresh()}>重试</Button></div>
              : !ready ? <p role="status" className="px-2 py-3 text-xs text-muted-foreground">正在加载相关知识…</p>
                : index.readFailures.length > 0 ? <p role="status" className="px-2 py-3 text-xs text-muted-foreground">部分知识页读取失败，列表可能不完整。</p> : null}
        </ScrollArea>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col p-4 lg:p-6">
        <Breadcrumb aria-label="资料导航" className={cn('mx-auto mb-3 flex min-h-10 w-full shrink-0 items-center py-1', !(activeRel && root) && 'max-w-[800px]')}>
          <BreadcrumbList className="min-w-0 flex-nowrap">
            <BreadcrumbItem className="shrink-0">
              <BreadcrumbLink
                render={<button type="button" />}
                className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => void back()}
              >{listLabel}</BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator />
            <BreadcrumbItem className="min-w-0">
              <BreadcrumbPage className="truncate" title={book.title}>{book.title}</BreadcrumbPage>
            </BreadcrumbItem>
          </BreadcrumbList>
        </Breadcrumb>
        {activeRel && root ? (
          <Card className="min-h-0 flex-1 gap-0 rounded-lg py-0 shadow-none ring-border/40">
            <WikiPage key={`${root}:${activeRel}`} navigationRef={docRef} rel={activeRel} onBack={() => void back()} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />
          </Card>
        ) : (
          <Card className="mx-auto w-full max-w-[800px] rounded-lg shadow-none ring-border/40">
            <CardHeader><CardTitle className="text-xl leading-relaxed">{book.title}</CardTitle><p className="text-sm text-muted-foreground">{book.author}</p></CardHeader>
            <CardContent className="space-y-4">
              <p className="text-sm text-muted-foreground">原文保留完整阅读进度。内容总结、概念和实体整理后会显示在左侧目录。</p>
              {book.format === 'transcript' && !book.transcriptReady ? <p role="status" className="text-sm text-muted-foreground">转写完成后即可阅读原文。</p>
                : <Button onClick={() => onOpenBook(book.id)}><BookOpen />{book.progress?.progressPercent ? '继续阅读' : '阅读原文'}</Button>}
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}
