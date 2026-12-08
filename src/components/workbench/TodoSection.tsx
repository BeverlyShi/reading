/**
 * TodoSection — 工作台首页左栏「待办」（照原型 .design/workbench-home 的 Main / LinkTopic / Empty 画板）。
 *
 * 数据在 todoStore（真源是 wiki 根的 `待办.md`，根由 App 级的 useTodoAutoComplete 设进来），这里只管界面：
 *   · 卡片顶部输入行：回车添加，输入法组字中的回车不算、空白不加。
 *   · 未完成行：复选框 + 文字（单行省略）+ 右侧。已关联 → 主题标签（状态点 + 状态名 + 主题名，点了进主题页）；
 *     链接解析不到主题 → 灰色「主题已删除」；未关联 → 悬停 / 聚焦才出现的「开始研究」安静款按钮。
 *     「⋯」菜单同样悬停才出：未关联给 开始研究 / 关联到已有主题… / 删除，已关联给 解除关联 / 删除。
 *   · 底部「已完成」折叠（开合记 localStorage）：灰勾（点了取消完成）+ 删除线文字 + 完成方式与日期。
 *
 * 「开始研究」：主题名 = 待办文字去掉开头的「研究」二字（去完为空用原文）。已有同名主题 → 直接关联它；
 * 名字不能当文件名 → 打开新建主题弹窗预填，让用户改；否则新建一个「待研究」主题并关联。
 * 新建的撤销 = 待办恢复原样 + 删掉刚建的空主题（待办已有新改动就不撤，主题也留着）。
 *
 * 写操作都可能抛 IO 错误，一律 toast.error；删除、关联类操作的 toast 带撤销（todoStore.restore）。
 */

import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown, ChevronRight, Ellipsis, FolderPlus, Link2, Plus, Trash2, Unlink } from '@/components/ui/icons';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { buildNameIndex } from '@/services/wiki/pageView';
import type { WikiPage } from '@/services/wiki/wikiIndex';
import { deleteFile } from '@/services/wiki/wikiService';
import { resolveTodoTopic, TODO_FILE_REL, type TodoItem } from '@/services/todos/todoFile';
import { createTopicFile, isValidTopicTitle, titleRuleMessage } from '@/services/topics/createTopic';
import { dropTopicIntros } from '@/services/topics/topicIntro';
import { useTodoStore, type TodoSnapshot } from '@/stores/todoStore';
import { useTopicPinsStore } from '@/stores/topicPinsStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { useWikiStore } from '@/stores/wikiStore';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { STATUS_DOT, STATUS_LABEL } from '@/components/wiki/wikiVisuals';
import { MENU_ITEM } from '@/components/topics/TopicActionsMenu';
import { NewTopicDialog } from '@/components/topics/TopicDialogs';
import { truncateTitle } from '@/components/topics/topicVisuals';
import { LinkTopicDialog } from './LinkTopicDialog';
import { useTranslation } from 'react-i18next';
import i18n, { currentUiLanguage } from '@/i18n';
import { useWikiStructure } from '@/hooks/data';
import { useListMotion } from '@/lib/listMotion';

/** 「已完成」折叠的开合（单机偏好，丢了无害） */
export const TODO_DONE_OPEN_KEY = 'wenji.todoDoneOpen';

function readDoneOpen(): boolean {
  try {
    return localStorage.getItem(TODO_DONE_OPEN_KEY) !== 'false';
  } catch {
    return true;
  }
}

function writeDoneOpen(open: boolean) {
  try {
    localStorage.setItem(TODO_DONE_OPEN_KEY, String(open));
  } catch {
    // 写不进去（隐私模式、配额满）就只记这一程
  }
}

/** 「开始研究」的主题名：去掉开头的「研究」二字及其后空白，去完为空用原文 */
export function topicTitleFromTodo(text: string): string {
  // i18n-exception: 匹配用户写的待办文字
  return text.replace(/^研究\s*/, '').trim() || text.trim();
}

/** YYYY-MM-DD → 月日（zh「10月2日」/ en「Oct 2」）。按本地日历日构造，不经 UTC 解析，免得时区把日子挪一天 */
export function formatDoneDate(date: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const locale = currentUiLanguage() === 'en' ? 'en' : 'zh-CN';
  return new Intl.DateTimeFormat(locale, { month: locale === 'en' ? 'short' : 'long', day: 'numeric' })
    .format(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function messageOf(e: unknown, fallback: string): string {
  return e instanceof Error ? e.message : fallback;
}

/** 撤销一步待办改动：盘上已有新改动就不盖 */
function undoTodo(snapshot: TodoSnapshot, after?: () => Promise<void>) {
  void (async () => {
    try {
      if (!await useTodoStore.getState().restore(snapshot)) {
        toast.error(i18n.t('workbench:todo.undoStale'));
        return;
      }
      await after?.();
    } catch (e) {
      toast.error(messageOf(e, i18n.t('workbench:todo.undoFailed')));
    }
  })();
}

async function refreshWiki() {
  await useWikiStore.getState().refreshTree();
  await useWikiIndexStore.getState().refresh();
}

// ── 小件 ────────────────────────────────────────────────────────────────────

const ROW_ACTIONS = 'flex shrink-0 items-center gap-1 transition-opacity duration-150';
/** 悬停 / 键盘聚焦这一行才出现；菜单开着、无悬停能力的设备常显 */
const HOVER_ONLY = 'opacity-0 group-hover/todo:opacity-100 group-focus-within/todo:opacity-100 [@media(hover:none)]:opacity-100';
const ICON_BTN = 'flex size-7 items-center justify-center rounded-lg text-muted-foreground outline-hidden hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-muted data-[popup-open]:text-foreground';

function TopicChip({ page, onOpen }: { page: WikiPage; onOpen: () => void }) {
  const { t } = useTranslation('workbench');
  const status = page.status as QuestionStatus;
  return (
    <button
      type="button"
      title={t('todo.openTopic', { title: page.title })}
      onClick={onOpen}
      className="inline-flex h-6 max-w-[260px] min-w-0 flex-[0_1_auto] items-center gap-1.5 rounded-full bg-muted px-2.5 text-meta text-muted-foreground outline-hidden hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-ring"
    >
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', STATUS_DOT[status])} />
      <span className="shrink-0">{STATUS_LABEL[status]}</span>
      <span aria-hidden="true" className="shrink-0 text-fg-5">·</span>
      <span className="min-w-0 truncate text-foreground">{page.title}</span>
      <ChevronRight aria-hidden="true" className="size-2.5 shrink-0 text-fg-4" />
    </button>
  );
}

function OpenRow({ item, topic, entering, onToggle, onStart, onLink, onUnlink, onRemove, onOpenTopic }: {
  item: TodoItem;
  /** 刚加进来的一行：150ms 淡入 */
  entering: boolean;
  /** 链接解析到的主题；有链接但解析不到 = 主题已删除 */
  topic: WikiPage | null;
  onToggle: () => void;
  onStart: () => void;
  onLink: () => void;
  onUnlink: () => void;
  onRemove: () => void;
  onOpenTopic: (rel: string) => void;
}) {
  const { t } = useTranslation('workbench');
  const [menuOpen, setMenuOpen] = useState(false);
  const linked = item.link !== null;

  return (
    <li data-flip-key={`open:${item.id}`} className={cn('group/todo flex min-h-11 items-center gap-2.5 border-b border-border-soft px-3.5 py-1.5 hover:bg-hover', entering && 'motion-enter')}>
      <button
        type="button"
        aria-label={t('todo.markDone', { text: item.text })}
        onClick={onToggle}
        className="size-4 shrink-0 rounded-xs border-[1.5px] border-foreground/25 bg-background outline-hidden hover:border-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      />
      <span title={item.text} className="min-w-0 flex-[1_1_auto] truncate text-xs leading-normal">{item.text}</span>

      {topic && <TopicChip page={topic} onOpen={() => onOpenTopic(topic.rel)} />}
      {linked && !topic && (
        <span className="inline-flex h-6 shrink-0 items-center rounded-full bg-muted px-2.5 text-meta text-muted-foreground">{t('todo.topicDeleted')}</span>
      )}

      <div className={cn(ROW_ACTIONS, !menuOpen && HOVER_ONLY)}>
        {!linked && (
          <button
            type="button"
            onClick={onStart}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-primary/10 px-2.5 text-xs text-primary outline-hidden hover:bg-primary/15 focus-visible:ring-2 focus-visible:ring-ring"
          >
            <FolderPlus aria-hidden="true" className="size-3" />
            {t('todo.startResearch')}
          </button>
        )}
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger
            aria-label={t('todo.moreFor', { text: item.text })}
            title={t('todo.more')}
            className={ICON_BTN}
          >
            <Ellipsis className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-auto min-w-[196px]">
            {linked ? (
              <DropdownMenuItem className={MENU_ITEM} onClick={onUnlink}>
                <Unlink className="size-3" />
                <span className="flex-1">{t('todo.unlink')}</span>
              </DropdownMenuItem>
            ) : (
              <>
                <DropdownMenuItem className={MENU_ITEM} onClick={onStart}>
                  <FolderPlus className="size-3" />
                  <span className="flex-1">{t('todo.startResearchNew')}</span>
                </DropdownMenuItem>
                <DropdownMenuItem className={MENU_ITEM} onClick={onLink}>
                  <Link2 className="size-3" />
                  <span className="flex-1">{t('todo.linkExisting')}</span>
                </DropdownMenuItem>
              </>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" className={MENU_ITEM} onClick={onRemove}>
              <Trash2 className="size-3" />
              <span className="flex-1">{t('todo.delete')}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </li>
  );
}

function DoneRow({ item, entering, onToggle }: { item: TodoItem; entering: boolean; onToggle: () => void }) {
  const { t } = useTranslation('workbench');
  const how = item.viaTopic ? t('todo.doneViaTopic') : t('todo.doneManually');
  return (
    <li data-flip-key={`done:${item.id}`} className={cn('flex min-h-10 items-center gap-2.5 rounded-lg py-1', entering && 'motion-enter')}>
      <button
        type="button"
        aria-label={t('todo.markUndone', { text: item.text })}
        onClick={onToggle}
        className="flex size-4 shrink-0 items-center justify-center rounded-xs bg-fg-4 text-background outline-hidden hover:bg-muted-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      >
        <Check aria-hidden="true" className="size-2.5" />
      </button>
      <span title={item.text} className="min-w-0 flex-[1_1_auto] truncate text-xs text-muted-foreground line-through">{item.text}</span>
      <span className="shrink-0 text-meta text-muted-foreground">
        {item.doneDate ? t('todo.doneWithDate', { how, date: formatDoneDate(item.doneDate) }) : how}
      </span>
    </li>
  );
}

function AddRow({ empty, onAdd }: { empty: boolean; onAdd: (text: string) => void }) {
  const { t } = useTranslation('workbench');
  const [draft, setDraft] = useState('');
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // 输入法组字时的回车是选词，不是提交（Safari 组字结束那一下 keyCode 还是 229）
    if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    if (!draft.trim()) return;
    onAdd(draft);
    setDraft('');
  };
  return (
    <label className="flex h-11 cursor-text items-center gap-2.5 border-b border-border-soft px-3.5 text-muted-foreground focus-within:bg-sidebar">
      <Plus aria-hidden="true" className="size-3.5 shrink-0" />
      <input
        aria-label={t('todo.newLabel')}
        value={draft}
        onChange={event => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={empty ? t('todo.placeholderEmpty') : t('todo.placeholder')}
        className="h-10 min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-fg-4"
      />
      {draft.trim() && <span aria-hidden="true" className="shrink-0 text-meta text-fg-4">{t('todo.enter')}</span>}
    </label>
  );
}

// ── 主体 ────────────────────────────────────────────────────────────────────

export function TodoSection({ onOpenTopic }: {
  /** 点主题标签进主题页（压栈，返回回工作台首页） */
  onOpenTopic: (rel: string) => void;
}) {
  const { t } = useTranslation('workbench');
  const status = useTodoStore(s => s.status);
  const items = useTodoStore(s => s.items);
  const error = useTodoStore(s => s.error);
  const root = useWikiStore(s => s.root);
  const chooseRoot = useWikiStore(s => s.chooseRoot);
  const index = useWikiStructure();
  const names = useMemo(() => buildNameIndex(index), [index]);

  const [doneOpen, setDoneOpen] = useState(readDoneOpen);
  /** 「⋯ → 关联到已有主题」正在给哪一条选 */
  const [linking, setLinking] = useState<string | null>(null);
  /** 「开始研究」要新建主题时弹新建主题窗（补简介、名字不合法的顺手改）：给哪一条、预填什么 */
  const [creating, setCreating] = useState<{ id: string; title: string } | null>(null);

  // 这条待办在弹窗开着时被删掉 / 外部改掉了，弹窗跟着关
  useEffect(() => {
    if (linking && !items.some(item => item.id === linking)) setLinking(null);
  }, [items, linking]);

  const open = items.filter(item => !item.done);
  const done = items.filter(item => item.done);
  // 增删、勾完成的小改动：新行淡入、下面的行 FLIP 补位；首次加载、外部整表改动不动
  const motionKeys = [...open.map(item => `open:${item.id}`), ...(doneOpen ? done.map(item => `done:${item.id}`) : [])];
  const { ref: listRef, entering } = useListMotion<HTMLDivElement>(motionKeys, { enabled: status === 'ready' });

  const run = (job: () => Promise<unknown>, fallback: string) => {
    void job().catch(e => toast.error(messageOf(e, fallback)));
  };

  const add = (text: string) => run(() => useTodoStore.getState().add(text), t('todo.addFailed'));
  const toggle = (id: string) => run(() => useTodoStore.getState().toggle(id), t('todo.saveFailed'));

  const remove = (item: TodoItem) => run(async () => {
    const snapshot = await useTodoStore.getState().remove(item.id);
    if (snapshot) toast(t('todo.deleted', { text: truncateTitle(item.text, 14) }), { action: { label: t('todo.undo'), onClick: () => undoTodo(snapshot) } });
  }, t('todo.deleteFailed'));

  const unlink = (id: string) => run(async () => {
    const snapshot = await useTodoStore.getState().unlink(id);
    if (snapshot) toast(t('todo.unlinked'), { action: { label: t('todo.undo'), onClick: () => undoTodo(snapshot) } });
  }, t('todo.unlinkFailed'));

  const linkExisting = (id: string, page: WikiPage, message: string) => run(async () => {
    const snapshot = await useTodoStore.getState().linkTopic(id, page.rel);
    if (snapshot) toast(message, { action: { label: t('todo.undo'), onClick: () => undoTodo(snapshot) } });
  }, t('todo.linkFailed'));

  /** 新建主题并关联；成功返回 true（新建弹窗据此关窗） */
  const createAndLink = async (id: string, title: string, intro: string, topicStatus: QuestionStatus): Promise<boolean> => {
    if (!root) return false;
    let rel: string;
    try {
      rel = await createTopicFile(root, title, topicStatus, [], { intro });
      await refreshWiki();
    } catch (e) {
      toast.error(messageOf(e, t('todo.createTopicFailed')));
      return false;
    }
    try {
      const snapshot = await useTodoStore.getState().linkTopic(id, rel);
      const name = truncateTitle(title, 14);
      if (!snapshot) {
        toast(t('todo.createdNotLinked', { name }));
        return true;
      }
      toast(t('todo.createdAndLinked', { name }), {
        action: {
          label: t('todo.undo'),
          onClick: () => undoTodo(snapshot, async () => {
            await deleteFile(root, rel);
            await dropTopicIntros(root, [title]).catch(() => { /* 简介行删不掉不影响撤销 */ });
            useTopicPinsStore.getState().removeRel(root, rel);
            await refreshWiki();
          }),
        },
      });
    } catch (e) {
      toast.error(messageOf(e, t('todo.linkFailed')));
    }
    return true;
  };

  const startResearch = (item: TodoItem) => {
    const title = topicTitleFromTodo(item.text);
    const lower = title.toLowerCase();
    const existing = index.byType.question.find(page => page.title.toLowerCase() === lower);
    if (existing) {
      linkExisting(item.id, existing, t('todo.linkedExisting', { title: truncateTitle(existing.title, 14) }));
      return;
    }
    // 新建主题都要写简介：带着待办文字打开新建弹窗，名字不合法的也在弹窗里改
    setCreating({ id: item.id, title });
  };

  const toggleDoneOpen = () => {
    const next = !doneOpen;
    setDoneOpen(next);
    writeDoneOpen(next);
  };

  let body;
  if (status === 'unavailable') {
    body = (
      <div className="flex flex-col items-start gap-2.5 px-4 pt-5 pb-[22px]">
        <p className="text-xs leading-prose">{t('todo.chooseRootFirst')}</p>
        <p className="text-meta leading-prose text-muted-foreground">{t('todo.chooseRootHint', { file: TODO_FILE_REL })}</p>
        <button
          type="button"
          onClick={() => { void chooseRoot().catch(e => toast.error(messageOf(e, t('todo.chooseRootFailed')))); }}
          className="mt-0.5 inline-flex h-7 items-center gap-1.5 rounded-lg bg-primary/10 px-2.5 text-xs text-primary hover:bg-primary/15"
        >
          <FolderPlus aria-hidden="true" className="size-3" />
          {t('todo.chooseRoot')}
        </button>
      </div>
    );
  } else if (status === 'error') {
    body = (
      <div role="alert" className="flex flex-col items-start gap-2.5 px-4 pt-5 pb-[22px]">
        <p className="text-xs leading-prose">{error ?? t('todo.loadFailedShort')}</p>
        <p className="text-meta leading-prose text-muted-foreground">{t('todo.loadFailedHint')}</p>
        <button
          type="button"
          onClick={() => void useTodoStore.getState().reload()}
          className="mt-0.5 inline-flex h-7 items-center rounded-md px-2.5 text-meta text-fg-2 hover:bg-muted hover:text-foreground"
        >
          {t('todo.retry')}
        </button>
      </div>
    );
  } else {
    const empty = status === 'ready' && items.length === 0;
    body = (
      <>
        <AddRow empty={empty} onAdd={add} />
        {empty && (
          <div className="flex flex-col gap-1.5 px-4 pt-5 pb-[22px]">
            <p className="text-xs leading-prose">{t('todo.emptyTitle')}</p>
            <p className="text-meta leading-prose text-muted-foreground">
              {t('todo.emptyHint')}
            </p>
          </div>
        )}
        {open.length > 0 && (
          <ul aria-label={t('todo.open')}>
            {open.map(item => (
              <OpenRow
                key={item.id}
                item={item}
                entering={entering.has(`open:${item.id}`)}
                topic={resolveTodoTopic(item.link, names)}
                onToggle={() => toggle(item.id)}
                onStart={() => startResearch(item)}
                onLink={() => setLinking(item.id)}
                onUnlink={() => unlink(item.id)}
                onRemove={() => remove(item)}
                onOpenTopic={onOpenTopic}
              />
            ))}
          </ul>
        )}
        {done.length > 0 && (
          <div className="px-3.5 pt-1 pb-1.5">
            <button
              type="button"
              // FLIP 的 key 只挂在叶子上（标题按钮、各行），不挂外层，免得父子各挪一遍叠成两倍位移
              data-flip-key="done-head"
              aria-expanded={doneOpen}
              onClick={toggleDoneOpen}
              className="inline-flex h-8 items-center gap-1.5 rounded-md text-meta text-muted-foreground outline-hidden hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              {doneOpen ? <ChevronDown aria-hidden="true" className="size-3" /> : <ChevronRight aria-hidden="true" className="size-3" />}
              {t('todo.done')}
            </button>
            {doneOpen && (
              <ul aria-label={t('todo.done')} className="flex flex-col">
                {done.map(item => <DoneRow key={item.id} item={item} entering={entering.has(`done:${item.id}`)} onToggle={() => toggle(item.id)} />)}
              </ul>
            )}
          </div>
        )}
      </>
    );
  }

  return (
    <section aria-labelledby="workbench-todo-heading" className="flex min-w-0 flex-[3_1_460px] flex-col gap-2.5">
      <div className="flex h-6 items-center gap-2">
        <h2 id="workbench-todo-heading" className="text-sm font-semibold">{t('todo.title')}</h2>
      </div>
      <div ref={listRef} className="overflow-hidden rounded-xl border border-border bg-card shadow-card">
        {body}
      </div>

      <LinkTopicDialog
        open={linking !== null}
        index={index}
        onOpenChange={next => { if (!next) setLinking(null); }}
        onPick={page => {
          const id = linking;
          setLinking(null);
          if (id) linkExisting(id, page, t('todo.linked', { title: truncateTitle(page.title, 14) }));
        }}
      />
      <NewTopicDialog
        open={creating !== null}
        // i18n-exception: 状态是落盘的 frontmatter 值
        initialStatus="未解答"
        initialTitle={creating?.title ?? ''}
        onOpenChange={next => { if (!next) setCreating(null); }}
        onCreate={async (title, intro, topicStatus) => {
          if (!creating) return false;
          if (!isValidTopicTitle(title)) {
            toast.error(titleRuleMessage());
            return false;
          }
          const ok = await createAndLink(creating.id, title, intro, topicStatus);
          if (ok) setCreating(null);
          return ok;
        }}
      />
    </section>
  );
}
