/**
 * AssignTopicsDialog — 放进主题（照原型 materials.js 的 `P.modals.assign`）。
 *
 * 一份资料只属于一个主题：单选「放进哪个主题」（没有「不放进任何主题」——没主题的资料都在固定主题「待整理」里，
 * 它也在列表里）。选中资料现在同在一个主题时预先选上它。确定时走移动语义落盘（moveBooksToTopic：从原主题摘掉再放进），
 * toast 可撤销（反向执行）。底部「新建主题」切到新建主题弹窗，搜索词带过去当标题。
 * 资料列表、整屏阅读、订阅收录（批 5）共用。
 *
 * NewTopicWithBooksDialog 是「新建主题并放入」：建一个带 book_ids 的主题，默认研究中，资料从原主题移过来。
 */

import { useMemo, useState } from 'react';
import { Check, Plus, Search } from '@/components/ui/icons';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { deleteFile } from '@/services/wiki/wikiService';
import { createTopicFile, isValidTopicTitle, titleRuleMessage } from '@/services/topics/createTopic';
import { moveBooksToTopic, revertBooksTopics } from '@/services/topics/setBooksTopics';
import { removeFolderTopic } from '@/services/topics/deleteTopic';
import { isWikiLayoutV2 } from '@/services/wiki/wikiLayoutFlag';
import { dropTopicIntros } from '@/services/topics/topicIntro';
import { useBookStore } from '@/stores/bookStore';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { DIALOG, FOOT, GHOST, BTN, NewTopicDialog, SUB, TITLE } from './TopicDialogs';
import { HOME_STATUS_ORDER, StatusDot, truncateTitle } from './topicVisuals';
import { useTranslation } from 'react-i18next';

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

/** 单选里「不放进任何主题」那一项的值 */

function AssignBody({ bookIds, onCancel, onNewTopic, onFinish }: {
  bookIds: string[];
  onCancel: () => void;
  onNewTopic: (title: string) => void;
  onFinish: (addedRels: string[]) => void;
}) {
  const { t } = useTranslation('topics');
  const root = useWikiStore(s => s.root);
  const index = useWikiIndexStore(s => s.index);
  const books = useBookStore(s => s.books);
  const bookTopics = useMemo(() => buildBookTopicIndex(index), [index]);
  // 预选只在打开那一刻算一次：之后索引刷新也不该把用户手上的选择冲掉。
  // 选中资料同在一个主题 → 那个主题；各在各处（或一时还没主题）→ 不预选
  const [pre] = useState<string | undefined>(() => {
    const homes = new Set(bookIds.map(id => bookTopics.get(id)?.[0]));
    const only = homes.size === 1 ? [...homes][0] : undefined;
    return only ?? undefined;
  });
  const [picked, setPicked] = useState<string | undefined>(pre);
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

  const submit = async () => {
    if (busy || picked === undefined) return;
    if (!root) return;
    setBusy(true);
    try {
      const target = picked;
      const changes = await moveBooksToTopic(root, bookIds, target);
      if (changes.length === 0) {
        toast(t('assign.noChange'));
        onFinish([]);
        return;
      }
      const moved = changes.some(change => change.rel !== target && change.removed.length > 0);
      const targetTitle = target ? truncateTitle(index.byRel.get(target)?.title ?? target, 12) : '';
      const message = target
        ? t(moved ? 'assign.movedFrom' : 'assign.added', { topic: targetTitle })
        : t('assign.removed');
      toast(message, {
        action: {
          label: t('undo'),
          onClick: () => { void revertBooksTopics(root, changes).catch(e => toast.error(e instanceof Error ? e.message : t('undoFailed'))); },
        },
      });
      onFinish(target && changes.some(change => change.rel === target) ? [target] : []);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('assign.failed'));
      setBusy(false);
    }
  };

  const option = (value: string, label: string, dot?: QuestionStatus) => {
    const on = picked === value;
    return (
      <button
        key={value || 'none'}
        type="button"
        role="radio"
        aria-checked={on}
        aria-label={label}
        onClick={() => setPicked(value)}
        className="flex min-h-9 w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-xs hover:bg-muted"
      >
        <RadioDot on={on} />
        {dot && <StatusDot status={dot} />}
        <span className="min-w-0 flex-1 truncate" title={label}>{label}</span>
      </button>
    );
  };

  return (
    <DialogContent showCloseButton={false} className={cn(DIALOG, 'flex max-h-[80vh] w-[460px] max-w-[calc(100%-2rem)] flex-col')}>
      <DialogTitle className={TITLE}>{t('assign.title')}</DialogTitle>
      <DialogDescription className={SUB}>
        {one
          ? t('assign.descriptionOne', { title: truncateTitle(one.title, 32) })
          : t('assign.descriptionMany')}
      </DialogDescription>
      <div className="px-5 pb-2">
        <label className="flex h-8 w-full items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 text-muted-foreground">
          <Search aria-hidden="true" className="size-3" />
          <input
            autoFocus
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder={t('assign.search')}
            aria-label={t('assign.search')}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
      </div>
      <div role="radiogroup" aria-label={t('assign.pickLabel')} className="max-h-[320px] min-h-0 overflow-auto px-3 pt-1 pb-2">
        {groups.length === 0 ? (
          <div className="py-5 text-center text-xs text-muted-foreground">{t('assign.noMatch')}</div>
        ) : groups.map(({ status, pages }) => (
          <div key={status} role="group" aria-label={STATUS_LABEL[status]}>
            <div className="px-2 pt-1.5 pb-0.5 text-meta text-muted-foreground">{STATUS_LABEL[status]}</div>
            {pages.map(page => option(page.rel, page.title, page.status as QuestionStatus))}
          </div>
        ))}
      </div>
      <div className={FOOT}>
        <Button variant="ghost" className={cn(GHOST, 'gap-1.5')} onClick={() => onNewTopic(query.trim())}>
          <Plus className="size-3" />{t('newTopic')}
        </Button>
        <span className="flex-1" />
        <Button variant="ghost" className={GHOST} onClick={onCancel}>{t('cancel')}</Button>
        <Button className={BTN} disabled={busy || picked === undefined} onClick={() => void submit()}>{t('confirm')}</Button>
      </div>
    </DialogContent>
  );
}

/** 单选圆点：与勾选框同尺寸 */
function RadioDot({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-full border',
        on ? 'border-primary' : 'border-foreground/20 bg-background',
      )}
    >
      {on && <span className="size-2 rounded-full bg-primary" />}
    </span>
  );
}

/** .cb：16px 勾选框 */
/** tone='ink'：勾上是黑底白勾（用户的选中态用黑灰、蓝色留给 AI 的地方用它）；缺省沿用品牌色 */
export function CheckBox({ on, tone = 'brand' }: { on: boolean; tone?: 'brand' | 'ink' }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'flex size-4 shrink-0 items-center justify-center rounded-xs border',
        tone === 'ink' ? 'text-background' : 'text-primary-foreground',
        on ? (tone === 'ink' ? 'border-foreground bg-foreground' : 'border-primary bg-primary') : 'border-foreground/20 bg-background',
      )}
    >
      {on && <Check className="size-2.5" />}
    </span>
  );
}

// i18n-exception: 默认状态是落盘的 frontmatter 值
export function NewTopicWithBooksDialog({ bookIds, initialTitle = '', initialStatus = '部分回答', onOpenChange, onCreated }: {
  /** 新主题要放进去的资料；null = 不开 */
  bookIds: string[] | null;
  initialTitle?: string;
  initialStatus?: QuestionStatus;
  onOpenChange: (open: boolean) => void;
  onCreated?: (rel: string) => void;
}) {
  const { t } = useTranslation('topics');
  const root = useWikiStore(s => s.root);
  const refreshTree = useWikiStore(s => s.refreshTree);

  const create = async (title: string, intro: string, status: QuestionStatus): Promise<boolean> => {
    if (!root || !bookIds) return false;
    if (!isValidTopicTitle(title)) {
      toast.error(titleRuleMessage());
      return false;
    }
    const refreshAll = async () => {
      await refreshTree();
      await useWikiIndexStore.getState().refresh();
    };
    try {
      // 新布局：归属是文件所在的文件夹，不写页头 book_ids，下面 moveBooksToTopic 把原文挪进去
      const folder = isWikiLayoutV2(root);
      const rel = await createTopicFile(root, title, status, folder ? [] : bookIds, { intro });
      // 单一归属：资料从原来的主题摘掉（新主题里已经写好，不再动它）
      const moved = await moveBooksToTopic(root, bookIds, rel);
      await refreshAll();
      onOpenChange(false);
      toast(t('assign.createdWith', { count: bookIds.length }), {
        action: {
          label: t('undo'),
          onClick: () => {
            void (async () => {
              try {
                // 先把原文挪回去再删主题：新布局删的是整个主题文件夹
                if (moved.length > 0) await revertBooksTopics(root, moved);
                if (folder) await removeFolderTopic(root, useWikiIndexStore.getState().index, rel);
                else await deleteFile(root, rel);
                await dropTopicIntros(root, [title]).catch(() => { /* 简介行删不掉不影响撤销 */ });
                useTopicPinsStore.getState().removeRel(root, rel);
                await refreshAll();
              } catch (e) {
                toast.error(e instanceof Error ? e.message : t('assign.undoCreateFailed'));
              }
            })();
          },
        },
      });
      onCreated?.(rel);
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : t('errors.createTopicFailed'));
      return false;
    }
  };

  return (
    <NewTopicDialog
      open={bookIds !== null}
      initialStatus={initialStatus}
      initialTitle={initialTitle}
      onOpenChange={onOpenChange}
      onCreate={create}
    />
  );
}
