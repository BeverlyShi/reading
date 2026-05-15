import { useState, useMemo, useEffect, useCallback } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { BookCard } from "@/components/BookCard";
import { ImportCard } from "@/components/ImportCard";
import { useBookStore } from "@/stores/bookStore";
import { pickEpubFiles } from "@/services/fileService";
import type { SortOption } from "@/types/book";
import { BookMarked, Loader2, Plus, SearchX, Settings } from "lucide-react";

interface BookshelfPageProps {
  onOpenBook: (id: string) => void;
  onOpenVocabulary: () => void;
}

export function BookshelfPage({ onOpenBook, onOpenVocabulary }: BookshelfPageProps) {
  const { books, loading, loadBooks, importBooks, removeBook } = useBookStore();
  const [search, setSearch] = useState("");
  const [sortBy, setSortBy] = useState<SortOption>("recent");
  const [importing, setImporting] = useState(false);

  useEffect(() => { loadBooks(); }, [loadBooks]);

  const filtered = useMemo(() => {
    let result = [...books];

    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter(
        b => b.title.toLowerCase().includes(q) || b.author.toLowerCase().includes(q)
      );
    }

    result.sort((a, b) => {
      switch (sortBy) {
        case "recent": {
          const at = a.progress?.lastReadAt?.getTime() ?? 0;
          const bt = b.progress?.lastReadAt?.getTime() ?? 0;
          return bt !== at ? bt - at : b.createdAt.getTime() - a.createdAt.getTime();
        }
        case "created": return b.createdAt.getTime() - a.createdAt.getTime();
        case "title":   return a.title.localeCompare(b.title, "zh");
        case "progress":
          return (b.progress?.progressPercent ?? 0) - (a.progress?.progressPercent ?? 0);
        default: return 0;
      }
    });

    return result;
  }, [books, search, sortBy]);

  const handleImport = useCallback(async () => {
    const sources = await pickEpubFiles();
    if (!sources.length) return;
    setImporting(true);
    try {
      const results = await importBooks(sources);
      const added   = results.filter(r => r.book).length;
      const dupes   = results.filter(r => r.error === 'DUPLICATE').length;
      const failed  = results.filter(r => r.error === 'PARSE_FAILED').length;
      if (added  > 0) toast.success(`已导入 ${added} 本书籍`);
      if (dupes  > 0) toast.warning(`${dupes} 本书籍已在书架中`);
      if (failed > 0) toast.error(`${failed} 本书籍解析失败`);
    } catch {
      toast.error("导入失败，请重试");
    } finally {
      setImporting(false);
    }
  }, [importBooks]);

  const handleOpen = useCallback((id: string) => {
    onOpenBook(id);
  }, [onOpenBook]);

  const handleEdit = useCallback((_id: string) => {
    // open edit dialog — to be implemented
  }, []);

  const isEmpty = !loading && books.length === 0 && !search.trim();

  return (
    <div className="flex flex-col h-screen bg-background select-none">
      {/* Title bar */}
      <div
        data-tauri-drag-region
        className="h-11 flex items-center justify-center relative shrink-0 border-b border-border/40"
      >
        <div className="absolute left-4 flex gap-1.5 items-center">
          <div className="w-3 h-3 rounded-full bg-[#ff5f57]" />
          <div className="w-3 h-3 rounded-full bg-[#febc2e]" />
          <div className="w-3 h-3 rounded-full bg-[#28c840]" />
        </div>
        <span className="text-sm font-medium text-foreground/80">我的书架</span>
        <div className="absolute right-3 flex items-center gap-1">
          <Tooltip>
            <TooltipTrigger render={
              <Button variant="ghost" size="icon" className="h-7 w-7" onClick={onOpenVocabulary} />
            }>
              <BookMarked className="h-[15px] w-[15px]" />
            </TooltipTrigger>
            <TooltipContent side="bottom">词库</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon" className="h-7 w-7" />}>
              <Settings className="h-[15px] w-[15px]" />
            </TooltipTrigger>
            <TooltipContent side="bottom">设置</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* Toolbar */}
      <div className="px-6 py-3 flex items-center gap-3 shrink-0 border-b border-border/40">
        <Button
          size="sm"
          className="shrink-0 h-8"
          onClick={handleImport}
          disabled={importing}
        >
          {importing
            ? <Loader2 className="h-4 w-4 mr-1 animate-spin" />
            : <Plus className="h-4 w-4 mr-1" />}
          导入书籍
        </Button>
        <Input
          placeholder="搜索书名或作者…"
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="max-w-56 h-8 text-sm"
        />
        <div className="ml-auto">
          <Select value={sortBy} onValueChange={v => setSortBy(v as SortOption)}>
            <SelectTrigger className="w-28 h-8 text-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="recent">最近阅读</SelectItem>
              <SelectItem value="created">导入时间</SelectItem>
              <SelectItem value="title">书名</SelectItem>
              <SelectItem value="progress">进度</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Content */}
      <ScrollArea className="flex-1">
        {loading && books.length === 0 ? (
          <div className="flex items-center justify-center mt-24 text-muted-foreground gap-2">
            <Loader2 className="h-5 w-5 animate-spin" />
            <span className="text-sm">加载中…</span>
          </div>
        ) : filtered.length === 0 && search.trim() ? (
          <div className="flex flex-col items-center justify-center gap-3 mt-24 text-muted-foreground">
            <SearchX className="h-10 w-10 opacity-30" />
            <p className="text-sm">没有找到「{search}」相关的书籍</p>
          </div>
        ) : (
          <div className="p-6 grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-x-3 gap-y-5">
            {filtered.map(book => (
              <BookCard
                key={book.id}
                book={book}
                onOpen={handleOpen}
                onEdit={handleEdit}
                onRemove={removeBook}
              />
            ))}
            {!search.trim() && (
              <ImportCard onClick={handleImport} isEmpty={isEmpty} />
            )}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}
