/**
 * DigestDocument — 订阅「动态」视图首标签的内容：某一天的信息速递（信息速递 · 批 2，PRD §3.3 / §3.7）。
 *
 * 版式与主题总结页同一套（DocCardFrame：版心 760、右侧可收起目录）：标题「10月9日 信息速递」、meta 行
 * 「信息速递 · 08:00 生成 · 已保存 / 已编辑」，正文是 WikiEditor（所见即所得、自动保存），出处角标
 * `[[feed:<id>]]` 由 FeedCitationView 画。文件读写见 services/digest/digestFile。
 *
 * 自动保存只认用户真的动过手（键盘、粘贴、剪切、拖放）：编辑器挂载时 Markdown 往返可能把正文规整一遍，
 * 那不算用户编辑，不能因此把 edited_by_user 置 true、挡住 agent 下次重跑。停笔 800ms 落盘，离开时补存。
 * 磁盘上被 MCP 重写（收到 reading:digest-written，或窗口重新聚焦）且本地没有没存的改动时，原地换成新内容。
 *
 * 没有这一天的文件时分三种：从没生成过（开启引导）、今天还没生成（指向最近一份）、往期这天没有生成。
 *
 * 审查（工具面 V3 批 4）：用户存盘时同时 markUserEdit——这一天记成「用户写过」、快照推到这一版。之后 AI 重写
 * （MCP 不再因为用户改过而拒绝），打开时磁盘内容与快照一比就出批注：顶上提示条（全部保留 / 全部撤销 / 收起），
 * 正文逐块只读、改动处插批注卡逐条保留或撤销；app 关着时写的也一样。审查态推给 wikiIndexStore，
 * 日期标签据此出小点。速递不在 wiki 索引里，usePageReview 用 `{ always: true }` 显式开启。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronRight } from '@/components/ui/icons';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { DOC_H1, DOC_META, DocCardFrame } from '@/components/wiki/DocCard';
import { CollapsibleOutline } from '@/components/wiki/TopicDocumentOutline';
import { ReviewDirtyBar } from '@/components/wiki/ReviewAnnotation';
import { ReviewBody } from '@/components/wiki/ReviewBody';
import { usePageReview, type PageReview } from '@/components/wiki/usePageReview';
import { WikiEditor } from '@/components/wiki/WikiEditor';
import type { OpenPeek } from '@/components/wiki/peekContext';
import {
  DIGEST_WRITTEN_EVENT, digestRel, localDate, monthDayLabel, readDigest, saveEditedDigest, type DigestDoc,
} from '@/services/digest/digestFile';
import { markUserEdit } from '@/services/wiki/pageAttribution';
import type { WikiNameIndex } from '@/services/wiki/pageView';
import { useInboxStore } from '@/stores/inboxStore';
import { useWikiIndexStore } from '@/stores/wikiIndexStore';
import { LoadingVeil } from '@/components/LoadingVeil';

const EDITOR_FLOW = '[&_[data-slot=wiki-editor]]:h-auto [&_[data-slot=wiki-editor]]:overflow-visible [&_[data-slot=wiki-editor]]:p-0';
const SAVE_DELAY = 800;
const OUTLINE_OPEN_KEY = 'inbox.digestOutlineOpen';

function readOutlineOpen(): boolean {
  try { return localStorage.getItem(OUTLINE_OPEN_KEY) !== 'false'; } catch { return true; }
}
function writeOutlineOpen(open: boolean) {
  try { localStorage.setItem(OUTLINE_OPEN_KEY, String(open)); } catch { /* 存不下就只在这次会话里生效 */ }
}

function clock(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

type SaveState = 'idle' | 'saving' | 'error';

/** 空状态里的一行说明 + 可选动作，版心里靠上居左（与总结页「加载中」同一位置） */
function Notice({ text, action }: { text: string; action?: { label: string; onClick: () => void; solid?: boolean } }) {
  return (
    <div className="flex flex-wrap items-center gap-3 py-2 text-xs text-muted-foreground">
      <span>{text}</span>
      {action && (action.solid ? (
        <Button className="h-7 px-3 text-xs" onClick={action.onClick}>{action.label}</Button>
      ) : (
        <button type="button" onClick={action.onClick} className="inline-flex items-center gap-0.5 text-primary hover:underline">
          {action.label}<ChevronRight className="size-3" />
        </button>
      ))}
    </div>
  );
}

export function DigestDocument({
  root, date, dates, names, onFocusIn, onOpenPage, onPickDate, onStart, onShowItems, embedded = false,
}: {
  root: string;
  date: string;
  /** 有速递的日期，旧 → 新（判断「从没生成过」「最近一份是哪天」） */
  dates: string[];
  names: WikiNameIndex;
  onFocusIn: () => void;
  /** 正文里的 `[[主题名]]`、「说法不同」链接 */
  onOpenPage: OpenPeek;
  onPickDate: (date: string) => void;
  /** 从没生成过：打开开启引导 */
  onStart: () => void;
  /** 「在条目里看这一天」：切到条目视图并带这一天的筛选 */
  onShowItems: (date: string) => void;
  /** 嵌在概览的速递卡片里：日期已经写在报头上，标题只留给读屏；外层留白收窄 */
  embedded?: boolean;
}) {
  const { t } = useTranslation('digest');
  const [doc, setDoc] = useState<DigestDoc | null>(null);
  const [loading, setLoading] = useState(true);
  /** 换了内容（重读、换天）就换编辑器实例，正文从新内容起 */
  const [editorKey, setEditorKey] = useState(0);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [outlineOpen, setOutlineOpen] = useState(readOutlineOpen);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [bodyEl, setBodyEl] = useState<HTMLDivElement | null>(null);

  // 最新值给计时器与卸载收尾用
  const docRef = useRef<DigestDoc | null>(null);
  docRef.current = doc;
  /** 用户动过手之后的正文；null = 没有没存的改动 */
  const pending = useRef<string | null>(null);
  const touched = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 当前这一天的审查：flush 可能在换天之后才跑（卸载收尾），按 rel 对上了才推本地快照 */
  const reviewRef = useRef<{ rel: string; review: PageReview } | null>(null);

  const flush = useCallback(async () => {
    if (timer.current) { clearTimeout(timer.current); timer.current = null; }
    const body = pending.current;
    const current = docRef.current;
    if (body === null || !current) return;
    pending.current = null;
    setSaveState('saving');
    try {
      const next = await saveEditedDigest(root, current, body);
      const rel = digestRel(current.meta.date);
      // 记成用户写过、快照推到这一版：之后 AI 重写才有得比；用户自己写的不进审查
      await markUserEdit(root, rel, next.text).catch(() => { /* 归属记不上不影响保存 */ });
      if (reviewRef.current?.rel === rel) reviewRef.current.review.noteUserSave(next.text);
      // 存的这一拍里又改了：留着新的待存正文，只把页头换成已编辑
      docRef.current = next;
      setDoc(next);
      setSaveState('idle');
    } catch {
      pending.current = pending.current ?? body;
      setSaveState('error');
    }
  }, [root]);

  const load = useCallback(async (opts?: { quiet?: boolean }) => {
    if (pending.current !== null) return; // 本地有没存的改动：不拿磁盘的盖掉
    if (!opts?.quiet) setLoading(true);
    const next = await readDigest(root, date);
    if (pending.current !== null) return;
    const same = next && docRef.current
      && next.body === docRef.current.body && next.meta.editedByUser === docRef.current.meta.editedByUser
      && next.meta.generatedAt === docRef.current.meta.generatedAt;
    if (!same) {
      setDoc(next);
      setEditorKey(k => k + 1);
      touched.current = false;
    }
    setLoading(false);
  }, [root, date]);

  // 换天：先把上一天没存的存掉，再读这一天
  useEffect(() => {
    touched.current = false;
    // 上一天的收尾（cleanup 里的 flush）已经同步拿走了它的文档；这里先清掉，免得读盘期间标题是新日期、正文还是旧的
    if (docRef.current && docRef.current.meta.date !== date) { docRef.current = null; setDoc(null); }
    void load();
    return () => { void flush(); };
  }, [date, load, flush]);

  // MCP 写了这一天 / 窗口重新聚焦：没有没存的改动就重读
  useEffect(() => {
    const onWritten = (e: Event) => {
      const written = (e as CustomEvent<{ date?: string }>).detail?.date;
      if (!written || written === date) void load({ quiet: true });
    };
    const onFocus = () => { void load({ quiet: true }); };
    window.addEventListener(DIGEST_WRITTEN_EVENT, onWritten);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener(DIGEST_WRITTEN_EVENT, onWritten);
      window.removeEventListener('focus', onFocus);
    };
  }, [date, load]);

  const onChange = useCallback((markdown: string) => {
    if (!touched.current || !docRef.current) return;
    if (markdown === docRef.current.body && pending.current === null) return;
    pending.current = markdown;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void flush(); }, SAVE_DELAY);
  }, [flush]);

  const markTouched = () => { touched.current = true; };

  const rel = digestRel(date);
  const reload = useCallback(() => { void load({ quiet: true }); }, [load]);
  const review = usePageReview(rel, doc?.text ?? '', undefined, reload, { always: !!doc });
  reviewRef.current = { rel, review };
  const dirty = review.state === 'dirty';
  const [annotationsOpen, setAnnotationsOpen] = useState(true);
  useEffect(() => { setAnnotationsOpen(true); }, [date]);
  // 审查态推给全局：日期标签上的小点看它
  const setReviewState = useWikiIndexStore(s => s.setReviewState);
  useEffect(() => {
    if (review.state) setReviewState(rel, review.state);
  }, [rel, review.state, setReviewState]);

  // 之后又来了新动态：窗口截止之后到达、没删掉的条目
  const items = useInboxStore(s => s.items);
  const windowEnd = doc?.meta.windowEnd ?? null;
  const newer = useMemo(
    () => windowEnd !== null && items.some(item => item.status !== 'ignored' && item.fetchedAt > windowEnd),
    [items, windowEnd],
  );

  const today = localDate();
  const title = t('dateNav.title', { date: monthDayLabel(date) });
  const latest = [...dates].reverse().find(d => d < date) ?? null;

  const outline = doc ? {
    open: outlineOpen,
    content: (
      <CollapsibleOutline
        body={bodyEl}
        scrollRef={scrollRef}
        open={outlineOpen}
        onToggle={() => setOutlineOpen(open => { writeOutlineOpen(!open); return !open; })}
      />
    ),
  } : undefined;

  let content;
  if (loading && !doc) {
    content = <div className="relative min-h-[240px]"><LoadingVeil label={t('document.loading')} /></div>;
  } else if (!doc) {
    content = !dates.length ? (
      <Notice text={t('document.neverGenerated')} action={{ label: t('document.enable'), onClick: onStart, solid: true }} />
    ) : date === today ? (
      <Notice
        text={t('document.todayNotYet')}
        action={latest ? { label: t('document.viewDate', { date: monthDayLabel(latest) }), onClick: () => onPickDate(latest) } : undefined}
      />
    ) : (
      <Notice text={t('document.noneThatDay')} />
    );
  } else {
    const generated = doc.meta.generatedAt;
    const status = saveState === 'saving' ? t('document.saving')
      : saveState === 'error' ? t('document.saveFailed')
        : doc.meta.editedByUser ? t('document.edited') : t('document.saved');
    content = (
      <>
        <div className={DOC_META}>
          <span data-digest-meta className="text-meta text-muted-foreground tabular-nums">
            {t('document.metaLabel')}{generated ? ` · ${t('document.generatedAt', { time: clock(generated) })}` : ''}{' · '}
            <span className={cn(saveState === 'error' && 'font-semibold text-destructive')}>{status}</span>
          </span>
        </div>
        {newer && (
          <p className="-mt-3 mb-5 text-meta text-muted-foreground">{t('document.newerItems')}</p>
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
          className={EDITOR_FLOW}
          onKeyDownCapture={markTouched}
          onPasteCapture={markTouched}
          onCutCapture={markTouched}
          onDropCapture={markTouched}
        >
          <ReviewBody
            content={doc.text}
            body={doc.body}
            editor={(
              <WikiEditor
                key={`${date}:${editorKey}`}
                body={doc.body}
                onChange={onChange}
                names={names}
                rel={rel}
                onOpenPage={onOpenPage}
                kind="output"
                // 速递不在 wiki 索引里，复制出去不给它挂「出自哪一页」的出处（那会指向一个查不到的页面）；
                // 段落里的订阅条目角标随内容照常带走
                citable={false}
              />
            )}
            names={names}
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
            onOpenPage={onOpenPage}
            blockEditor
          />
        </div>
        <div className="mt-8 border-t border-border-soft pt-3">
          <button
            type="button"
            onClick={() => onShowItems(date)}
            className="inline-flex items-center gap-0.5 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('document.showItems')}<ChevronRight className="size-3" />
          </button>
        </div>
      </>
    );
  }

  return (
    <DocCardFrame
      dataPeek={digestRel(date)}
      onFocusIn={onFocusIn}
      scrollRef={scrollRef}
      outline={outline}
      wide={dirty && annotationsOpen && review.changes.length > 0}
      wrapClassName={embedded ? 'px-3 pt-2 pb-16' : undefined}
      cardClassName={embedded ? 'px-4 pt-4' : undefined}
    >
      <h2 className={embedded ? 'sr-only' : DOC_H1}>{title}</h2>
      {content}
    </DocCardFrame>
  );
}
