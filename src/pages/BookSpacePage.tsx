/**
 * BookSpacePage — 资料页：从「未归类 / 全部资料」打开，没有主题上下文（照原型 pages.js 的 `P.views.material`）。
 *
 * 头部：面包屑「主题 › 全部资料 / 未归类 › 标题」、阅读、⋯；下一行「所在主题」chip + 放进主题。
 * 左栏：原文 / 内容总结（未收录置灰）/ 概念组 / 实体组，条目被多个主题使用时带共享人数。
 * 右侧：原文是资料信息条 + 摘要的文档卡片；内容总结、概念、实体沿用 WikiPage 渲染。
 *
 * 选中路径由导航栈保留（selectedRel 绑定 root），离开前先把正文存掉（flush），存失败就拦下。
 */

import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { ArrowLeft, ChevronRight, ExternalLink, FileText, FolderPlus, Lightbulb, User, Users } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { useBookStore } from '@/stores/bookStore';
import { useWikiStore } from '@/stores/wikiStore';
import { useWikiIndex, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { collectBookKnowledge } from '@/services/wiki/bookKnowledge';
import { buildBookTopicIndex } from '@/services/wiki/topicBookIndex';
import { formatMonthDayFromMs } from '@/services/wiki/pageView';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import type { WikiPage as WikiIndexPage } from '@/services/wiki/wikiIndex';
import { buildKnowledgeUsage } from '@/services/topics/knowledgeUsage';
import { cn } from '@/lib/utils';
import { AssignTopicsDialog } from '@/components/topics/AssignTopicsDialog';
import { FormatIcon, FormatTile, StatusDot, truncateTitle } from '@/components/topics/topicVisuals';
import { DeleteMaterialDialog } from '@/components/materials/DeleteMaterialDialog';
import { BTN_SM_GHOST, BTN_SM_QUIET, MaterialMenu } from '@/components/materials/MaterialActions';
import { CHIP, CHIP_LINK, CRUMB, materialSubtitle, type MaterialsFilter } from './MaterialsPage';
import { WikiPage, type WikiPageNavigation } from './WikiPage';

/** .ws-tree .node */
function TreeNode({ active, disabled, icon, label, tail, onClick }: {
  active?: boolean;
  disabled?: boolean;
  icon: ReactNode;
  label: string;
  tail?: ReactNode;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-current={active ? 'page' : undefined}
      title={label}
      onClick={onClick}
      className={cn(
        'flex min-h-8 w-full items-center gap-1.5 rounded-md py-1 pr-1 pl-1.5 text-left text-[13px]',
        disabled ? 'cursor-default text-muted-foreground' : 'cursor-pointer hover:bg-black/[0.045]',
        active && 'bg-background shadow-[0_1px_2px_rgba(0,0,0,.07)] hover:bg-background',
      )}
    >
      <span aria-hidden="true" className="w-3.5 shrink-0" />
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {tail}
    </button>
  );
}

/** .share-n：被多个主题使用时的人数 */
function ShareCount({ count }: { count: number }) {
  if (count <= 1) return null;
  return (
    <span title={`${count} 个主题在用这页`} className="inline-flex shrink-0 items-center gap-[3px] pr-0.5 text-[10px] text-muted-foreground tabular-nums">
      <Users aria-hidden="true" className="size-[11px]" />{count}
    </span>
  );
}

export function BookSpacePage({
  bookId, from, selectedRel, onSelectPage, onBack, onOpenTopicsHome, onOpenMaterials, onOpenBook, onOpenPage, onDeleted, navigationRef,
}: {
  bookId: string;
  /** 从哪个资料列表进来：面包屑第二段跟着它走，缺省按是否属于主题判断 */
  from?: MaterialsFilter;
  /** undefined 自动选首个来源；null 表示用户主动选中原文。 */
  selectedRel?: string | null;
  onSelectPage: (rel: string | null) => void;
  /** 资料不存在时的返回 */
  onBack: () => void;
  onOpenTopicsHome: () => void;
  onOpenMaterials: (filter: MaterialsFilter) => void;
  onOpenBook: (bookId: string) => void;
  onOpenPage: (rel: string) => void;
  /** 资料删掉之后（回资料列表） */
  onDeleted: () => void;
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
  const docRef = useRef<WikiPageNavigation>(null);
  const mounted = useRef(true);
  const [assigning, setAssigning] = useState(false);
  const [deleting, setDeleting] = useState(false);
  useEffect(() => { void loadRoot(); }, [loadRoot]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const [sources, concepts, entities] = useMemo(() => collectBookKnowledge(index, bookId), [index, bookId]);
  const usage = useMemo(() => buildKnowledgeUsage(index), [index]);
  const topics = useMemo(() => (buildBookTopicIndex(index).get(bookId) ?? [])
    .map(rel => index.byRel.get(rel))
    .filter((page): page is WikiIndexPage => page !== undefined), [index, bookId]);
  const ready = !!root && indexedRoot === root && !loading && !error;
  useEffect(() => {
    if (selectedRel === undefined && ready) onSelectPage(sources.pages[0]?.rel ?? null);
  }, [sources, onSelectPage, ready, selectedRel]);
  const activeRel = selectedRel === undefined ? (ready ? sources.pages[0]?.rel ?? null : null) : selectedRel;

  const listFilter: MaterialsFilter = from ?? (topics.length > 0 ? 'all' : 'unclassified');
  const listLabel = listFilter === 'unclassified' ? '未归类' : '全部资料';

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
  /** 离开这一页的动作都先存正文 */
  const leave = async (go: () => void) => { if (await flush()) go(); };

  if (!book) return (
    <div className="flex h-full flex-col items-center justify-center gap-4 text-sm text-muted-foreground">
      <p role={booksError ? 'alert' : 'status'}>{booksLoading ? '正在加载资料…' : booksError ? `资料读取失败，请返回${listLabel}重试。` : '这份资料已不存在。'}</p>
      <Button variant="outline" onClick={() => void leave(onBack)}><ArrowLeft />返回{listLabel}</Button>
    </div>
  );

  const knowledgeGroup = (group: typeof concepts, Icon: typeof Lightbulb) => (
    <div role="group" aria-label={group.label}>
      <div className="mt-1.5 flex h-[34px] items-center gap-1.5 px-1.5 text-xs font-semibold text-foreground/70">
        <span className="flex-1">{group.label}</span>
        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-muted px-1.5 text-[11px] font-normal text-muted-foreground tabular-nums">
          {ready ? group.pages.length : '—'}
        </span>
      </div>
      {ready && (group.pages.length > 0 ? group.pages.map(page => (
        <TreeNode
          key={page.rel}
          active={activeRel === page.rel}
          icon={<Icon aria-hidden="true" className="size-[15px] shrink-0 text-muted-foreground" />}
          label={page.title}
          tail={<ShareCount count={usage.get(page.rel)?.length ?? 0} />}
          onClick={() => void selectPage(page.rel)}
        />
      )) : <div className="px-1.5 pt-[3px] pb-[5px] text-[11px] text-muted-foreground">暂无</div>)}
    </div>
  );

  const added = formatMonthDayFromMs(book.createdAt);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div data-tauri-drag-region className="flex min-h-14 shrink-0 items-center gap-2 border-b border-border pt-3 pr-4 pb-2.5 pl-[18px]">
        <nav aria-label="资料导航" className="flex min-w-0 flex-1 items-center gap-0.5 text-[13px] text-muted-foreground">
          <button type="button" onClick={() => void leave(onOpenTopicsHome)} className={CRUMB}>主题</button>
          <ChevronRight aria-hidden="true" className="size-3 shrink-0" />
          <button type="button" onClick={() => void leave(() => onOpenMaterials(listFilter))} className={CRUMB}>{listLabel}</button>
          <ChevronRight aria-hidden="true" className="size-3 shrink-0" />
          <span aria-current="page" title={book.title} className="truncate px-1.5 py-[3px] font-semibold text-foreground">{book.title}</span>
        </nav>
        <Button variant="ghost" className={BTN_SM_GHOST} onClick={() => void leave(() => onOpenBook(book.id))}>阅读</Button>
        <MaterialMenu bookId={book.id} title={book.title} onAssign={() => setAssigning(true)} onDelete={() => setDeleting(true)} />
      </div>

      <div aria-label="所在主题" role="group" className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-[18px] pt-2.5 pb-3 text-xs text-muted-foreground">
        所在主题：
        {topics.length > 0 ? topics.map(page => (
          <button key={page.rel} type="button" title={page.title} onClick={() => void leave(() => onOpenPage(page.rel))} className={CHIP_LINK}>
            <StatusDot status={page.status as QuestionStatus} />
            <span className="truncate">{truncateTitle(page.title, 16)}</span>
          </button>
        )) : <span className={CHIP}>未归类</span>}
        <Button variant="ghost" className={BTN_SM_QUIET} onClick={() => setAssigning(true)}>
          <FolderPlus className="size-[13px]" />放进主题
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 max-sm:flex-col">
        <aside aria-label="资料目录" className="flex w-[296px] shrink-0 flex-col border-r border-border/60 bg-muted max-sm:max-h-[40%] max-sm:w-full max-sm:border-r-0 max-sm:border-b">
          <div className="min-h-0 flex-1 overflow-auto px-2 pt-2 pb-7">
            <TreeNode
              active={activeRel === null}
              icon={<FormatIcon format={book.format} className="size-[15px] shrink-0 text-muted-foreground" />}
              label="原文"
              onClick={() => void selectPage(null)}
            />
            {ready && sources.pages.length > 0 ? sources.pages.map(page => (
              <TreeNode
                key={page.rel}
                active={activeRel === page.rel}
                icon={<FileText aria-hidden="true" className="size-[15px] shrink-0 text-muted-foreground" />}
                label={sources.pages.length > 1 ? `内容总结 · ${page.title}` : '内容总结'}
                onClick={() => void selectPage(page.rel)}
              />
            )) : (
              <TreeNode
                disabled
                icon={<FileText aria-hidden="true" className="size-[15px] shrink-0" />}
                label={ready ? '内容总结 · 未收录' : '内容总结'}
              />
            )}
            {knowledgeGroup(concepts, Lightbulb)}
            {knowledgeGroup(entities, User)}
            {!root ? <p className="px-1.5 py-3 text-xs text-muted-foreground">尚未设置知识库目录，仍可阅读原文。</p>
              : error ? <div role="alert" className="px-1.5 py-3 text-xs text-muted-foreground">相关知识读取失败。<Button variant="link" size="sm" onClick={() => void refresh()}>重试</Button></div>
                : !ready ? <p role="status" className="px-1.5 py-3 text-xs text-muted-foreground">正在加载相关知识…</p>
                  : index.readFailures.length > 0 ? <p role="status" className="px-1.5 py-3 text-xs text-muted-foreground">部分知识页读取失败，列表可能不完整。</p> : null}
          </div>
        </aside>

        {activeRel && root ? (
          // wiki 页自带滚动与右侧元信息栏（按视口宽度排版），卡片跟着撑满，不压 760
          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background px-7 pt-6 pb-6">
            <div className="min-h-0 flex-1 overflow-hidden rounded-xl shadow-[0_0_0_1px_rgba(0,0,0,.07)]">
              <WikiPage key={`${root}:${activeRel}`} navigationRef={docRef} rel={activeRel} onBack={() => void leave(onBack)} onOpenPage={onOpenPage} onOpenBook={onOpenBook} />
            </div>
          </div>
        ) : (
          <div className="min-h-0 min-w-0 flex-1 overflow-auto bg-background px-7 pt-6 pb-[110px]">
            <article aria-label="原文" className="mx-auto max-w-[760px] rounded-xl px-9 pt-7 pb-10 shadow-[0_0_0_1px_rgba(0,0,0,.07)]">
              <div className="mb-[22px] flex items-center gap-2.5 rounded-lg bg-muted px-3.5 py-3">
                <FormatTile format={book.format} size="md" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-[13px] font-medium" title={book.title}>{book.title}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {materialSubtitle(book)}{added && ` · ${added}加入`}
                  </div>
                </div>
                <Button className="h-7 gap-1.5 rounded-md px-2.5 text-xs" onClick={() => onOpenBook(book.id)}>
                  整屏阅读<ExternalLink className="size-[13px]" />
                </Button>
              </div>
              {book.aiSummary?.trim()
                ? <p className="text-sm leading-[1.75] whitespace-pre-line text-foreground/85">{book.aiSummary}</p>
                : <p className="text-sm leading-[1.75] text-muted-foreground">点「整屏阅读」打开原文</p>}
            </article>
          </div>
        )}
      </div>

      <AssignTopicsDialog bookIds={assigning ? [book.id] : null} onOpenChange={setAssigning} />
      <DeleteMaterialDialog
        book={deleting ? book : null}
        onOpenChange={setDeleting}
        onDeleted={onDeleted}
      />
    </div>
  );
}
