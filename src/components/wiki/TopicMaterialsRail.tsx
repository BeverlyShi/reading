import { BookOpen, FileText, Link2, Plus, X } from 'lucide-react';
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
  const sourceButton = (rel: string) => {
    const source = index.byRel.get(rel);
    return (
      <div key={rel} className="flex min-w-0 items-center gap-1 pl-4">
        <button type="button" title={rel} onClick={() => onOpenPage(rel)} className="flex min-w-0 flex-1 items-center gap-1 text-left text-[11px] text-primary hover:underline">
          <FileText className="h-3 w-3 shrink-0" /><span className="truncate">{source?.title ?? rel}</span>
        </button>
        {onInsertLink && source && <button type="button" title="插入引用" onClick={() => onInsertLink(source.rel)} className="h-5 w-5 shrink-0 rounded text-muted-foreground hover:bg-muted hover:text-foreground"><Link2 className="mx-auto h-3 w-3" /></button>}
      </div>
    );
  };

  return (
    <section className="rounded-xl border border-border bg-card p-3">
      <div className="flex items-center gap-2">
        <h2 className="flex-1 text-[13px] font-semibold">主题资料</h2>
        <span className="text-[11px] text-muted-foreground tabular-nums">{rows.length + sourceOnly.length}</span>
        <button type="button" title="关联资料" onClick={() => setAdding(value => !value)} className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"><Plus className="h-3.5 w-3.5" /></button>
      </div>
      {rows.length === 0 && sourceOnly.length === 0 && !adding && <p className="mt-3 text-[12px] leading-relaxed text-muted-foreground/70">还没有关联资料。可以从书库选择，或导入一份新资料。</p>}
      <div className="mt-2 space-y-2">
        {rows.map(({ book, id, sources }) => (
          <div key={id} className="rounded-lg border border-border/70 px-2.5 py-2">
            <div className="flex items-start gap-1.5">
              <div className="min-w-0 flex-1 text-[12px] font-medium"><span className="flex items-center gap-1.5"><BookOpen className="h-3 w-3 shrink-0" /><span className="truncate">{book?.title ?? `原书已不可用（${id}）`}</span></span></div>
              <button type="button" title={book ? `阅读《${book.title}》` : `原书已不在书库（${id}）`} disabled={!book} onClick={() => onOpenBook(id)} className="shrink-0 rounded px-1 text-[10px] text-primary hover:bg-muted disabled:cursor-default disabled:text-muted-foreground/50">阅读原文</button>
              <button type="button" title="解除关联" onClick={() => remove(id)} className="h-5 w-5 shrink-0 rounded text-muted-foreground/60 hover:bg-muted hover:text-foreground"><X className="mx-auto h-3 w-3" /></button>
            </div>
            {sources.length > 0 ? <div className="mt-1.5 space-y-0.5"><div className="pl-4 text-[10px] text-muted-foreground">来源页</div>{sources.map(sourceButton)}</div> : <p className="mt-1 pl-4 text-[10px] text-muted-foreground/70">暂无来源页，可先阅读原文。</p>}
          </div>
        ))}
        {sourceOnly.length > 0 && <div className="rounded-lg border border-border/70 px-2.5 py-2"><div className="text-[10px] text-muted-foreground">关联来源页</div><div className="mt-1.5 space-y-0.5">{sourceOnly.map(source => sourceButton(source.rel))}</div></div>}
        {linkedKnowledge.length > 0 && <div className="rounded-lg border border-border/70 px-2.5 py-2"><div className="text-[10px] text-muted-foreground">相关概念与实体</div><div className="mt-1.5 space-y-0.5">{linkedKnowledge.map(candidate => <div key={candidate.rel} className="flex min-w-0 items-center gap-1 pl-1"><button type="button" title={candidate.rel} onClick={() => onOpenPage(candidate.rel)} className="min-w-0 flex-1 truncate text-left text-[11px] text-primary hover:underline">{candidate.title}</button>{onInsertLink && <button type="button" title="插入引用" onClick={() => onInsertLink(candidate.rel)} className="h-5 w-5 shrink-0 rounded text-muted-foreground hover:bg-muted hover:text-foreground"><Link2 className="mx-auto h-3 w-3" /></button>}</div>)}</div></div>}
      </div>
      {adding && <div className="mt-2 rounded-lg border border-primary/20 bg-muted/30 p-2"><div className="mb-1 text-[11px] font-medium text-muted-foreground">从书库关联</div><div className="max-h-44 space-y-0.5 overflow-y-auto">{candidates.length === 0 ? <div className="px-1 py-1 text-[11px] text-muted-foreground/70">没有可添加的资料</div> : candidates.map(book => <button key={book.id} type="button" onClick={() => add(book.id)} className="w-full truncate rounded px-1.5 py-1 text-left text-[12px] hover:bg-muted">{book.title}</button>)}</div>{onImport && <button type="button" onClick={onImport} className="mt-2 w-full rounded-md border border-border px-2 py-1 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground">导入新资料</button>}</div>}
      {onCreateOutput && <button type="button" onClick={onCreateOutput} className="mt-3 w-full rounded-md border border-border px-2 py-1.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground">由当前文档生成输出</button>}
    </section>
  );
}
