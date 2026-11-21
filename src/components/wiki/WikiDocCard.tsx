/**
 * WikiDocCard — 把一页 wiki 放进文档卡片里读写（主题工作区的非主标签、整屏阅读的标签共用，照原型 `P.pageBody`）。
 *
 * 卡片头：h1（20px / 700）+ 元信息 chip 行。摘录页写「看原文」；
 * 主题总结不出 chip，一行淡色小字「主题总结 · M月D日更新 · 保存状态」，给了 fromTopic 且挂在它下面时多一枚「来自主题」
 * （只看页头 relations.parent，正文链接不算归属；主题工作区里 fromTopic 就是所在主题，不给）；其余各类带保存状态。
 * 概念 / 实体页多一条共享横幅：默认只读，点「编辑」进暖色警示态，编辑器才可写；
 * 点「完成」先 flush 再退出。编辑态只记在这张卡片里，切到别的标签（active=false）就退回只读。
 * 调用方可以带一次性意图 startEditing（新建的页面）：挂上或换到这一页时共享页直接进编辑态，进了就回调让调用方擦掉；
 * 同时记下「待聚焦」，等编辑器可写并挂好后把光标放到正文末尾，聚焦一次就清掉（平时打开页面不抢焦点）。
 * 另一种一次性意图 focusTitle（新建的文档、「⋯ → 重命名」）：聚焦标题框并全选，同一个回调擦掉。
 * 文档的标题是输入框（给了 onRenameOutput 才是）：回车提交并把光标放进正文末尾，失焦提交不挪焦点，Esc 还原；
 * 起名规则与改名编排在调用方，卡片只管输入框交互，并把本卡片的 flush 交出去。改名后 rel 变了，正文编辑器重挂，
 * 「光标进正文」记在新 rel 上，换页的复位不会把它擦掉。改名途中标签已换到新 rel、索引还没刷新时，沿用改名前的页面信息
 * 与框里的草稿，不闪「库中没有这个页面」。标题框可写与正文同一口径：只读标签、加载中、审查锁定时只读，也不提交改名。
 * 页尾：「被 N 篇输出引用」与概念 / 实体的「出现在这些资料里」。
 * 主题总结给了 outline 时，卡片右边并排一列可收起的目录（读正文里已渲染的标题，开合由调用方记）。
 *
 * 读-改-存-审整套仍在 useWikiDocument：审查横幅、所见即所得、停笔自动保存与 PeekColumn 同一口径。
 */

import { useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type Ref } from 'react';
import { BookOpen, Pin } from '@/components/ui/icons';
import { toast } from 'sonner';
import { useTranslation } from 'react-i18next';
import { splitFrontmatter } from '@/services/wiki/frontmatter';
import { formatMonthDayFromMs, type WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { booksUsingKnowledge, topicsUsingKnowledge } from '@/services/topics/knowledgeUsage';
import { outputTopicRels } from '@/services/topics/topicStats';
import { isUntitledOutputTitle, untitledOutputName } from '@/services/topics/createOutput';
import { useBookStore } from '@/stores/bookStore';
import { cn } from '@/lib/utils';
import { flashElement, truncateTitle } from '@/components/topics/topicVisuals';
import { Input } from '@/components/ui/input';
import '@/components/topics/topicHome.css';
import {
  CHIP_LINK, DOC_H1, DOC_META, DocCardFrame, docTitle, ExternalWriteBar, KnowledgeBacklinks,
  SharedKnowledgeBanner,
} from './DocCard';
import { OutputCitations } from './OutputCitations';
import { PageReferences } from './PageReferences';
import type { OpenBook, OpenPeek } from './peekContext';
import { ReviewBody } from './ReviewBody';
import { ReviewDirtyBar } from './ReviewAnnotation';
import { CollapsibleOutline } from './TopicDocumentOutline';
import { SAVE_LABEL, useWikiDocument } from './useWikiDocument';
import { WikiEditor } from './WikiEditor';
import { LoadingVeil } from '@/components/LoadingVeil';

/** 标题框：平时看着就是 h1，聚焦时底色轻轻一提 */
const TITLE_INPUT = cn(
  DOC_H1,
  // design-token-exception: 页面名 22，同 DOC_H1（Input 自带 md:text-sm，要一起盖掉）
  'mb-0 h-auto -mx-1 w-[calc(100%+0.5rem)] rounded-md border-0 bg-transparent px-1 py-0 text-[22px] md:text-[22px] text-foreground shadow-none',
  'focus-visible:border-0 focus-visible:bg-hover focus-visible:ring-0 disabled:bg-transparent disabled:opacity-100',
);

/**
 * 文档标题框提交改名：input 是框里的原文（未清洗），flush 是本卡片的立即保存。
 * 返回改名后的 rel（没变就是原 rel）；被拒或失败返回 null，提示由调用方出。
 */
export type RenameOutput = (rel: string, input: string, flush: () => Promise<boolean>) => Promise<string | null>;

/** 卡片里的编辑器不自带滚动与内边距：滚动归卡片外层 */
const EDITOR_FLOW = '[&_[data-slot=wiki-editor]]:h-auto [&_[data-slot=wiki-editor]]:overflow-visible [&_[data-slot=wiki-editor]]:p-0';

export function WikiDocCard({
  rel, page: indexedPage, index, names, active = true, readOnly = false, onFocusIn,
  onOpenPeek, onOpenBook, onOpenOriginal, onOpenTopic, onOpenMaterial, fromTopic, topicRel, locate, onLocated, navigationRef, startEditing = false,
  focusTitle = false, onStartedEditing, onRenameOutput, outline,
}: {
  rel: string;
  /** 不在索引里（悬空）时为 undefined */
  page: WikiPage | undefined;
  index: WikiIndex;
  names: WikiNameIndex;
  /** 当前是不是屏幕上这一页；切走就退出共享页编辑态 */
  active?: boolean;
  /** 非共享页的只读（标签以只读打开）；共享页由编辑态决定 */
  readOnly?: boolean;
  onFocusIn?: () => void;
  /** 正文里的 wiki 链接、「被输出引用」 */
  onOpenPeek: OpenPeek;
  onOpenBook?: OpenBook;
  /** 摘录页的「看原文」（不带位置，就是打开这份资料的原文） */
  onOpenOriginal?: (bookId: string) => void;
  /** 共享横幅里的主题 chip */
  onOpenTopic: (rel: string) => void;
  /** 页尾「出现在这些资料里」的资料 chip */
  onOpenMaterial: (bookId: string) => void;
  /** 在主题工作区里：文档页头出「来自主题」chip，点了回主题概览 */
  fromTopic?: { rel: string; title: string; onOpen: () => void };
  /** 所在主题工作区的主题：正文 `[[` 补全据此出「本主题」 */
  topicRel?: string;
  locate?: { blockId: string; seq: number };
  onLocated?: () => void;
  navigationRef?: Ref<{ flush: () => Promise<boolean> }>;
  /** 一次性意图：挂载或换页时直接进共享页编辑态（新建的概念 / 实体页免点「编辑」） */
  startEditing?: boolean;
  /** 一次性意图：挂载或换页时聚焦文档的标题框并全选 */
  focusTitle?: boolean;
  /** 已经按 startEditing / focusTitle 处理过这一页（页面进了索引才算）：调用方据此擦掉意图，只生效一次 */
  onStartedEditing?: () => void;
  /** 给了，文档页的标题就是可改名的输入框 */
  onRenameOutput?: RenameOutput;
  /** 主题总结右边的目录开合（主题工作区里给）；其他类型的页面不出目录 */
  outline?: { open: boolean; onToggle: () => void };
}) {
  const doc = useWikiDocument(rel);
  const { content, draft, setDraft, loading, error, editorKey, review, saveState, flush } = doc;
  useImperativeHandle(navigationRef, () => ({ flush }), [flush]);
  const { t } = useTranslation('page');
  const books = useBookStore(s => s.books);
  const body = useMemo(() => splitFrontmatter(content).body, [content]);
  const [titleBusy, setTitleBusy] = useState(false);
  const lastPage = useRef(indexedPage);
  if (indexedPage) lastPage.current = indexedPage;
  const page = indexedPage ?? (titleBusy ? lastPage.current : undefined);
  // 与主题页同款：打开有未审查改动的页面时批注默认展开；换页重新展开
  const [annotationsOpen, setAnnotationsOpen] = useState(true);
  useEffect(() => { setAnnotationsOpen(true); }, [rel]);

  const shared = page?.type === 'concept' || page?.type === 'entity';
  const [editing, setEditing] = useState(false);
  const bannerRef = useRef<HTMLDivElement>(null);
  /** 按 startEditing 打开的这一页还欠一次聚焦：编辑器挂好后光标落到正文末尾 */
  const [focusPending, setFocusPending] = useState(false);
  /** 标题框：null = 没在改，显示当前标题 */
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  /** 按 focusTitle 打开的这一页还欠一次标题聚焦 */
  const [titleFocusPending, setTitleFocusPending] = useState(false);
  /**
   * 带着 focusTitle 挂上的卡片 = 刚新建的页面：第一帧就淡入、标题还是自动起的名字时直接显示空框和灰字，
   * 不等 effect（那样会先整页画出来、标题先显示「未命名页面」，下一帧才变，看着闪一下）
   */
  const [bornFresh] = useState(() => !!focusTitle);
  const [blankTitle, setBlankTitle] = useState(() => !!focusTitle);
  const titleRef = useRef<HTMLInputElement>(null);
  const titleInFlight = useRef(false);
  /** Esc 主动失焦时不提交 */
  const skipTitleBlur = useRef(false);
  /** 已经复位过的 rel（换页复位跑完才记上） */
  const settledRel = useRef<string | null>(null);
  /** 回车改名成功、新 rel 还没换上来：换上来那一刻光标进正文 */
  const focusEndOnRel = useRef<string | null>(null);
  useEffect(() => {
    setEditing(false);
    // 改名途中换上新 rel：框里留着刚提交的名字，等改名回来再复位
    if (!titleInFlight.current) setTitleDraft(null);
    setTitleFocusPending(false);
    settledRel.current = rel;
    if (focusEndOnRel.current === rel) {
      focusEndOnRel.current = null;
      setFocusPending(true);
    } else {
      setFocusPending(false);
    }
  }, [rel]);
  const startedRef = useRef(onStartedEditing);
  startedRef.current = onStartedEditing;
  const pageKnown = indexedPage !== undefined;
  // 排在「换页回到只读」之后：同一轮里后写的 true 生效。StrictMode 双调用时两轮结果一样，擦意图是幂等的
  useEffect(() => {
    if ((!startEditing && !focusTitle) || !pageKnown) return;
    if (startEditing) {
      if (shared) setEditing(true);
      setFocusPending(true);
    }
    if (focusTitle) setTitleFocusPending(true);
    startedRef.current?.();
  }, [rel, startEditing, focusTitle, pageKnown, shared]);
  useEffect(() => {
    if (!titleFocusPending) return;
    const input = titleRef.current;
    setTitleFocusPending(false);
    if (!input) return;
    // 还叫自动起的名字（刚新建）：框是空的、灰字提示，直接打字；不整段选中闪一下蓝
    if (page && isUntitledOutputTitle(page.title)) {
      input.focus({ preventScroll: true });
      return;
    }
    input.focus();
    input.select();
  }, [titleFocusPending]); // eslint-disable-line react-hooks/exhaustive-deps
  // 切到别的标签就回到只读：欠着的改动照常落盘
  useEffect(() => {
    if (active || !editing) return;
    setEditing(false);
    void flush();
  }, [active, editing, flush]);

  const users = useMemo(() => (shared
    ? topicsUsingKnowledge(index, rel)
      .map(topic => index.byRel.get(topic))
      .filter((topic): topic is WikiPage => topic !== undefined)
    : []), [index, rel, shared]);
  const materialIds = useMemo(() => (shared ? booksUsingKnowledge(index, rel) : []), [index, rel, shared]);

  const toggleEditing = async () => {
    if (!editing) {
      setEditing(true);
      flashElement(() => bannerRef.current);
      return;
    }
    if (!await flush()) {
      toast.error(t('docCard.saveFailedRetryDone'));
      return;
    }
    setEditing(false);
    toast(users.length > 1 ? t('docCard.savedShared', { count: users.length }) : t('docCard.saved'));
  };

  const writable = shared ? editing : !readOnly;
  /** 标题框与正文同一口径，另加读取中 / 读取失败 */
  const titleWritable = writable && !loading && !error;

  /** 标题框提交：toBody = 回车（成功后光标进正文末尾）；失焦提交不挪焦点 */
  const commitTitle = async (toBody: boolean) => {
    if (!onRenameOutput || titleInFlight.current) return;
    if (!titleWritable) {
      setTitleDraft(null);
      return;
    }
    if (titleDraft === null) {
      if (toBody) setFocusPending(true);
      return;
    }
    titleInFlight.current = true;
    setTitleBusy(true);
    let next: string | null = null;
    try {
      next = await onRenameOutput(rel, titleDraft, flush);
    } catch {
      next = null;
    }
    titleInFlight.current = false;
    setTitleBusy(false);
    setTitleDraft(null);
    if (next === null || !toBody) return;
    if (settledRel.current === next) setFocusPending(true);
    else focusEndOnRel.current = next;
  };

  const onTitleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      // 输入法组字中的回车是选词（WebKit 在 keydown 上给 229）
      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
      e.preventDefault();
      void commitTitle(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setTitleDraft(null);
      skipTitleBlur.current = true;
      e.currentTarget.blur();
      skipTitleBlur.current = false;
    }
  };

  const dirty = review.state === 'dirty';
  const updated = page ? formatMonthDayFromMs(page.mtimeMs) : null;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [bodyEl, setBodyEl] = useState<HTMLDivElement | null>(null);
  const outlineFrame = outline && page?.type === 'output' ? {
    open: outline.open,
    content: <CollapsibleOutline body={bodyEl} scrollRef={scrollRef} open={outline.open} onToggle={outline.onToggle} />,
  } : undefined;

  return (
    <DocCardFrame
      dataPeek={rel}
      onFocusIn={onFocusIn}
      scrollRef={scrollRef}
      outline={outlineFrame}
      wide={dirty && annotationsOpen && review.changes.length > 0}
      // 新建的页面从第一帧起淡入（CSS 动画，不等 effect），和目录里那一行淡入同一个节奏
      cardClassName={bornFresh ? 'animate-in fade-in-0 slide-in-from-bottom-1 duration-200 ease-out motion-reduce:animate-none' : undefined}
    >
      {!page ? (
        <div className="text-xs text-muted-foreground">{t('peek.missing')}</div>
      ) : (
        <>
          {page.type === 'output' && onRenameOutput ? (
            <h1 className={DOC_H1}>
              <Input
                ref={titleRef}
                aria-label={t('docCard.summaryTitle')}
                value={titleDraft ?? (blankTitle && isUntitledOutputTitle(page.title) ? '' : page.title)}
                placeholder={untitledOutputName()}
                disabled={titleBusy}
                readOnly={!titleWritable}
                spellCheck={false}
                onChange={e => { if (titleWritable) { setBlankTitle(false); setTitleDraft(e.target.value); } }}
                onKeyDown={onTitleKeyDown}
                onBlur={() => { if (!skipTitleBlur.current) void commitTitle(false); }}
                className={TITLE_INPUT}
              />
            </h1>
          ) : (
            <h1 className={DOC_H1}>{docTitle(page, books)}</h1>
          )}
          <div className={DOC_META}>
            {page.type === 'excerpt' && page.bookId && onOpenOriginal && (
              <button type="button" onClick={() => onOpenOriginal(page.bookId!)} className={CHIP_LINK}>
                <BookOpen aria-hidden="true" className="size-2.5" /><span>{t('docCard.viewSource')}</span>
              </button>
            )}
            {page.type === 'output' && fromTopic && outputTopicRels(page, index).includes(fromTopic.rel) && (
              <button type="button" title={fromTopic.title} onClick={fromTopic.onOpen} className={CHIP_LINK}>
                <Pin aria-hidden="true" className="size-2.5" />
                <span className="truncate">{t('docCard.fromTopic', { title: truncateTitle(fromTopic.title, 16) })}</span>
              </button>
            )}
            {/* 只留更新时间；自动保存平时不出声，只有存失败才露出来 */}
            <span data-output-meta className="text-meta text-muted-foreground tabular-nums">
              {updated ? t('updatedAt', { date: updated }) : ''}
              {saveState === 'error' && (
                <span title={t('autosaveTitle')} className="font-semibold text-destructive">
                  {updated ? ' · ' : ''}{SAVE_LABEL.error}
                </span>
              )}
            </span>
          </div>
          {shared && (
            <SharedKnowledgeBanner
              bannerRef={bannerRef}
              users={users}
              editing={editing}
              onToggle={() => void toggleEditing()}
              onOpenTopic={onOpenTopic}
            />
          )}
          {loading ? (
            <div className="relative min-h-[120px]"><LoadingVeil label={t('loading')} /></div>
          ) : error ? (
            <div className="text-xs text-destructive">{t('readFailed')}</div>
          ) : (
            <>
              {doc.externalChange && (
                <ExternalWriteBar
                  onLoadDisk={doc.loadExternalVersion}
                  onKeepMine={doc.keepLocalVersion}
                />
              )}
              {dirty && (
                <ReviewDirtyBar
                  open={annotationsOpen}
                  onToggle={() => setAnnotationsOpen(v => !v)}
                  busy={review.busy}
                  onAcceptAll={review.acceptAll}
                />
              )}
              <div
                ref={setBodyEl}
                data-shared-editing={shared && editing ? '' : undefined}
                className={cn(EDITOR_FLOW, shared && editing && '-mx-3 rounded-lg px-3 py-2.5 outline-[1.5px] outline-offset-0 outline-warning/55 outline-dashed')}
              >
                <ReviewBody
                  onOpenBook={onOpenBook}
                  content={content}
                  body={body}
                  editor={writable ? (
                    <WikiEditor
                      onOpenBook={onOpenBook}
                      key={`${rel}:${editorKey}`}
                      body={draft}
                      onChange={setDraft}
                      document={doc.document}
                      onDocumentChange={doc.setDocument}
                      names={names}
                      rel={rel}
                      fromType={page.type}
                      onOpenPage={onOpenPeek}
                      onSuggestingChange={doc.setSuggesting}
                      getTopicRel={() => topicRel}
                      locate={locate}
                      onLocated={onLocated}
                      kind={page.type === 'output' ? 'output' : 'wiki'}
                      focusEnd={focusPending}
                      onFocusedEnd={() => setFocusPending(false)}
                    />
                  ) : undefined}
                  names={names}
                  fromType={page.type}
                  rel={rel}
                  changes={dirty && annotationsOpen ? review.changes : []}
                  busy={review.busy}
                  onAccept={review.accept}
                  onRevert={review.revert}
                  onAcceptAll={review.acceptAll}
                  onRevertAll={review.revertAll}
                  snapshot={review.snapshot}
                  onAcceptSnapshot={review.acceptSnapshot}
                  onCollapse={() => setAnnotationsOpen(false)}
                  onOpenPage={onOpenPeek}
                />
              </div>
              <PageReferences page={page} markdown={writable ? draft : body} onOpenBook={onOpenBook} />
            </>
          )}
          <div className="mt-6">
            <OutputCitations page={page} index={index} onOpenPage={target => onOpenPeek(target)} />
          </div>
          {shared && <KnowledgeBacklinks bookIds={materialIds} onOpen={onOpenMaterial} />}
        </>
      )}
    </DocCardFrame>
  );
}
