/**
 * LibraryPage — 书库 tab（问题导向知识库 · 批 1a）
 *
 * 两级：一级是主题文件夹网格（「未整理」固定占一格），二级是主题内的书目网格。
 * 一级头部管导入与新建主题（旧侧栏的两个图标搬到这里），主题卡的 ⋯ 菜单管重命名/删除；
 * 二级有面包屑与排序（添加时间 / 标题），书卡的动作见 BookCard。换主题除了书卡的 ⋯ 菜单，
 * 还有一条拖拽路径：按住书卡拖起，头部下方滑出「移动到」投放栏，松手落在主题 chip 上即移入。
 * 数据全部走既有通道（bookStore + bookService），wiki 那侧只读全库索引的 bookIdToSource。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ArrowUpDown, BookPlus, ChevronLeft, Folder, FolderPlus, Inbox, MoreHorizontal } from 'lucide-react';
import { BookCard } from '@/components/BookCard';
import { ConfirmDeleteDialog } from '@/components/ConfirmDeleteDialog';
import { InputDialog } from '@/components/InputDialog';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useCardDrag } from '@/hooks/useCardDrag';
import { useBookStore } from '@/stores/bookStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { useAgentShellStore } from '@/stores/agentShellStore';
import { createTopic, deleteTopic, getAllTopics, moveBookToTopic, renameTopic } from '@/services/bookService';
import { getPlaceholderColor } from '@/lib/cover';
import { cn } from '@/lib/utils';
import type { Book, Topic } from '@/types/book';

type SortOption = 'created' | 'title';

/** 投放栏里「未整理」那格的 drop id——真实 topic id 是 uuid，不会撞上 */
const INBOX_DROP_ID = '__inbox__';

const SORT_OPTIONS: Array<{ value: SortOption; label: string }> = [
  { value: 'created', label: '按添加时间' },
  { value: 'title', label: '按标题' },
];

/** 待确认的破坏性操作（删主题 / 移除书共用一枚确认弹窗） */
type Pending =
  | { kind: 'topic'; topic: Topic; count: number }
  | { kind: 'book'; book: Book };

/** 待输入的主题名（新建 / 重命名共用一枚输入弹窗） */
type NameEdit =
  | { kind: 'create' }
  | { kind: 'rename'; topic: Topic };

export function LibraryPage({ topicId, onOpenTopic, onBackToTopics, onOpenBook, onOpenWikiPage, onImport }: {
  /** undefined = 一级（主题网格）；string = 某主题；null = 未整理 */
  topicId?: string | null;
  onOpenTopic: (topicId: string | null) => void;
  onBackToTopics: () => void;
  onOpenBook: (bookId: string) => void;
  onOpenWikiPage: (rel: string) => void;
  onImport: () => void;
}) {
  const books = useBookStore(s => s.books);
  const loadBooks = useBookStore(s => s.loadBooks);
  const removeBook = useBookStore(s => s.removeBook);
  const patchBook = useBookStore(s => s.patchBook);
  const loadWikiRoot = useWikiStore(s => s.loadRoot);
  // 书 → 来源页：全库索引里的 bookIdToSource，wiki 根变化 / 窗口聚焦时跟着重建
  const { index: wikiIndex } = useWikiIndex();
  const [topics, setTopics] = useState<Topic[]>([]);
  const [sortBy, setSortBy] = useState<SortOption>('created');
  const [sortOpen, setSortOpen] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [nameEdit, setNameEdit] = useState<NameEdit | null>(null);

  useEffect(() => { void loadBooks(); }, [loadBooks]);
  useEffect(() => { void loadWikiRoot(); }, [loadWikiRoot]);

  // 全局 Agent 环境：书库没有锚点书、没有画布镜头（与旧书架页同一档）
  useEffect(() => {
    useAgentShellStore.getState().publishEnv({ kind: 'bookshelf', onImport });
    return () => useAgentShellStore.getState().clearEnv();
  }, [onImport]);

  const refreshTopics = useCallback(() => { getAllTopics().then(setTopics).catch(() => {}); }, []);
  // 主题随书变化刷新（导入后 AI 聚类可能长出新主题）
  useEffect(() => { refreshTopics(); }, [books, refreshTopics]);

  // ── 主题管理 ────────────────────────────────────────────────────────────
  // 主题名走 InputDialog 要（WKWebView 不支持 window.prompt）；失败时弹窗留着可重试
  const handleSubmitName = useCallback(async (name: string): Promise<boolean> => {
    if (!nameEdit) return true;
    if (nameEdit.kind === 'create') {
      try {
        const topic = await createTopic(name);
        refreshTopics();
        toast.success(`已新建主题「${topic.name}」· 把内容移进来吧`);
        return true;
      } catch (e) {
        toast.error(e instanceof Error ? e.message : '新建主题失败，请重试');
        return false;
      }
    }
    const topic = nameEdit.topic;
    if (name === topic.name) return true;
    try {
      await renameTopic(topic.id, name);
      refreshTopics();
      toast.success(topic.source === 'ai'
        ? `已改名为「${name}」· 此主题转为手动管理`
        : `已改名为「${name}」`);
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '改名失败，请重试');
      return false;
    }
  }, [nameEdit, refreshTopics]);

  // 删主题走服务层的降级逻辑：书回未整理并交还 AI，主题的派生数据由 Rust 侧一并清理
  const doDeleteTopic = useCallback(async (topic: Topic) => {
    const affected = books.filter(b => b.topicId === topic.id);
    try {
      await deleteTopic(topic.id);
      affected.forEach(b => patchBook(b.id, { topicId: null, topicSource: 'ai' }));
      refreshTopics();
      if (topicId === topic.id) onBackToTopics();
      toast.success(affected.length > 0
        ? `已删除主题「${topic.name}」· ${affected.length} 项内容回到未整理`
        : `已删除主题「${topic.name}」`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '删除主题失败，请重试');
    }
  }, [books, patchBook, refreshTopics, topicId, onBackToTopics]);

  const doRemoveBook = useCallback(async (book: Book) => {
    try {
      await removeBook(book.id);
      toast.success(`已移除《${book.title}》`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '移除失败，请重试');
    }
  }, [removeBook]);

  const handleMoveToTopic = useCallback(async (bookId: string, target: string | null) => {
    const book = books.find(b => b.id === bookId);
    if (!book || (book.topicId ?? null) === target) return; // 移回原处 = 无操作
    try {
      await moveBookToTopic(bookId, target);
      patchBook(bookId, { topicId: target, topicSource: 'user' });
      const name = target ? topics.find(t => t.id === target)?.name : null;
      toast.success(name ? `已移入「${name}」· 已钉住，AI 不会再挪动` : '已移回未整理');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : '移动失败，请重试');
    }
  }, [books, patchBook, topics]);

  // ── 视图数据 ────────────────────────────────────────────────────────────
  const inboxCount = useMemo(() => books.filter(b => b.topicId == null).length, [books]);

  const currentTopic = topicId ? topics.find(t => t.id === topicId) ?? null : null;
  const inTopic = topicId !== undefined;

  const shelfBooks = useMemo(() => {
    if (!inTopic) return [];
    const rows = books.filter(b => (b.topicId ?? null) === (topicId ?? null));
    return rows.sort((a, b) => sortBy === 'title'
      ? a.title.localeCompare(b.title, 'zh')
      : b.createdAt - a.createdAt);
  }, [books, inTopic, topicId, sortBy]);

  // 拖书换主题：投放目标就是下面那条「移动到」栏的 chip，落点交给 handleMoveToTopic
  const { dragging, hoverDropId, startDrag, wasDragged } = useCardDrag({
    onDrop: (dropId, bookId) => {
      const target = dropId === INBOX_DROP_ID ? null : dropId;
      void handleMoveToTopic(bookId, target);
    },
  });
  const draggingBook = dragging ? books.find(b => b.id === dragging.key) ?? null : null;

  return (
    <div className="flex flex-col h-full bg-background">
      {/* pt-8 让开 macOS overlay 标题栏的红绿灯 */}
      <div data-tauri-drag-region className="px-6 pt-8 pb-3 shrink-0 flex items-center gap-3">
        {inTopic ? (
          <>
            <button
              onClick={onBackToTopics}
              className="flex items-center gap-1 h-8 px-2 -ml-2 rounded-md text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
              <ChevronLeft className="h-4 w-4" />
              书库
            </button>
            <span className="text-muted-foreground/50">/</span>
            <h1 className="text-base font-bold min-w-0 truncate">
              {topicId === null ? '未整理' : currentTopic?.name ?? '主题'}
            </h1>
            <span className="text-xs text-muted-foreground/60 tabular-nums">{shelfBooks.length} 项</span>

            <Popover open={sortOpen} onOpenChange={setSortOpen}>
              <PopoverTrigger className="ml-auto flex items-center gap-1.5 h-8 px-2.5 rounded-lg text-[13px] font-semibold text-muted-foreground hover:text-foreground transition-colors">
                <ArrowUpDown className="h-3.5 w-3.5" />
                {SORT_OPTIONS.find(o => o.value === sortBy)?.label}
              </PopoverTrigger>
              <PopoverContent align="end" className="w-36 p-1.5">
                {SORT_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    onClick={() => { setSortBy(opt.value); setSortOpen(false); }}
                    className={cn(
                      'w-full text-left px-2 py-1.5 rounded-md text-[13px] transition-colors',
                      sortBy === opt.value
                        ? 'bg-primary/10 text-primary font-semibold'
                        : 'text-foreground hover:bg-muted',
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </PopoverContent>
            </Popover>
          </>
        ) : (
          <>
            <h1 className="text-base font-bold flex-1">书库</h1>
            <button
              onClick={onImport}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg bg-primary text-primary-foreground text-[13px] font-semibold hover:bg-primary/90 transition-colors"
            >
              <BookPlus className="h-3.5 w-3.5" />
              导入
            </button>
            <button
              onClick={() => setNameEdit({ kind: 'create' })}
              className="inline-flex items-center gap-1.5 h-8 px-3 rounded-lg border border-border text-[13px] font-semibold text-muted-foreground hover:text-foreground transition-colors"
            >
              <FolderPlus className="h-3.5 w-3.5" />
              新建主题
            </button>
          </>
        )}
      </div>

      {/* 「移动到」投放栏：拖起书卡才滑出，落点是各主题与「未整理」，当前所在处置灰 */}
      {inTopic && dragging && (
        <div className="mx-6 mb-1 shrink-0 flex items-center gap-2.5 overflow-x-auto rounded-xl border border-border/60 bg-muted/40 px-3 py-2.5 animate-in fade-in-0 slide-in-from-top-1 duration-150">
          <span className="shrink-0 text-xs font-semibold text-muted-foreground">移动到</span>
          {topics.map(t => (
            <MoveChip
              key={t.id}
              dropId={topicId === t.id ? null : t.id}
              icon={<Folder className="h-[15px] w-[15px] shrink-0" />}
              name={t.name}
              meta={topicId === t.id ? '当前' : `${books.filter(b => b.topicId === t.id).length} 项`}
              active={hoverDropId === t.id}
            />
          ))}
          <MoveChip
            dropId={topicId === null ? null : INBOX_DROP_ID}
            icon={<Inbox className="h-[15px] w-[15px] shrink-0" />}
            name="未整理"
            meta={topicId === null ? '当前' : `${inboxCount} 项`}
            active={hoverDropId === INBOX_DROP_ID}
            className="ml-auto"
          />
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto px-6 pb-10">
        {!inTopic ? (
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))' }}>
            {topics.map(topic => (
              <TopicFolder
                key={topic.id}
                name={topic.name}
                count={books.filter(b => b.topicId === topic.id).length}
                onOpen={() => onOpenTopic(topic.id)}
                onRename={() => setNameEdit({ kind: 'rename', topic })}
                onDelete={() => setPending({
                  kind: 'topic',
                  topic,
                  count: books.filter(b => b.topicId === topic.id).length,
                })}
              />
            ))}
            {/* 「未整理」固定占一格：topicId 为空的书兜底，不可重命名/删除 */}
            <TopicFolder
              name="未整理"
              icon={<Inbox className="h-5 w-5 shrink-0 text-muted-foreground/70" />}
              count={inboxCount}
              onOpen={() => onOpenTopic(null)}
            />
          </div>
        ) : shelfBooks.length === 0 ? (
          <div className="max-w-[420px] rounded-2xl border border-dashed border-border p-6 flex flex-col items-start gap-2">
            <div className="text-sm font-semibold">这里还没有内容</div>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              导入新内容，或在别的主题里用书卡的 ⋯ 菜单把书移过来。
            </p>
          </div>
        ) : (
          <div className="grid gap-4" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(150px, 1fr))' }}>
            {shelfBooks.map(book => (
              <div
                key={book.id}
                className={cn('transition-opacity', dragging?.key === book.id && 'opacity-40')}
              >
                <BookCard
                  book={book}
                  topics={topics}
                  sourceRel={wikiIndex.bookIdToSource.get(book.id) ?? null}
                  onRead={onOpenBook}
                  onOpenSummary={onOpenWikiPage}
                  onMoveToTopic={(id, target) => void handleMoveToTopic(id, target)}
                  onRemove={b => setPending({ kind: 'book', book: b })}
                  onPointerDown={e => startDrag(e, book.id)}
                  onClickCapture={e => { if (wasDragged()) { e.preventDefault(); e.stopPropagation(); } }}
                />
              </div>
            ))}
          </div>
        )}
      </div>

      <InputDialog
        open={nameEdit !== null}
        title={nameEdit?.kind === 'rename' ? '重命名主题' : '新建主题'}
        placeholder="主题名"
        defaultValue={nameEdit?.kind === 'rename' ? nameEdit.topic.name : ''}
        onSubmit={name => { void handleSubmitName(name).then(ok => { if (ok) setNameEdit(null); }); }}
        onCancel={() => setNameEdit(null)}
      />

      <ConfirmDeleteDialog
        open={pending !== null}
        title={pending?.kind === 'topic'
          ? `删除主题「${pending.topic.name}」？`
          : `移除《${pending?.kind === 'book' ? pending.book.title : ''}》？`}
        description={pending?.kind === 'topic'
          ? (pending.count > 0
            ? `主题下的 ${pending.count} 项内容会回到「未整理」，内容本身不会被删。`
            : '此操作不可恢复。')
          : '该书的摘录与划线将一并删除，此操作不可恢复。'}
        onOpenChange={v => { if (!v) setPending(null); }}
        onConfirm={() => {
          if (pending?.kind === 'topic') void doDeleteTopic(pending.topic);
          else if (pending?.kind === 'book') void doRemoveBook(pending.book);
          setPending(null);
        }}
      />

      {/* 跟手的 ghost：光标右下一点，斜一点点表示「拿起来了」 */}
      {dragging && draggingBook && (
        <div
          className="fixed z-50 pointer-events-none rounded-xl border border-border bg-white p-2 rotate-2 shadow-xl"
          style={{ left: dragging.x + 12, top: dragging.y + 12 }}
        >
          <div className="w-24 aspect-[2/3] rounded-md overflow-hidden bg-muted">
            {draggingBook.coverData ? (
              <img src={draggingBook.coverData} alt="" className="w-full h-full object-cover" />
            ) : (
              <div
                className="w-full h-full flex items-center justify-center"
                style={{ backgroundColor: getPlaceholderColor(draggingBook.title) }}
              >
                <span className="text-white text-2xl font-bold select-none">{draggingBook.title[0]}</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** 「移动到」栏的一格；dropId 为 null = 书现在就在这儿，置灰不收投放 */
function MoveChip({ dropId, icon, name, meta, active, className }: {
  dropId: string | null;
  icon: React.ReactNode;
  name: string;
  meta: string;
  active: boolean;
  className?: string;
}) {
  return (
    <div
      data-drop-id={dropId ?? undefined}
      title={name}
      className={cn(
        'shrink-0 flex items-center gap-2 h-10 px-3.5 rounded-[10px] border-[1.5px] border-dashed border-border bg-background text-[13px] font-semibold transition-colors',
        dropId === null && 'border-solid bg-muted text-muted-foreground/60',
        dropId !== null && active && 'border-solid border-primary bg-primary/10 text-primary',
        className,
      )}
    >
      {icon}
      <span className="max-w-[140px] truncate">{name}</span>
      <span className="text-[11px] font-normal text-muted-foreground tabular-nums">{meta}</span>
    </div>
  );
}

/** 主题文件夹卡：名称 + 内容数；带 ⋯ 菜单的才可重命名/删除（「未整理」不给） */
function TopicFolder({ name, count, icon, onOpen, onRename, onDelete }: {
  name: string;
  count: number;
  icon?: React.ReactNode;
  onOpen: () => void;
  onRename?: () => void;
  onDelete?: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div
      onClick={onOpen}
      title={name}
      className="group relative cursor-pointer flex items-center gap-3 rounded-xl border border-border bg-card px-4 py-3.5 hover:border-primary/30 hover:bg-muted/40 transition-colors"
    >
      {icon ?? <Folder className="h-5 w-5 shrink-0 text-muted-foreground/70" />}
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-semibold">{name}</div>
        <div className="text-[11px] text-muted-foreground tabular-nums">{count} 项</div>
      </div>
      {onRename && onDelete && (
        <div
          onClick={e => e.stopPropagation()}
          className={cn('shrink-0 transition-opacity', menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100')}
        >
          <Popover open={menuOpen} onOpenChange={setMenuOpen}>
            <PopoverTrigger
              title="更多"
              className="w-6 h-6 flex items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </PopoverTrigger>
            <PopoverContent align="end" className="w-32 p-1.5">
              <button
                onClick={() => { setMenuOpen(false); onRename(); }}
                className="w-full text-left px-2 py-1.5 rounded-md text-[13px] text-foreground hover:bg-muted transition-colors"
              >
                重命名
              </button>
              <button
                onClick={() => { setMenuOpen(false); onDelete(); }}
                className="w-full text-left px-2 py-1.5 rounded-md text-[13px] text-destructive hover:bg-destructive/10 transition-colors"
              >
                删除
              </button>
            </PopoverContent>
          </Popover>
        </div>
      )}
    </div>
  );
}
