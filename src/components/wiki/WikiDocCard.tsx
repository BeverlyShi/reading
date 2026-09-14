/**
 * WikiDocCard — 把一页 wiki 放进文档卡片里读写（主题工作区的非主标签、资料页右侧共用，照原型 `P.pageBody`）。
 *
 * 卡片头：h1（20px / 700）+ 元信息 chip 行。内容总结写文件路径与「看原文」，产出写「产出」与「来自主题」，
 * 各类都带保存状态。概念 / 实体页多一条共享横幅：默认只读，点「编辑」进暖色警示态，编辑器才可写；
 * 点「完成」先 flush 再退出。编辑态只记在这张卡片里，切到别的标签（active=false）就退回只读。
 * 调用方可以带一次性意图 startEditing（新建的页面）：挂上或换到这一页时共享页直接进编辑态，进了就回调让调用方擦掉；
 * 同时记下「待聚焦」，等编辑器可写并挂好后把光标放到正文末尾，聚焦一次就清掉（平时打开页面不抢焦点）。
 * 页尾：「被 N 篇输出引用」与概念 / 实体的「出现在这些资料里」。
 *
 * 读-改-存-审整套仍在 useWikiDocument：审查横幅、所见即所得、停笔自动保存与 PeekColumn 同一口径。
 */

import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react';
import { BookOpen, Pin } from 'lucide-react';
import { toast } from 'sonner';
import { splitFrontmatter } from '@/services/wiki/frontmatter';
import { formatMonthDayFromMs, type WikiNameIndex } from '@/services/wiki/pageView';
import type { WikiIndex, WikiPage } from '@/services/wiki/wikiIndex';
import { booksUsingKnowledge, topicsUsingKnowledge } from '@/services/topics/knowledgeUsage';
import { useBookStore } from '@/stores/bookStore';
import { cn } from '@/lib/utils';
import { flashElement, truncateTitle } from '@/components/topics/topicVisuals';
import '@/components/topics/topicHome.css';
import {
  CHIP, CHIP_BRAND, CHIP_LINK, DOC_H1, DOC_META, DocCardFrame, docTitle, KnowledgeBacklinks, SharedKnowledgeBanner,
} from './DocCard';
import { OutputCitations } from './OutputCitations';
import type { OpenPeek } from './peekContext';
import { ReviewBody } from './ReviewBody';
import { ReviewDirtyBar } from './ReviewAnnotation';
import { SAVE_LABEL, useWikiDocument } from './useWikiDocument';
import { WikiEditor } from './WikiEditor';

/** 卡片里的编辑器不自带滚动与内边距：滚动归卡片外层 */
const EDITOR_FLOW = '[&_[data-slot=wiki-editor]]:h-auto [&_[data-slot=wiki-editor]]:overflow-visible [&_[data-slot=wiki-editor]]:p-0';

export function WikiDocCard({
  rel, page, index, names, active = true, readOnly = false, onFocusIn,
  onOpenPeek, onOpenBook, onOpenOriginal, onOpenTopic, onOpenMaterial, fromTopic, locate, onLocated, navigationRef, startEditing = false, onStartedEditing,
}: {
  rel: string;
  /** 不在索引里（悬空）时为 undefined */
  page: WikiPage | undefined;
  index: WikiIndex;
  names: WikiNameIndex;
  /** 当前是不是屏幕上这一页；切走就退出共享页编辑态 */
  active?: boolean;
  /** 内容总结等非共享页的只读（资料栏开出来的侧预览）；共享页由编辑态决定 */
  readOnly?: boolean;
  onFocusIn?: () => void;
  /** 正文里的 wiki 链接、「被输出引用」 */
  onOpenPeek: OpenPeek;
  onOpenBook?: (bookId: string) => void;
  /** 内容总结的「看原文」 */
  onOpenOriginal?: (bookId: string) => void;
  /** 共享横幅里的主题 chip */
  onOpenTopic: (rel: string) => void;
  /** 页尾「出现在这些资料里」的资料 chip */
  onOpenMaterial: (bookId: string) => void;
  /** 在主题工作区里：产出页头出「来自主题」chip，点了回研究笔记 */
  fromTopic?: { rel: string; title: string; onOpen: () => void };
  locate?: { blockId: string; seq: number };
  onLocated?: () => void;
  navigationRef?: Ref<{ flush: () => Promise<boolean> }>;
  /** 一次性意图：挂载或换页时直接进共享页编辑态（新建的概念 / 实体页免点「编辑」） */
  startEditing?: boolean;
  /** 已经按 startEditing 处理过这一页（页面进了索引才算）：调用方据此擦掉意图，只生效一次 */
  onStartedEditing?: () => void;
}) {
  const doc = useWikiDocument(rel);
  const { content, draft, setDraft, loading, error, editorKey, editable, review, saveState, flush } = doc;
  useImperativeHandle(navigationRef, () => ({ flush }), [flush]);
  const books = useBookStore(s => s.books);
  const body = useMemo(() => splitFrontmatter(content).body, [content]);
  // 与主题页同款：打开有未审查改动的页面时批注默认展开；换页重新展开
  const [annotationsOpen, setAnnotationsOpen] = useState(true);
  useEffect(() => { setAnnotationsOpen(true); }, [rel]);

  const shared = page?.type === 'concept' || page?.type === 'entity';
  const [editing, setEditing] = useState(false);
  const bannerRef = useRef<HTMLDivElement>(null);
  /** 按 startEditing 打开的这一页还欠一次聚焦：编辑器挂好后光标落到正文末尾 */
  const [focusPending, setFocusPending] = useState(false);
  useEffect(() => { setEditing(false); setFocusPending(false); }, [rel]);
  const startedRef = useRef(onStartedEditing);
  startedRef.current = onStartedEditing;
  const pageKnown = page !== undefined;
  // 排在「换页回到只读」之后：同一轮里后写的 true 生效。StrictMode 双调用时两轮结果一样，擦意图是幂等的
  useEffect(() => {
    if (!startEditing || !pageKnown) return;
    if (shared) setEditing(true);
    setFocusPending(true);
    startedRef.current?.();
  }, [rel, startEditing, pageKnown, shared]);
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
      toast.error('保存失败，请重试后再点完成');
      return;
    }
    setEditing(false);
    toast(users.length > 1 ? `已保存，${users.length} 个主题里看到的都是新版本` : '已保存');
  };

  const writable = editable && (shared ? editing : !readOnly);
  const dirty = review.state === 'dirty';
  const updated = page ? formatMonthDayFromMs(page.mtimeMs) : null;

  return (
    <DocCardFrame dataPeek={rel} onFocusIn={onFocusIn}>
      {!page ? (
        <div className="text-[13px] text-muted-foreground">库中没有这个页面</div>
      ) : (
        <>
          <h1 className={DOC_H1}>{docTitle(page, books)}</h1>
          <div className={DOC_META}>
            {page.type === 'source' && <span className={CHIP} title={rel}><span className="truncate">{rel}</span></span>}
            {page.type === 'source' && page.bookId && onOpenOriginal && (
              <button type="button" onClick={() => onOpenOriginal(page.bookId!)} className={CHIP_LINK}>
                <BookOpen aria-hidden="true" className="size-[11px]" /><span>看原文</span>
              </button>
            )}
            {page.type === 'output' && <span className={CHIP_BRAND}>产出</span>}
            {page.type === 'output' && fromTopic && page.outLinks.includes(fromTopic.rel) && (
              <button type="button" title={fromTopic.title} onClick={fromTopic.onOpen} className={CHIP_LINK}>
                <Pin aria-hidden="true" className="size-[11px]" />
                <span className="truncate">来自主题：{truncateTitle(fromTopic.title, 16)}</span>
              </button>
            )}
            <span
              title="自动保存：停笔即落盘，稍后记入 git"
              className={cn('text-[11px] text-muted-foreground tabular-nums', saveState === 'error' && 'text-danger')}
            >
              {SAVE_LABEL[saveState]}{updated ? ` · ${updated}更新` : ''}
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
            <div className="text-[13px] text-muted-foreground">加载中…</div>
          ) : error ? (
            <div className="text-[13px] text-danger">读取失败</div>
          ) : (
            <>
              {dirty && (
                <ReviewDirtyBar
                  count={review.changes.length}
                  open={annotationsOpen}
                  onToggle={() => setAnnotationsOpen(v => !v)}
                  busy={review.busy}
                  onAcceptAll={review.markSeen}
                />
              )}
              <div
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
                  onOpenPage={onOpenPeek}
                />
              </div>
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
