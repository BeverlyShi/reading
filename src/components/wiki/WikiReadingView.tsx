/**
 * WikiReadingView — wiki 页面阅读态的版面（问题导向知识库 · 批 2b，审查态批 4b）
 *
 * 版面按页面类型分化：问题页左右两栏（正文 + 元信息），来源/概念/实体三类同样两栏（正文 + 关系图），
 * 索引之外的页（CLAUDE.md / 四目录外）退回纯正文。
 * 四类页面一律先剥 frontmatter 再渲染——页头是给 agent 看的，不该出现在正文里。
 *
 * 参与审查的三类页（问题/概念/实体）多两件事：顶部一条 bar（从未审查 / 有未审查改动）与
 * 元信息区的三态行；有未审查改动时正文不再整体一个 WikiMarkdown，改成逐块渲染、在每条改动
 * 的锚点插一枚批注块（见 ReviewAnnotation / usePageReview）。来源页与索引外的页不出任何审查元素。
 *
 * 版面本身（栏区 + 常驻右栏）由 WikiPageShell 出：两类版面只负责给它页头、正文、右栏附加内容，
 * 关系图与预览栏的多栏并置在外壳里，两类页面因此同一套行为。
 *
 * 批 3 起没有「编辑态」了：正文位置直接放常驻编辑器（由 WikiPage 传 editor 进来），
 * 版面、页头、关系图、审查条一概照旧。唯一例外是有未审查改动时——那一刻的任务是审查
 * agent 改了什么，正文退回逐块只读渲染 + 批注，审查完再回到可编辑。
 */

import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, Book, ChevronDown, ChevronRight } from 'lucide-react';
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
import type { ReviewChange } from '@/services/wiki/reviewDiff';
import type { PageReview } from './usePageReview';
import { splitBlocks } from '@/services/wiki/reviewBlocks';
import type { WikiIndex, WikiPage, WikiPageType } from '@/services/wiki/wikiIndex';
import { useWikiIndex } from '@/stores/wikiIndexStore';
import { EditorAvatars, editorsLabel } from './EditorAvatars';
import { ReviewAnnotation, ReviewDirtyBar, ReviewNeverBar, ReviewStateLine } from './ReviewAnnotation';
import { useBookTitles } from './useBookTitles';
import { WikiMarkdown } from './WikiMarkdown';
import { WikiPageShell } from './WikiPageShell';
import { STATUS_DOT, TYPE_META } from './wikiVisuals';

export function WikiReadingView({ rel, content, onOpenPage, onOpenBook, review, editor }: {
  rel: string;
  /** 磁盘原文（含页头），渲染前在这里剥 */
  content: string;
  onOpenPage: (rel: string) => void;
  /** 来源页背后的真实原文：页头的「回原文」与关系图上的书籍 chip 都走它开整屏阅读页 */
  onOpenBook: (bookId: string) => void;
  /** 审查态由外层（WikiPage）持有——保存与审查得在同一次渲染里一起变，见那边的说明 */
  review: PageReview;
  /** 常驻编辑器（批 3）。给了就用它当正文；没给（有待审查改动）退回只读渲染 */
  editor?: ReactNode;
}) {
  const { index, attribution } = useWikiIndex();
  const names = useMemo(() => buildNameIndex(index), [index]);
  const body = useMemo(() => splitFrontmatter(content).body, [content]);
  const page = index.byRel.get(rel) ?? null;
  // 打开有未审查改动的页面时批注默认展开；换页重新展开
  const [annotationsOpen, setAnnotationsOpen] = useState(true);
  useEffect(() => { setAnnotationsOpen(true); }, [rel]);

  const annotated = review.state === 'dirty' && annotationsOpen;
  // 正文里的链接点开预览栏还是整页跳转，由外壳（宽屏与否）说了算，所以正文按需渲染
  const renderBody = (openLink: (rel: string) => void) => (
    <ReviewBody
      content={content}
      body={body}
      editor={editor}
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
  const reviewBar = review.state === 'never'
    ? <ReviewNeverBar busy={review.busy} onMarkSeen={review.markSeen} />
    : review.state === 'dirty'
      ? (
        <ReviewDirtyBar
          count={review.changes.length}
          open={annotationsOpen}
          onToggle={() => setAnnotationsOpen(v => !v)}
          busy={review.busy}
          // 全部保留 = 快照对齐到当前全文：磁盘一个字不动，批注清空，正文随即恢复可写
          onAcceptAll={review.markSeen}
        />
      )
      : null;
  const reviewLine = review.state
    ? <ReviewStateLine state={review.state} remaining={review.changes.length} />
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
        reviewLine={reviewLine}
        onOpenPage={onOpenPage}
        onOpenBook={onOpenBook}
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
        reviewLine={reviewLine}
        onOpenPage={onOpenPage}
        onOpenBook={onOpenBook}
      />
    );
  }
  return (
    <div className="h-full overflow-y-auto px-6 py-5">
      <div className="max-w-[720px] mx-auto">
        {editor ?? <WikiMarkdown body={body} names={names} rel={rel} onOpenPage={onOpenPage} />}
      </div>
    </div>
  );
}

/**
 * 正文：没有待审查条目时就是常驻编辑器（批 3 之前是一整块 WikiMarkdown）；有条目时按
 * reviewBlocks 的切法逐块渲染——审查期间正文只读，
 * 在每条改动的 anchorIndex 前插一枚批注块。页头那一块不渲染（frontmatter 永远不进正文），
 * 但它的改动作为「页面元信息已更新」贴在最顶上。
 */
function ReviewBody({ content, body, editor, names, fromType, rel, changes, busy, onAccept, onRevert, onOpenPage }: {
  content: string;
  body: string;
  /** 常驻编辑器：没有待审查条目时正文就是它 */
  editor?: ReactNode;
  names: WikiNameIndex;
  fromType?: WikiPageType;
  rel: string;
  changes: ReviewChange[];
  busy: boolean;
  onAccept: (changeId: string) => void;
  onRevert: (changeId: string) => void;
  onOpenPage: (rel: string) => void;
}) {
  const annotated = changes.length > 0;
  const blocks = useMemo(() => (annotated ? splitBlocks(content).blocks : []), [annotated, content]);

  if (!annotated) {
    // 有编辑器就用编辑器：正文本身即可编辑，没有「进入编辑」这一步
    return editor ?? <WikiMarkdown body={body} names={names} fromType={fromType} rel={rel} onOpenPage={onOpenPage} />;
  }

  const byAnchor = new Map<number, ReviewChange[]>();
  const frontmatterChanges: ReviewChange[] = [];
  for (const change of changes) {
    if (change.isFrontmatter) { frontmatterChanges.push(change); continue; }
    const at = Math.min(Math.max(change.anchorIndex, 0), blocks.length);
    byAnchor.set(at, [...(byAnchor.get(at) ?? []), change]);
  }

  const annotation = (change: ReviewChange) => (
    <ReviewAnnotation
      key={change.id}
      change={change}
      busy={busy}
      onAccept={() => onAccept(change.id)}
      onRevert={() => onRevert(change.id)}
    />
  );

  return (
    <div>
      {frontmatterChanges.map(annotation)}
      {blocks.map((block, i) => (
        <Fragment key={i}>
          {(byAnchor.get(i) ?? []).map(annotation)}
          {block.kind !== 'frontmatter' && (
            <WikiMarkdown body={block.text} names={names} fromType={fromType} rel={rel} onOpenPage={onOpenPage} />
          )}
        </Fragment>
      ))}
      {/* 锚在文末之后的（末尾被删掉的那些段）挂在最后 */}
      {(byAnchor.get(blocks.length) ?? []).map(annotation)}
    </div>
  );
}

// ── 问题页：左正文 + 右元信息 ──────────────────────────────────────────────

function QuestionLayout({ page, body, index, names, editors, reviewBar, reviewLine, onOpenPage, onOpenBook }: {
  page: WikiPage;
  /** 正文按外壳给的链接处理器渲染（宽屏开预览栏，窄屏整页跳转） */
  body: (onOpenPage: (rel: string) => void) => ReactNode;
  index: WikiIndex;
  names: WikiNameIndex;
  /** 这一页被谁编辑过；没有记录就不出那一行 */
  editors?: PageEditors;
  /** 审查态的顶部条与三态行；不参与审查的页面传 null */
  reviewBar: ReactNode;
  reviewLine: ReactNode;
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
}) {
  const conflicts = useMemo(() => conflictPages(page, index, names), [page, index, names]);
  const concepts = useMemo(() => relatedConceptPages(page, index, names), [page, index, names]);
  const editorsText = editors ? editorsLabel(editors) : null;

  return (
    <WikiPageShell
      page={page}
      index={index}
      names={names}
      onOpenPage={onOpenPage}
      onOpenBook={onOpenBook}
      title={page.title}
      meta={<PageMeta page={page} names={names} onOpenPage={onOpenPage} />}
      header={<PageHeader page={page} names={names} onOpenPage={onOpenPage} />}
      body={openLink => (
        <>
          {reviewBar}
          {conflicts.length > 0 && <ConflictBanner pages={conflicts} onOpenPage={onOpenPage} />}
          {body(openLink)}
        </>
      )}
      aside={
        <>
          <div className="flex items-center gap-2">
            <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[page.status]}`} />
            <span className="text-[12px] text-muted-foreground">{page.status}</span>
          </div>
          {/* 审查三态行：审查行没读到之前不出那一行 */}
          {reviewLine}
          {editorsText && (
            <div className="flex items-center gap-2">
              <EditorAvatars editors={editors} />
              <span className="text-[12px] text-muted-foreground">{editorsText}</span>
            </div>
          )}
          {concepts.length > 0 && (
            <div>
              <div className="text-[12px] font-semibold text-muted-foreground mb-2">相关概念</div>
              <div className="flex flex-wrap gap-1.5">
                {concepts.map(c => (
                  <button
                    key={c.rel}
                    onClick={() => onOpenPage(c.rel)}
                    title={c.rel}
                    className="h-6 px-2 rounded-full bg-muted text-[12px] text-foreground/80 hover:bg-muted/70 transition-colors"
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
 * 页头：标题 + 元信息。窄屏用它整块出页头；宽屏的标题归主栏栏头，正文里只留 PageMeta。
 */
function PageHeader({ page, names, onOpenPage }: {
  page: WikiPage;
  names: WikiNameIndex;
  onOpenPage: (rel: string) => void;
}) {
  return (
    <div>
      <h1 className="text-xl font-bold leading-snug break-words">{page.title}</h1>
      <PageMeta page={page} names={names} onOpenPage={onOpenPage} />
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
  const updated = formatMonthDayFromMs(page.mtimeMs);
  const created = formatMonthDay(page.createdAt);
  const merged = mergedFromEntries(page, names);

  return (
    <>
      {updated
        ? <div className="mt-1.5 text-[12px] text-muted-foreground tabular-nums">{updated}更新</div>
        : created && <div className="mt-1.5 text-[12px] text-muted-foreground tabular-nums">{created}创建</div>}
      {merged.length > 0 && (
        <div className="mt-1 text-[12px] text-muted-foreground">
          合并自：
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
  const [open, setOpen] = useState(false);

  return (
    <div className="mb-4 rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-2.5">
      <button
        onClick={() => setOpen(v => !v)}
        className="w-full flex items-center gap-2 text-[13px] text-foreground"
      >
        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-danger" />
        <span className="flex-1 text-left">与 {pages.length} 个页面存在未裁决冲突</span>
        {open ? <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" /> : <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />}
      </button>
      {open && (
        <div className="mt-2 flex flex-col items-start gap-1 pl-[22px]">
          {pages.map(p => (
            <button
              key={p.rel}
              onClick={() => onOpenPage(p.rel)}
              title={p.rel}
              className="text-[12px] text-primary hover:underline"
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

function MaterialLayout({ page, body, index, names, reviewBar, reviewLine, onOpenPage, onOpenBook }: {
  page: WikiPage;
  /** 同 QuestionLayout：链接怎么开由外壳决定 */
  body: (onOpenPage: (rel: string) => void) => ReactNode;
  index: WikiIndex;
  names: WikiNameIndex;
  /** 审查态的顶部条与三态行；来源页传 null，整块不出 */
  reviewBar: ReactNode;
  reviewLine: ReactNode;
  onOpenPage: (rel: string) => void;
  onOpenBook: (bookId: string) => void;
}) {
  const type = TYPE_META[page.type];
  // 页头的标题上下两截：宽屏标题归栏头，只出这两截；窄屏中间夹一个完整 PageHeader
  const typeLine = (
    <div className="flex items-center gap-2 mb-2">
      <span className={`w-1.5 h-1.5 rounded-full ${type.dot}`} />
      <span className="text-[12px] text-muted-foreground">{type.label}</span>
    </div>
  );
  const headerFoot = (
    <>
      {page.type === 'source' && page.bookId && (
        <BookBacklink bookId={page.bookId} onOpenBook={onOpenBook} />
      )}
      {reviewLine && <div className="mt-2">{reviewLine}</div>}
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
      meta={
        <>
          {typeLine}
          <PageMeta page={page} names={names} onOpenPage={onOpenPage} />
          {headerFoot}
        </>
      }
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
          {reviewBar}
          {body(openLink)}
        </div>
      )}
    />
  );
}

/**
 * 来源页页头的「回原文」：这一页是从书库里那本原文提炼出来的，一键跳回去读。
 * 书已被删掉（查得到 id 查不到书）就退成灰态文字，不给点。
 */
function BookBacklink({ bookId, onOpenBook }: {
  bookId: string;
  onOpenBook: (bookId: string) => void;
}) {
  const books = useBookTitles([bookId]);
  const title = books.titles.get(bookId);

  if (books.loaded && !title) {
    return <div className="mt-1 text-[12px] text-muted-foreground/70">原文已不在书库</div>;
  }
  return (
    <button
      onClick={() => onOpenBook(bookId)}
      className="mt-1 inline-flex items-center gap-1 text-[12px] text-primary hover:underline"
    >
      <Book className="h-3 w-3" />
      回原文{title ? `：${title}` : ''}
    </button>
  );
}
