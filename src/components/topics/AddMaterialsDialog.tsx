/**
 * AddMaterialsDialog — 主题工作区的「添加资料」（照原型 topic.js 的 `P.modals.pick`）。
 *
 * 从已有资料里挑：未归类在前，已经在别的主题里的在后（资料始终只有一份，加进来只是多一个归属）。
 * 本主题里已有的不列。落盘由调用方走打开中文档的写入链路，这里只报勾了哪些。
 */

import { useMemo, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { cn } from '@/lib/utils';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import type { WikiIndex } from '@/services/wiki/wikiIndex';
import type { Book } from '@/types/book';
import { useBookStore } from '@/stores/bookStore';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { CheckBox } from './AssignTopicsDialog';
import { BTN, DIALOG, FOOT, GHOST, SUB, TITLE } from './TopicDialogs';
import { FormatTile, truncateTitle } from './topicVisuals';

export function AddMaterialsDialog({ open, topicTitle, topicRel, existingBookIds, index, onOpenChange, onImport, onConfirm }: {
  open: boolean;
  topicTitle: string;
  topicRel: string;
  /** 本主题已有的资料：不进候选 */
  existingBookIds: string[];
  index: WikiIndex;
  onOpenChange: (open: boolean) => void;
  /** 主题内导入（导入结果直接放进当前主题） */
  onImport: () => void;
  onConfirm: (bookIds: string[]) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open && (
        <PickBody
          topicTitle={topicTitle}
          topicRel={topicRel}
          existingBookIds={existingBookIds}
          index={index}
          onCancel={() => onOpenChange(false)}
          onImport={onImport}
          onConfirm={onConfirm}
        />
      )}
    </Dialog>
  );
}

function PickBody({ topicTitle, topicRel, existingBookIds, index, onCancel, onImport, onConfirm }: {
  topicTitle: string;
  topicRel: string;
  existingBookIds: string[];
  index: WikiIndex;
  onCancel: () => void;
  onImport: () => void;
  onConfirm: (bookIds: string[]) => void;
}) {
  const books = useBookStore(s => s.books);
  const bookTopics = useMemo(() => buildBookTopicIndex(index), [index]);
  const [picked, setPicked] = useState<string[]>([]);
  const [query, setQuery] = useState('');

  const q = query.trim().toLowerCase();
  const existing = new Set(existingBookIds);
  const topicCount = (bookId: string) => (bookTopics.get(bookId) ?? []).filter(rel => rel !== topicRel).length;
  const candidates = books.filter(book => !existing.has(book.id) && (!q || book.title.toLowerCase().includes(q)));
  const unclassified = candidates.filter(book => topicCount(book.id) === 0);
  const elsewhere = candidates.filter(book => topicCount(book.id) > 0);

  const toggle = (id: string) => setPicked(list => (list.includes(id) ? list.filter(x => x !== id) : [...list, id]));

  const row = (book: Book) => {
    const on = picked.includes(book.id);
    const count = topicCount(book.id);
    return (
      <button
        key={book.id}
        type="button"
        role="checkbox"
        aria-checked={on}
        aria-label={book.title}
        onClick={() => toggle(book.id)}
        className="flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted"
      >
        <CheckBox on={on} />
        <FormatTile format={book.format} />
        <span className="min-w-0 flex-1 truncate" title={book.title}>{book.title}</span>
        {count > 0 && <span className="shrink-0 text-[11px] text-muted-foreground">在 {count} 个主题</span>}
      </button>
    );
  };

  return (
    <DialogContent showCloseButton={false} className={cn(DIALOG, 'flex max-h-[80vh] w-[540px] max-w-[calc(100%-2rem)] flex-col')}>
      <DialogTitle className={TITLE}>添加资料到「{truncateTitle(topicTitle, 16)}」</DialogTitle>
      <DialogDescription className={SUB}>从已有资料里挑；已经在别的主题里的也能加，资料始终只有一份。</DialogDescription>
      <div className="px-5 pb-2">
        <label className="flex h-8 w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-muted-foreground">
          <Search aria-hidden="true" className="size-3.5" />
          <input
            autoFocus
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="搜索资料"
            aria-label="搜索资料"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
      </div>
      <div className="max-h-[340px] min-h-0 overflow-auto px-3 pt-1 pb-2">
        {unclassified.length > 0 && (
          <div role="group" aria-label="未归类">
            <div className="px-2 pt-1.5 pb-0.5 text-[11px] text-muted-foreground">未归类 · {unclassified.length}</div>
            {unclassified.map(row)}
          </div>
        )}
        {elsewhere.length > 0 && (
          <div role="group" aria-label="已在其他主题">
            <div className="px-2 pt-1.5 pb-0.5 text-[11px] text-muted-foreground">已在其他主题</div>
            {elsewhere.map(row)}
          </div>
        )}
        {candidates.length === 0 && <div className="py-5 text-center text-[13px] text-muted-foreground">没有可添加的资料</div>}
      </div>
      <div className={FOOT}>
        <Button variant="ghost" className={cn(GHOST, 'gap-1.5')} onClick={onImport}>
          <Download className="size-3.5" />导入新资料
        </Button>
        <span className="flex-1" />
        <Button variant="ghost" className={GHOST} onClick={onCancel}>取消</Button>
        <Button className={BTN} disabled={picked.length === 0} onClick={() => onConfirm(picked)}>
          添加{picked.length > 0 ? ` ${picked.length} 份` : ''}
        </Button>
      </div>
    </DialogContent>
  );
}
