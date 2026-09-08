import { BookOpen, ChevronRight, FileText, FolderOpen, Link2, MoreHorizontal, Plus, X } from 'lucide-react';
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentTitle, AttachmentTrigger } from '@/components/ui/attachment';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { ScrollArea } from '@/components/ui/scroll-area';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useMemo, useState } from 'react';
import { useBookStore } from '@/stores/bookStore';
import { buildNameIndex, resolveName } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import type { OpenPeek } from './peekContext';

/** 主题工作台左栏：书籍归属、旧来源链接和可直接引用的知识页共存。 */
export function TopicMaterialsRail({
  page, bookIds: bookIdsOverride, index, onChangeBookIds, onOpenBook, onOpenPage, onInsertLink, onImport, onCreateOutput,
}: {
  page: WikiPage;
  bookIds?: string[];
  index: WikiIndex;
  onChangeBookIds: (bookIds: string[]) => void;
  onOpenBook: (bookId: string) => void;
  onOpenPage: OpenPeek;
  onInsertLink?: (rel: string) => void;
  onImport?: () => void;
  onCreateOutput?: () => void;
}) {
  const books = useBookStore(s => s.books);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(true);
  const bookIds = bookIdsOverride ?? page.bookIds ?? [];
  const associated = useMemo(() => new Set(bookIds), [bookIds]);
  const names = useMemo(() => buildNameIndex(index), [index]);
  const linkedPages = useMemo(() => {
    const namesToResolve = [
      ...page.outLinks, ...page.relations.parent, ...page.relations.children,
      ...page.relations.related, ...page.relations.dependsOn, ...page.relations.conflictsWith,
      ...(index.backlinks.get(page.rel) ?? []),
    ];
    const out: WikiPage[] = [];
    const seen = new Set<string>();
    for (const name of namesToResolve) {
      const linked = index.byRel.get(name) ?? resolveName(names, name, page.type);
      if (!linked || linked.rel === page.rel || seen.has(linked.rel)) continue;
      seen.add(linked.rel);
      out.push(linked);
    }
    return out;
  }, [index, names, page]);
  const linkedSources = linkedPages.filter(candidate => candidate.type === 'source');
  const linkedKnowledge = linkedPages.filter(candidate => candidate.type === 'concept' || candidate.type === 'entity');
  const rows = bookIds.map(id => ({ book: books.find(book => book.id === id), id, sources: index.bookIdToSources.get(id) ?? [] }));
  const shownSources = useMemo(() => new Set(rows.flatMap(row => row.sources)), [rows]);
  const sourceOnly = linkedSources.filter(source => !shownSources.has(source.rel));
  const candidates = books.filter(book => !associated.has(book.id));

  const add = (id: string) => { onChangeBookIds([...bookIds, id]); setAdding(false); };
  const remove = (id: string) => onChangeBookIds(bookIds.filter(bookId => bookId !== id));
  const pageRels = [...new Set([...rows.flatMap(row => row.sources), ...sourceOnly.map(source => source.rel), ...linkedKnowledge.map(candidate => candidate.rel)])];
  const count = rows.length + pageRels.length;

  return (
    <section aria-label="主题资料">
      <Collapsible open={open} onOpenChange={setOpen}>
        <div className="flex items-center gap-1">
          <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-2 rounded-md py-2 text-left text-[13px] font-medium outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring" aria-label="主题资料">
            <ChevronRight className="size-3.5 shrink-0 text-muted-foreground transition-transform group-aria-expanded:rotate-90" />
            <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
            <span className="flex-1">主题资料</span>
            <Badge variant="secondary" className="h-5 px-1.5 text-[11px] font-normal tabular-nums" aria-label={`${count} 项资料`}>{count}</Badge>
          </CollapsibleTrigger>
          <Button variant="ghost" size="icon-xs" title="关联资料" aria-label="关联资料" aria-expanded={adding} onClick={() => { setAdding(value => !open || !value); setOpen(true); }}><Plus /></Button>
        </div>
        <CollapsibleContent>
          {count === 0 && !adding && <p className="px-2 py-3 text-xs leading-relaxed text-muted-foreground">还没有关联资料。可以从书库选择，或导入一份新资料。</p>}
          <div className="mt-2 space-y-2">
            {rows.map(({ book, id, sources }) => (
              <Attachment key={id} size="sm" className="w-full flex-nowrap rounded-lg border-border/50 bg-background/70">
                <BookOpen className="size-3.5 shrink-0 text-muted-foreground" />
                <AttachmentContent>
                  <AttachmentTitle className="leading-5">{book?.title ?? `原书已不可用（${id}）`}</AttachmentTitle>
                </AttachmentContent>
                <AttachmentTrigger title={book?.title ?? `原书已不可用（${id}）`} aria-label={sources.length > 0 ? `预览《${book?.title ?? id}》的来源页` : `阅读《${book?.title ?? id}》`} disabled={!book && sources.length === 0} onClick={() => sources.length > 0 ? onOpenPage(sources[0]) : onOpenBook(id)} />
                <AttachmentActions>
                  <DropdownMenu>
                    <DropdownMenuTrigger render={<AttachmentAction className="border-0" aria-label={`资料操作：${book?.title ?? id}`} title="更多操作" />}><MoreHorizontal /></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem aria-label={book ? `阅读《${book.title}》原文` : `原书已不在书库（${id}）`} disabled={!book} onClick={() => onOpenBook(id)}><BookOpen />阅读原文</DropdownMenuItem>
                      <DropdownMenuItem aria-label={`解除关联：${book?.title ?? id}`} onClick={() => remove(id)}><X />解除关联</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </AttachmentActions>
              </Attachment>
            ))}
            {pageRels.map(rel => {
              const linked = index.byRel.get(rel);
              return (
                <Attachment key={rel} size="sm" className="w-full flex-nowrap rounded-lg border-border/50 bg-background/70">
                  <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                  <AttachmentContent>
                    <AttachmentTitle className="leading-5">{linked?.title ?? rel}</AttachmentTitle>
                  </AttachmentContent>
                  <AttachmentTrigger title={linked?.title ?? rel} aria-label={`预览：${linked?.title ?? rel}`} onClick={() => onOpenPage(rel)} />
                  <AttachmentActions>
                    <DropdownMenu>
                      <DropdownMenuTrigger render={<AttachmentAction className="border-0" aria-label={`资料操作：${linked?.title ?? rel}`} title="更多操作" />}><MoreHorizontal /></DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem aria-label={`插入引用：${linked?.title ?? rel}`} disabled={!onInsertLink || !linked} onClick={() => onInsertLink?.(rel)}><Link2 />引用到文章</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </AttachmentActions>
                </Attachment>
              );
            })}
          </div>
          {adding && (
            <div className="mt-3 rounded-lg border border-border/60 bg-background/70 p-2">
              <div className="mb-1 text-[11px] font-medium text-muted-foreground">从书库关联</div>
              <ScrollArea className="h-44">
                <div className="space-y-0.5">{candidates.length === 0 ? <div className="px-1 py-1 text-[11px] text-muted-foreground">没有可添加的资料</div> : candidates.map(book => <button key={book.id} type="button" onClick={() => add(book.id)} className="w-full rounded px-1.5 py-1 text-left text-xs break-words hover:bg-muted">{book.title}</button>)}</div>
              </ScrollArea>
              {onImport && <Button variant="outline" size="sm" onClick={onImport} className="mt-2 w-full text-xs">导入新资料</Button>}
            </div>
          )}
        </CollapsibleContent>
      </Collapsible>
      {onCreateOutput && <Button variant="ghost" size="sm" onClick={onCreateOutput} className="mt-4 w-full text-xs text-muted-foreground">由当前文档生成输出</Button>}
    </section>
  );
}
