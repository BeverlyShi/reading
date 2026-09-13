/**
 * AssignTopicsDialog — 放进主题（照原型 materials.js 的 `P.modals.assign`）。
 *
 * 一份资料可以同时放进多个主题：已经同时包含全部选中资料的主题预先勾上，取消勾选 = 从那个主题移出。
 * 确定时按差集落盘（setBooksTopics），toast 汇总并可撤销（反向执行）。底部「新建主题」切到新建主题弹窗，
 * 搜索词带过去当标题。资料列表、资料页、订阅收录（批 5）共用。
 *
 * NewTopicWithBooksDialog 是「新建主题并放入」：建一个带 book_ids 的主题，默认研究中。
 */

import { useMemo, useState } from 'react';
import { Check, Plus, Search } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { referencedBookIds } from '@/services/wiki/bookReference';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { deleteFile } from '@/services/wiki/wikiService';
import { createTopicFile, isValidTopicTitle, TITLE_RULE_MESSAGE } from '@/services/topics/createTopic';
import { revertBooksTopics, setBooksTopics } from '@/services/topics/setBooksTopics';
import { topicMaterialBookIds } from '@/services/topics/topicStats';
import { useBookStore } from '@/stores/bookStore';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { DIALOG, FOOT, GHOST, BTN, NewTopicDialog, SUB, TITLE } from './TopicDialogs';
import { HOME_STATUS_ORDER, StatusDot, truncateTitle } from './topicVisuals';

export function AssignTopicsDialog({ bookIds, onOpenChange, onDone }: {
  /** 要放进主题的资料；null = 不开 */
  bookIds: string[] | null;
  onOpenChange: (open: boolean) => void;
  /** 落盘完成（含「没有变化」、经由新建主题放入）后回调，参数是这次新放进的主题 rel */
  onDone?: (addedRels: string[]) => void;
}) {
  const [newTitle, setNewTitle] = useState<string | null>(null);
  const open = bookIds !== null;
  const close = () => { setNewTitle(null); onOpenChange(false); };

  return (
    <>
      <Dialog open={open && newTitle === null} onOpenChange={next => { if (!next) close(); }}>
        {open && newTitle === null && (
          <AssignBody
            bookIds={bookIds}
            onCancel={close}
            onNewTopic={title => setNewTitle(title)}
            onFinish={added => { close(); onDone?.(added); }}
          />
        )}
      </Dialog>
      <NewTopicWithBooksDialog
        bookIds={open && newTitle !== null ? bookIds : null}
        initialTitle={newTitle ?? ''}
        onOpenChange={next => { if (!next) close(); }}
        onCreated={rel => onDone?.([rel])}
      />
    </>
  );
}

function AssignBody({ bookIds, onCancel, onNewTopic, onFinish }: {
  bookIds: string[];
  onCancel: () => void;
  onNewTopic: (title: string) => void;
  onFinish: (addedRels: string[]) => void;
}) {
  const root = useWikiStore(s => s.root);
  const index = useWikiIndexStore(s => s.index);
  const books = useBookStore(s => s.books);
  const bookTopics = useMemo(() => buildBookTopicIndex(index), [index]);
  // 预勾选只在打开那一刻算一次：之后索引刷新也不该把用户手上的勾选冲掉
  const [pre] = useState(() => index.byType.question
    .filter(page => bookIds.every(id => (bookTopics.get(id) ?? []).includes(page.rel)))
    .map(page => page.rel));
  const [picked, setPicked] = useState<string[]>(pre);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);

  const one = bookIds.length === 1 ? books.find(book => book.id === bookIds[0]) : undefined;
  const q = query.trim().toLowerCase();
  const groups = HOME_STATUS_ORDER
    .map(status => ({
      status,
      pages: index.byType.question.filter(page => page.status === status && (!q || page.title.toLowerCase().includes(q))),
    }))
    .filter(group => group.pages.length > 0);

  const toggle = (rel: string) => setPicked(list => (list.includes(rel) ? list.filter(x => x !== rel) : [...list, rel]));

  const submit = async () => {
    if (busy) return;
    const add = picked.filter(rel => !pre.includes(rel));
    const remove = pre.filter(rel => !picked.includes(rel));
    if (add.length === 0 && remove.length === 0) {
      toast('没有变化');
      onFinish([]);
      return;
    }
    if (!root) return;
    setBusy(true);
    try {
      const changes = await setBooksTopics(root, bookIds, add, remove);
      const names = add.map(rel => `「${truncateTitle(index.byRel.get(rel)?.title ?? rel, 12)}」`).join('、');
      let message = add.length > 0
        ? `已放进${names}${remove.length > 0 ? `，并移出 ${remove.length} 个主题` : ''}`
        : `已从 ${remove.length} 个主题移出，资料还在`;
      const stillReferenced = remove.some(rel => {
        const page = index.byRel.get(rel);
        return !!page && referencedBookIds(page.linkNames).some(id => bookIds.includes(id));
      });
      if (stillReferenced) message += '（正文里还引用着它，仍会算在主题里）';
      toast(message, {
        action: {
          label: '撤销',
          onClick: () => { void revertBooksTopics(root, changes).catch(e => toast.error(e instanceof Error ? e.message : '撤销失败')); },
        },
      });
      onFinish(add);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '放进主题失败，请重试');
      setBusy(false);
    }
  };

  return (
    <DialogContent showCloseButton={false} className={cn(DIALOG, 'flex max-h-[80vh] w-[460px] max-w-[calc(100%-2rem)] flex-col')}>
      <DialogTitle className={TITLE}>放进主题</DialogTitle>
      <DialogDescription className={SUB}>
        {one ? `「${truncateTitle(one.title, 32)}」` : <>选中的 <b>{bookIds.length} 份资料</b></>}
        可以同时放进多个主题，资料本身始终只有一份。
      </DialogDescription>
      <div className="px-5 pb-2">
        <label className="flex h-8 w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-muted-foreground">
          <Search aria-hidden="true" className="size-3.5" />
          <input
            autoFocus
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder="搜索主题"
            aria-label="搜索主题"
            className="min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
      </div>
      <div className="max-h-[320px] min-h-0 overflow-auto px-3 pt-1 pb-2">
        {groups.length === 0 ? (
          <div className="py-5 text-center text-[13px] text-muted-foreground">没有匹配的主题</div>
        ) : groups.map(({ status, pages }) => (
          <div key={status} role="group" aria-label={STATUS_LABEL[status]}>
            <div className="px-2 pt-1.5 pb-0.5 text-[11px] text-muted-foreground">{STATUS_LABEL[status]}</div>
            {pages.map(page => {
              const on = picked.includes(page.rel);
              return (
                <button
                  key={page.rel}
                  type="button"
                  role="checkbox"
                  aria-checked={on}
                  aria-label={page.title}
                  onClick={() => toggle(page.rel)}
                  className="flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted"
                >
                  <CheckBox on={on} />
                  <StatusDot status={page.status as QuestionStatus} />
                  <span className="min-w-0 flex-1 truncate" title={page.title}>{page.title}</span>
                  <span className="text-[11px] text-muted-foreground tabular-nums">{topicMaterialBookIds(page, index, books).length} 份</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <div className={FOOT}>
        <Button variant="ghost" className={cn(GHOST, 'gap-1.5')} onClick={() => onNewTopic(query.trim())}>
          <Plus className="size-3.5" />新建主题
        </Button>
        <span className="flex-1" />
        <Button variant="ghost" className={GHOST} onClick={onCancel}>取消</Button>
        <Button className={BTN} disabled={busy} onClick={() => void submit()}>确定</Button>
      </div>
    </DialogContent>
  );
}

/** .cb：16px 勾选框 */
export function CheckBox({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-[4px] border text-primary-foreground',
        on ? 'border-primary bg-primary' : 'border-foreground/20 bg-background',
      )}
    >
      {on && <Check className="size-3" />}
    </span>
  );
}

export function NewTopicWithBooksDialog({ bookIds, initialTitle = '', initialStatus = '部分回答', onOpenChange, onCreated }: {
  /** 新主题要放进去的资料；null = 不开 */
  bookIds: string[] | null;
  initialTitle?: string;
  initialStatus?: QuestionStatus;
  onOpenChange: (open: boolean) => void;
  onCreated?: (rel: string) => void;
}) {
  const root = useWikiStore(s => s.root);
  const refreshTree = useWikiStore(s => s.refreshTree);

  const create = async (title: string, status: QuestionStatus): Promise<boolean> => {
    if (!root || !bookIds) return false;
    if (!isValidTopicTitle(title)) {
      toast.error(TITLE_RULE_MESSAGE);
      return false;
    }
    const refreshAll = async () => {
      await refreshTree();
      await useWikiIndexStore.getState().refresh();
    };
    try {
      const rel = await createTopicFile(root, title, status, bookIds);
      await refreshAll();
      onOpenChange(false);
      toast(`已新建主题并放入 ${bookIds.length} 份资料`, {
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
      onCreated?.(rel);
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '新建主题失败，请重试');
      return false;
    }
  };

  return (
    <NewTopicDialog
      open={bookIds !== null}
      initialStatus={initialStatus}
      initialTitle={initialTitle}
      bookIds={bookIds ?? undefined}
      onOpenChange={onOpenChange}
      onCreate={create}
    />
  );
}
