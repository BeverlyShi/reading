/**
 * WikiReadingView — wiki 页面阅读态的版面（问题导向知识库 · 批 2b，审查态批 4b）
 *
 * 版面按页面类型分化：问题页左右两栏（正文 + 元信息），来源/概念/实体三类同样两栏（正文 + 关系图），
 * 索引之外的页（CLAUDE.md / 五目录外）退回纯正文；输出页不走这里（它有自己的编辑页）。
 * 四类页面的页头元信息都带一行「被 N 篇输出引用」——写出去的东西要能反向找回来（见 OutputCitations）。
 * 四类页面一律先剥 frontmatter 再渲染——页头是给 agent 看的，不该出现在正文里。
 *
 * 参与审查的页（问题/概念/实体/总结）多一件事：用户写过的页被外部改了正文时，顶部出一条
 * 「有 AI 改动待确认」的 bar，正文改成逐块渲染、在每条改动的锚点插一枚批注块（见 ReviewBody /
 * usePageReview）；收起批注就回到常驻编辑器，页面不因审查只读。不走审查的页与索引外的页不出任何审查元素。
 *
 * 版面本身（栏区 + 常驻右栏）由 WikiPageShell 出：两类版面只负责给它页头、正文、右栏附加内容，
 * 关系图与预览栏的多栏并置在外壳里，两类页面因此同一套行为。
 *
 * 批 3 起没有「编辑态」了：正文位置直接放常驻编辑器（由 WikiPage 传 editor 进来），
 * 版面、页头、关系图、审查条一概照旧。唯一例外是有未审查改动时——那一刻的任务是审查
 * agent 改了什么，正文退回逐块只读渲染 + 批注，审查完再回到可编辑。
 *
 * 主题主标签是主题概览（主题不再是文档 · 批 2）：页头照旧，正文位置整块换成这个主题的文档列表
 * （TopicDocList，点一条在标签里打开），一篇文档都没有才换成调用方给的空状态（去工作台新建文档）。
 * 文档数与页头元信息的「N 篇文档」同一份口径（topicOutputs）。
 * 还没迁过正文的存量主题（没有 `page.noResearchNote`）才照老样子渲染正文。
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import type { OpenBook, OpenPeek } from './peekContext';
import { AlertTriangle, ChevronDown, ChevronRight } from 'lucide-react';
import { splitFrontmatter } from '@/services/wiki/frontmatter';
import {
  buildNameIndex,
  conflictPages,
  formatMonthDay,
  formatMonthDayFromMs,
  mergedFromEntries,
  relatedConceptPages,
  type WikiNameIndex,
} from '@/services/wiki/pageView';
import type { PageEditors } from '@/services/wiki/pageAttribution';
import type { QuestionStatus } from '@/services/wiki/frontmatter';
import { booksUsingKnowledge, topicsUsingKnowledge } from '@/services/topics/knowledgeUsage';
import { formatRelativeEdited, topicOutputs } from '@/services/topics/topicStats';
import { cn } from '@/lib/utils';
import { flashElement, StatusDot } from '@/components/topics/topicVisuals';
import '@/components/topics/topicHome.css';
import { DOC_H1, DOC_META, KnowledgeBacklinks, SharedKnowledgeBanner } from './DocCard';
import type { TopicWorkspace } from './topicWorkspace';
import type { KnowledgeKind } from '@/services/topics/createKnowledge';
import type { PageReview } from './usePageReview';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { useWikiIndex, useWikiIndexStore } from '@/stores/wikiIndexStore';
import { EditorAvatars, editorsLabel } from './EditorAvatars';
import { OutputCitations } from './OutputCitations';
import { ReviewBody } from './ReviewBody';
import { WikiEditor } from './WikiEditor';
import { ReviewDirtyBar } from './ReviewAnnotation';
import type { RenameOutput } from './WikiDocCard';
import { WikiPageShell, type OpenBookRequest } from './WikiPageShell';
import { REVIEW_DOT, STATUS_LABEL, TYPE_META, typeDotClass } from './wikiVisuals';

export function WikiReadingView({ rel, content, onOpenPage, onOpenBook, onFlush, review, editor, head, left, onRenameOutput, onNewOutput, onNewKnowledge, onRenameTopic, noteEmpty, noteFooter, openBookRequest, onOpenBookHandled, index: displayIndex }: {
  rel: string;
  /** 主题编辑时共用当前草稿的关系索引。 */
  index?: WikiIndex;
  /** 磁盘原文（含页头），渲染前在这里剥 */
  content: string;
  onOpenPage: (rel: string) => void;
  /** 打开原文：关系图上的书籍 chip 与概念 / 实体页尾的资料 chip 都走它开整屏阅读页 */
  onOpenBook: OpenBook;
  /** 共享页点「完成」前先把正文存掉 */
  onFlush?: () => Promise<boolean>;
  /** 审查态由外层（WikiPage）持有——保存与审查得在同一次渲染里一起变，见那边的说明 */
  review: PageReview;
  /** 常驻编辑器（批 3）。给了就用它当正文；没给（有待审查改动）退回只读渲染 */
  editor?: ReactNode;
  /** 主题工作区头部；只在问题页使用 */
  head?: (workspace: TopicWorkspace) => ReactNode;
  /** 主题工作台左栏；只在问题页使用 */
  left?: (onOpenPage: OpenPeek, focusedRel: string | null, workspace: TopicWorkspace) => ReactNode;
  /** 主题工作区里文档标签的标题改名；只在问题页使用 */
  onRenameOutput?: RenameOutput;
  /** 主题工作区标签条「+」菜单的「新建总结」；只在问题页使用 */
  onNewOutput?: (workspace: TopicWorkspace) => void;
  /** 标签条「+」里新建概念 / 实体（属于本主题）；名字已是同类页时外壳自己开它，不走这里 */
  onNewKnowledge?: (workspace: TopicWorkspace, kind: KnowledgeKind, name: string) => void;
  /** 主题概览的 h1 点击改名（调用方弹重命名框）；只读时不给，标题就不可点 */
  onRenameTopic?: () => void;
  /** 主题概览正文位置的空状态（一篇文档都没有时）；只在问题页使用 */
  noteEmpty?: ReactNode;
  /** 主题概览文档列表底部的「新建文档」入口；只在问题页使用 */
  noteFooter?: ReactNode;
  /** 从外面打开一本书、落到这个主题的专注态（见 WikiPageShell 的 OpenBookRequest）；只在问题页使用 */
  openBookRequest?: OpenBookRequest;
  onOpenBookHandled?: () => void;
}) {
  const { index: storedIndex, attribution } = useWikiIndex();
  const index = displayIndex ?? storedIndex;
  const names = useMemo(() => buildNameIndex(index), [index]);
  const body = useMemo(() => splitFrontmatter(content).body, [content]);
  const page = index.byRel.get(rel) ?? null;
  // 打开有未审查改动的页面时批注默认展开；换页重新展开
  const [annotationsOpen, setAnnotationsOpen] = useState(true);
  useEffect(() => { setAnnotationsOpen(true); }, [rel]);

  const annotated = review.state === 'dirty' && annotationsOpen;
  // 正文里的链接点开预览栏还是整页跳转，由外壳（宽屏与否）说了算，所以正文按需渲染
  // withEditor=false：共享页默认只读，点「编辑」之前不挂可写编辑器
  const renderBody = (openLink: (rel: string) => void, withEditor = true) => (
    <ReviewBody
      onOpenBook={onOpenBook}
      content={content}
      body={body}
      editor={withEditor ? editor : undefined}
      names={names}
      fromType={page?.type}
      rel={rel}
      changes={annotated ? review.changes : []}
      busy={review.busy}
      onAccept={review.accept}
      onRevert={review.revert}
      onOpenPage={openLink}
    />
  );
  const reviewBar = review.state === 'dirty'
    ? (
      <ReviewDirtyBar
        open={annotationsOpen}
        onToggle={() => setAnnotationsOpen(v => !v)}
        busy={review.busy}
        // 全部保留 = 快照对齐到当前全文：磁盘一个字不动，批注清空
        onAcceptAll={review.acceptAll}
      />
    )
    : null;

  if (page?.type === 'question') {
    return (
      <QuestionLayout
        page={page}
        body={renderBody}
        index={index}
        names={names}
        editors={attribution?.get(rel)}
        reviewBar={reviewBar}
        onOpenPage={onOpenPage}
        onOpenBook={onOpenBook}
        head={head}
        left={left}
        onRenameOutput={onRenameOutput}
        onNewOutput={onNewOutput}
        onNewKnowledge={onNewKnowledge}
        onRenameTopic={onRenameTopic}
        noteEmpty={noteEmpty}
        noteFooter={noteFooter}
        openBookRequest={openBookRequest}
        onOpenBookHandled={onOpenBookHandled}
      />
    );
  }
  if (page) {
    return (
      <MaterialLayout
        page={page}
        body={renderBody}
        index={index}
        names={names}
        reviewBar={reviewBar}
        onOpenPage={onOpenPage}
        onOpenBook={onOpenBook}
        onFlush={onFlush}
      />
    );
  }
  return (
    <div className="h-full overflow-y-auto px-6 py-5">
      <div className="max-w-[720px] mx-auto">
        {/* 只读也用编辑器出正文：这样选中复制才走得到 handleRefCopy，跨页粘贴能带出处 */}
        {editor ?? <WikiEditor key={body} body={body} readOnly names={names} rel={rel} onOpenPage={onOpenPage} />}
      </div>
    </div>
  );
}

// ── 问题页：左正文 + 右元信息 ──────────────────────────────────────────────

function QuestionLayout({ page, body, index, names, editors, reviewBar, onOpenPage, onOpenBook, head, left, onRenameOutput, onNewOutput, onNewKnowledge, onRenameTopic, noteEmpty, noteFooter, openBookRequest, onOpenBookHandled }: {
  page: WikiPage;
  /** 正文按外壳给的链接处理器渲染（宽屏开预览栏，窄屏整页跳转） */
  body: (onOpenPage: (rel: string) => void) => ReactNode;
  index: WikiIndex;
  names: WikiNameIndex;
  /** 这一页被谁编辑过；没有记录就不出那一行 */
  editors?: PageEditors;
  /** 审查态的顶部条；没有待审查改动的页面传 null */
  reviewBar: ReactNode;
  onOpenPage: (rel: string) => void;
  onOpenBook: OpenBook;
  head?: (workspace: TopicWorkspace) => ReactNode;
  left?: (onOpenPage: OpenPeek, focusedRel: string | null, workspace: TopicWorkspace) => ReactNode;
  onRenameOutput?: RenameOutput;
  onNewOutput?: (workspace: TopicWorkspace) => void;
  /** 标签条「+」里新建概念 / 实体（属于本主题）；名字已是同类页时外壳自己开它，不走这里 */
  onNewKnowledge?: (workspace: TopicWorkspace, kind: KnowledgeKind, name: string) => void;
  onRenameTopic?: () => void;
  noteEmpty?: ReactNode;
  noteFooter?: ReactNode;
  openBookRequest?: OpenBookRequest;
  onOpenBookHandled?: () => void;
}) {
  const { t } = useTranslation('editor');
  const conflicts = useMemo(() => conflictPages(page, index, names), [page, index, names]);
  const concepts = useMemo(() => relatedConceptPages(page, index, names), [page, index, names]);
  // 概览卡下方列的就是页头元信息数的那几篇：两处同一份口径，不会一边说「2 篇文档」一边说「还没有文档」
  const outputs = useMemo(() => topicOutputs(index, page.rel), [index, page.rel]);
  const editorsText = editors ? editorsLabel(editors) : null;

  return (
    <WikiPageShell
      page={page}
      index={index}
      names={names}
      onOpenPage={onOpenPage}
      onOpenBook={onOpenBook}
      head={head}
      left={left}
      onRenameOutput={onRenameOutput}
      onNewOutput={onNewOutput}
      onNewKnowledge={onNewKnowledge}
      openBookRequest={openBookRequest}
      onOpenBookHandled={onOpenBookHandled}
      title={page.title}
      header={head ? <TopicNoteHeader page={page} onRename={onRenameTopic} /> : <PageHeader page={page} names={names} onOpenPage={onOpenPage} />}
      body={openLink => (page.noResearchNote && (outputs.length > 0 || noteEmpty) ? (
        outputs.length > 0
          ? <TopicDocList outputs={outputs} onOpen={openLink} footer={noteFooter} />
          : noteEmpty
      ) : (
        <>
          {reviewBar}
          {conflicts.length > 0 && <ConflictBanner pages={conflicts} onOpenPage={onOpenPage} />}
          {body(openLink)}
        </>
      ))}
      aside={
        <>
          {/* 这一页被自己写的哪几篇文章用过：四类页面一视同仁，写出去的东西要能反向找回来 */}
          <OutputCitations page={page} index={index} onOpenPage={onOpenPage} />
          {editorsText && (
            <div className="flex items-center gap-2">
              <EditorAvatars editors={editors} />
              <span className="text-[11px] text-muted-foreground">{editorsText}</span>
            </div>
          )}
          {concepts.length > 0 && (
            <div>
              <div className="text-[11px] text-muted-foreground mb-2">{t('readingView.relatedConcepts')}</div>
              <div className="flex flex-wrap gap-1.5">
                {concepts.map(c => (
                  <button
                    key={c.rel}
                    onClick={() => onOpenPage(c.rel)}
                    title={c.rel}
                    className="h-6 px-2 rounded-full bg-muted text-[11px] text-foreground/80 hover:bg-muted/70 transition-colors"
                  >
                    {c.title}
                  </button>
                ))}
              </div>
            </div>
          )}
        </>
      }
    />
  );
}

/**
 * 页头：标题 + 元信息。标签页与窄屏都用它整块出页头——栏头撤掉之后，h1 只有这一处。
 */
function PageHeader({ page, names, onOpenPage }: {
  page: WikiPage;
  names: WikiNameIndex;
  onOpenPage: (rel: string) => void;
}) {
  return (
    <div>
      <h1 className="text-base font-semibold leading-snug break-words">{page.title}</h1>
      <PageMeta page={page} names={names} onOpenPage={onOpenPage} />
    </div>
  );
}

/**
 * 主题概览的页头（照原型 pages.js 的 metaChips）：h1 20px / 600，
 * 元信息行 = 状态点 + 状态 +「X 编辑」（口径同首页卡片，不画数量）。
 * 给了 onRename 时标题可点着改名（h1 语义留着，里面套一个按钮）。
 */
function TopicNoteHeader({ page, onRename }: { page: WikiPage; onRename?: () => void }) {
  const { t } = useTranslation('editor');
  // i18n-exception: frontmatter 的状态值（落盘数据），显示名走 STATUS_LABEL
  const status = (page.status ?? '未解答') as QuestionStatus;
  const edited = formatRelativeEdited(page.mtimeMs);
  return (
    <div>
      <h1 className={DOC_H1}>
        {onRename
          ? (
            <button
              type="button"
              title={t('readingView.clickToRename')}
              onClick={onRename}
              className="max-w-full cursor-text text-left break-words decoration-foreground/25 underline-offset-4 hover:underline"
            >
              {page.title}
            </button>
          )
          : page.title}
      </h1>
      <div className={DOC_META}>
        <StatusDot status={status} />
        <span className="text-[11px] text-muted-foreground">{STATUS_LABEL[status]}</span>
        {edited && <span className="text-[11px] text-muted-foreground">{t('readingView.edited', { time: edited })}</span>}
      </div>
    </div>
  );
}

/**
 * 概览卡下方的文档列表：主题已经有文档时代替空状态，点一条在标签里打开它。
 * 一行 = 类型点 + 标题 + 相对编辑时间，尾巴那一格是调用方给的「新建文档」入口。
 */
function TopicDocList({ outputs, onOpen, footer }: {
  outputs: WikiPage[];
  onOpen: (rel: string) => void;
  footer?: ReactNode;
}) {
  const { t } = useTranslation(['editor', 'page']);
  const reviewStates = useWikiIndexStore(s => s.reviewStates);
  return (
    <div className="max-w-[720px] overflow-hidden rounded-lg border border-border">
      {outputs.map((output, i) => {
        const edited = formatRelativeEdited(output.mtimeMs);
        return (
          <button
            key={output.rel}
            type="button"
            title={output.rel}
            onClick={() => onOpen(output.rel)}
            className={cn(
              'flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-xs transition-colors hover:bg-black/[0.045]',
              i > 0 && 'border-t border-border',
            )}
          >
            <span className={typeDotClass(output.type)} />
            <span className="min-w-0 flex-1 truncate">{output.title}</span>
            {reviewStates.get(output.rel) === 'dirty' && (
              <span aria-label={t('page:review.pending')} title={t('page:review.pending')} className={cn('size-1.5 shrink-0 rounded-full', REVIEW_DOT.dirty)} />
            )}
            {edited && <span className="shrink-0 text-[11px] text-muted-foreground">{t('readingView.edited', { time: edited })}</span>}
          </button>
        );
      })}
      {footer && <div className="border-t border-border px-2 py-1.5">{footer}</div>}
    </div>
  );
}

/**
 * 页头的元信息部分：时间 + 合并来源。时间优先报文件修改时间（页面被外部 agent 反复重写，
 * 「什么时候更新的」比「什么时候建的」有用），列树给不出 mtime 才退回 frontmatter 的创建日。
 */
function PageMeta({ page, names, onOpenPage }: {
  page: WikiPage;
  names: WikiNameIndex;
  onOpenPage: (rel: string) => void;
}) {
  const { t } = useTranslation('editor');
  const updated = formatMonthDayFromMs(page.mtimeMs);
  const created = formatMonthDay(page.createdAt);
  const merged = mergedFromEntries(page, names);

  return (
    <>
      {updated
        ? <div className="mt-1.5 text-[11px] text-muted-foreground tabular-nums">{t('readingView.updated', { date: updated })}</div>
        : created && <div className="mt-1.5 text-[11px] text-muted-foreground tabular-nums">{t('readingView.created', { date: created })}</div>}
      {merged.length > 0 && (
        <div className="mt-1 text-[11px] text-muted-foreground">
          {t('readingView.mergedFrom')}
          {merged.map((m, i) => (
            <span key={`${m.name}-${i}`}>
              {i > 0 && '、'}
              {m.page ? (
                <button
                  onClick={() => onOpenPage(m.page!.rel)}
                  className="text-primary hover:underline"
                >
                  {m.page.title}
                </button>
              ) : m.name}
            </span>
          ))}
        </div>
      )}
    </>
  );
}

/** 矛盾提示条：默认只报数，展开才列对象（冲突多的时候不该顶掉正文） */
function ConflictBanner({ pages, onOpenPage }: {
  pages: WikiPage[];
  onOpenPage: (rel: string) => void;
}) {
  const { t } = useTranslation('editor');
  const [open, setOpen] = useState(false);

  return (
    <div className="mb-4 rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-2.5">
      <button
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center gap-2 text-xs text-foreground"
      >
        <AlertTriangle className="size-3 shrink-0 text-danger" />
        <span className="flex-1 text-left">{t('readingView.conflicts')}</span>
        {open ? <ChevronDown className="size-3 text-muted-foreground" /> : <ChevronRight className="size-3 text-muted-foreground" />}
      </button>
      {open && (
        <div className="mt-2 flex flex-col items-start gap-1 pl-[22px]">
          {pages.map(p => (
            <button
              key={p.rel}
              onClick={() => onOpenPage(p.rel)}
              title={p.rel}
              className="text-[11px] text-primary hover:underline"
            >
              {p.title}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ── 来源 / 概念 / 实体：共用双栏版面（正文 + 右栏关系图，与问题页同形态）────────

function MaterialLayout({ page, body, index, names, reviewBar, onOpenPage, onOpenBook, onFlush }: {
  page: WikiPage;
  /** 同 QuestionLayout：链接怎么开由外壳决定；withEditor=false 时正文只读 */
  body: (onOpenPage: (rel: string) => void, withEditor?: boolean) => ReactNode;
  index: WikiIndex;
  names: WikiNameIndex;
  /** 审查态的顶部条；没有待审查改动的页（含摘录）传 null，整块不出 */
  reviewBar: ReactNode;
  onOpenPage: (rel: string) => void;
  onOpenBook: OpenBook;
  onFlush?: () => Promise<boolean>;
}) {
  const { t } = useTranslation('editor');
  const type = TYPE_META[page.type];
  // 概念 / 实体页跨主题共享：页头横幅写明哪些主题在用，默认只读，点「编辑」才挂可写编辑器
  const shared = page.type === 'concept' || page.type === 'entity';
  const [editing, setEditing] = useState(false);
  const bannerRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setEditing(false); }, [page.rel]);
  const users = useMemo(() => (shared
    ? topicsUsingKnowledge(index, page.rel)
      .map(rel => index.byRel.get(rel))
      .filter((topic): topic is WikiPage => topic !== undefined)
    : []), [index, page.rel, shared]);
  const materialIds = useMemo(() => (shared ? booksUsingKnowledge(index, page.rel) : []), [index, page.rel, shared]);
  const toggleEditing = async () => {
    if (!editing) {
      setEditing(true);
      flashElement(() => bannerRef.current);
      return;
    }
    if (onFlush && !await onFlush()) {
      toast.error(t('readingView.saveFailedRetry'));
      return;
    }
    setEditing(false);
    toast(users.length > 1 ? t('readingView.savedShared', { count: users.length }) : t('common.saved'));
  };
  // 页头的类型行与页脚：夹着 PageHeader 一起出，宽窄屏同一块
  const typeLine = (
    <div className="flex items-center gap-2 mb-2">
      <span className={typeDotClass(page.type)} />
      <span className="text-[11px] text-muted-foreground">{type.label}</span>
    </div>
  );
  const headerFoot = (
    <>
      {/* 这一页被自己写的哪几篇文章用过：四类页面一视同仁，写出去的东西要能反向找回来 */}
      <OutputCitations page={page} index={index} onOpenPage={onOpenPage} />
    </>
  );

  return (
    <WikiPageShell
      page={page}
      index={index}
      names={names}
      onOpenPage={onOpenPage}
      onOpenBook={onOpenBook}
      title={page.title}
      header={
        <>
          {typeLine}
          <PageHeader page={page} names={names} onOpenPage={onOpenPage} />
          {headerFoot}
        </>
      }
      body={openLink => (
        // 正文照旧守着阅读宽度
        <div className="max-w-[720px]">
          {shared && (
            <SharedKnowledgeBanner
              bannerRef={bannerRef}
              users={users}
              editing={editing}
              onToggle={() => void toggleEditing()}
              onOpenTopic={onOpenPage}
            />
          )}
          {reviewBar}
          <div className={cn(shared && editing && '-mx-3 rounded-lg px-3 py-2.5 outline-[1.5px] outline-warning/55 outline-dashed')}>
            {body(openLink, !shared || editing)}
          </div>
          {shared && <KnowledgeBacklinks bookIds={materialIds} onOpen={onOpenBook} />}
        </div>
      )}
    />
  );
}
