/**
 * TranscriptReaderPage — 音视频原文页（PRD 5.3「音视频原文页」）。
 *
 * 自上而下：页头一行元信息（类型 · 时长 · 录制时间 · 来源 · 「文字稿由 AI 转写」小标）→ 简介（有才显示，前 3 行，
 * 时间点可点）→ 播放器模块（统一外框，可收起成贴顶的迷你播放条）→ 文字稿。
 * 文字稿按说话人分段、段内逐句可点：点时间点或任意一句从那里播，正在播的句子浅灰底、那一段的时间点变黑；
 * 「跟着播放滚动」默认开，播放中用户自己滚动就关掉，底部浮出「回到正在播放的位置」。
 * 划选文字出阅读器统一的选中工具条（复制带出处角标 · AI 伴读 · 摘录）；出处位置用时间 `t:<ms>`（红线②：不套 CFI）。
 * 进度用播放时间持久化。
 * YouTube 资料（sourceUrl 是 YouTube）播在线视频流（主进程 yt-dlp 取直链，见 YouTubeStream）：不算波形、不下载；
 * 地址约 6 小时过期，放着放着断了就重取一次、接着原来的时间。为转写下到本地的音频只给转写用，播放照旧走在线流。
 */
import { memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ClipboardEvent, ReactNode, Ref, SyntheticEvent } from 'react';
import { invoke, localFileUrl, openUrl } from '@/platform';
import { ArrowDown, CalendarDays, Clock, File, Link2, TriangleAlert } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import { cn } from '@/lib/utils';
import { useBookStore } from '@/stores/bookStore';
import { useTranslationStore } from '@/stores/translationStore';
import { useSaveExcerpt } from '@/hooks/useSaveExcerpt';
import { isDesktop } from '@/services/env';
import { getExtension, getFileName } from '@/services/fileService';
import { translate } from '@/services/translationService';
import { getContentRawText } from '@/services/contentRawService';
import { canonicalYouTubeUrl, youTubeVideoIdOf } from '@/services/youtube';
import { sourceHost } from '@/services/library/materialsFilter';
import { formatMonthDayFromMs } from '@/services/wiki/pageView';
import { TranslationBubble } from '@/components/TranslationBubble';
import { SelectionActionBar } from '@/components/SelectionActionBar';
import { copySelectionAsBookRef, writeSelectionAsBookRef } from '@/lib/readerCopy';
import { bookShortId } from '@reading/core/tools';
import { aiCompanionAvailable, askAiAbout } from '@/services/aiCompanion';
import { toContainerCoords } from '@/lib/selectionCoords';
import {
  loadTranscriptParagraphs,
  getTranscriptPosition,
  saveTranscriptPosition,
  formatClock,
  splitTimecodes,
  type TranscriptParagraph,
  type TranscriptSentence,
} from '@/services/transcriptReadService';
import { LoadingVeil } from '@/components/LoadingVeil';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { TranscribeButton } from '@/components/transcript/TranscribeAction';
import { MediaPlayer, PLAYBACK_RATES, type MediaEvents } from '@/components/transcript/MediaPlayer';
import { useWaveformPeaks } from '@/components/transcript/useWaveformPeaks';
import { DOC_H1 } from '@/components/wiki/DocCard';
import { useYouTubeStream, YouTubeStreamStatus } from '@/components/ArticleReader/YouTubeStream';
import { YouTubePoster } from '@/components/transcript/YouTubePoster';
import { grantChromeLoginConsent, hasChromeLoginConsent } from '@/services/youtubePlayback';
import type { MediaTruncation } from '@reading/core/transcribe';
import { useBook } from '@/hooks/data';

/** 转写稿里一句的位置写法（`t:<毫秒>`），与库里转写段落块的 cfi 同一口径 */
const TIME_CFI_PREFIX = 't:';

const VIDEO_EXTS = ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi'];
/** 跟随滚动的节流间隔 */
const FOLLOW_THROTTLE_MS = 600;
/** 半截文件最多跳到真实音频结尾前这么多毫秒：跳到数据之外播放器会直接报错 */
const TRUNCATED_SEEK_MARGIN_MS = 500;
/** YouTube 流报错后重取地址的最小间隔：重取来的地址还是放不了就不再重取，报放不了 */
const YOUTUBE_REFRESH_GAP_MS = 60_000;

/** 说话人编号 → 展示名（BEV-250 diarization）。0 基转 1 基，更符合人类阅读。 */
function speakerLabel(id: number): string {
  return i18n.t('reader:transcript.speaker', { n: id + 1 });
}

/** 相邻两句之间要不要补空格：拉丁文字的句子 ASR 不一定带尾空格，中文不需要 */
function needsSpace(prev: string, next: string): boolean {
  return /[A-Za-z0-9.,;:!?'")\]]$/.test(prev) && /^[A-Za-z0-9"'(\[]/.test(next);
}

/** 选区起点所在的那句 → `t:<ms>`；不在文字稿里返回 null */
function selectionPosition(sel: Selection | null, root: HTMLElement | null): string | null {
  if (!sel || sel.rangeCount === 0 || !root) return null;
  const node = sel.getRangeAt(0).startContainer;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  const hit = el?.closest('[data-sentence-ms]');
  if (!hit || !root.contains(hit)) return null;
  return `${TIME_CFI_PREFIX}${hit.getAttribute('data-sentence-ms')}`;
}

/** 当前句 = startMs ≤ 当前播放时间的最后一句（按 startMs 升序，二分） */
function sentenceIndexAt(sentences: TranscriptSentence[], ms: number): number {
  if (!sentences.length || ms < sentences[0].startMs) return -1;
  let lo = 0, hi = sentences.length - 1, ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sentences[mid].startMs <= ms) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return ans;
}

/** 命令式句柄：供工作台在 AI 引用点句跳播时驱动播放器（红线②：用时间，不套 CFI）。 */
export interface TranscriptReaderHandle {
  seekTo: (ms: number) => void;
}

const TranscriptBody = memo(function TranscriptBody({ paragraphs, offsets, curSeg, curPara, sentenceEls, seekLabel }: {
  paragraphs: TranscriptParagraph[];
  /** 每段第一句在整篇里的序号 */
  offsets: number[];
  curSeg: number;
  curPara: number;
  sentenceEls: React.RefObject<(HTMLSpanElement | null)[]>;
  seekLabel: string;
}) {
  return (
    <>
      {paragraphs.map((p, pi) => (
        <div key={pi} data-transcript-para="" className="grid grid-cols-[56px_minmax(0,1fr)] gap-x-3 py-2.5">
          {/* 时间点一列：左对齐的小胶囊，正在播的那段变黑 */}
          <div>
            <button
              type="button"
              data-seek-ms={p.startMs}
              title={seekLabel}
              className={cn(
                'mt-px h-[22px] cursor-pointer rounded-md px-1.5 text-meta tabular-nums transition-colors hover:bg-muted hover:text-foreground',
                pi === curPara ? 'text-foreground' : 'text-fg-4',
              )}
            >
              {formatClock(p.startMs)}
            </button>
          </div>
          <div className="min-w-0">
            {p.speakerId != null && (
              <div className="text-xs leading-6 font-semibold text-foreground">{speakerLabel(p.speakerId)}</div>
            )}
            {/* design-token-exception: 文字稿正文照原型 14 / 1.9，比界面字号行高大 */}
            <p className="text-sm leading-[1.9] text-foreground/80">
              {p.sentences.map((s, si) => {
                const flat = offsets[pi] + si;
                return (
                  <span key={s.idx}>
                    {si > 0 && needsSpace(p.sentences[si - 1].text, s.text) ? ' ' : null}
                    <span
                      ref={el => { sentenceEls.current[flat] = el; }}
                      data-seek-ms={s.startMs}
                      data-sentence-ms={s.startMs}
                      className={cn(
                        'cursor-pointer rounded-sm transition-colors',
                        flat === curSeg ? 'bg-foreground/8 text-foreground' : 'hover:bg-muted',
                      )}
                    >
                      {s.text}
                    </span>
                  </span>
                );
              })}
            </p>
          </div>
        </div>
      ))}
    </>
  );
});

/** 页头元信息里带小图标的一项 */
function MetaItem({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1 [&_svg]:size-3 [&_svg]:shrink-0">
      {icon}<span className="truncate">{children}</span>
    </span>
  );
}

/** 简介：前 3 行，其余折叠；里面的时间点可点跳播 */
function TranscriptIntro({ text, onSeek }: { text: string; onSeek: (ms: number) => void }) {
  const { t } = useTranslation('reader');
  const [open, setOpen] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const bodyRef = useRef<HTMLParagraphElement | null>(null);
  const pieces = useMemo(() => splitTimecodes(text), [text]);
  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (el && !open) setOverflow(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);

  return (
    <section data-transcript-intro="" className="rounded-lg bg-muted px-4 py-3">
      <div className="mb-1 text-meta text-muted-foreground">{t('transcript.intro')}</div>
      <p ref={bodyRef} className={cn('text-ui leading-prose whitespace-pre-line text-foreground', !open && 'line-clamp-3')}>
        {pieces.map((piece, i) => piece.ms != null ? (
          <button
            key={i}
            type="button"
            onClick={() => onSeek(piece.ms!)}
            title={t('transcript.seekHere')}
            className="cursor-pointer tabular-nums underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground"
          >
            {piece.text}
          </button>
        ) : <span key={i}>{piece.text}</span>)}
      </p>
      {(overflow || open) && (
        <button
          type="button"
          onClick={() => setOpen(v => !v)}
          className="mt-1 cursor-pointer text-meta text-muted-foreground hover:text-foreground"
        >
          {open ? t('transcript.introLess') : t('transcript.introMore')}
        </button>
      )}
    </section>
  );
}

export function TranscriptReaderPage({
  bookId,
  initialSeekMs,
  ref,
}: {
  bookId: string;
  /** 挂载 / 变化时跳到的时刻（毫秒；书角标 `t:<ms>`、「看原文·进原书这一处」）。优先于上次播放位置；空 = 沿用上次。 */
  initialSeekMs?: number | null;
  /** BEV-218④：命令式跳播句柄（React 19 ref prop；工作台 AI 引用点句跳播用） */
  ref?: Ref<TranscriptReaderHandle>;
}) {
  const { t } = useTranslation('reader');
  const book = useBook(bookId);
  const saveProgress = useBookStore(s => s.saveProgress);
  const transcribing = useBookStore(s => s.transcribingIds.has(bookId));
  const transcribeView = useBookStore(s => s.transcribeProgress[bookId]);
  const transcribeError = useBookStore(s => s.transcribeErrors[bookId]);
  const retryTranscription = useBookStore(s => s.retryTranscription);
  const downloading = useBookStore(s => s.downloadingIds.has(bookId));
  const downloadMedia = useBookStore(s => s.downloadMedia);

  // BEV-218②：划词翻译与摘录（复用 ReaderPage 的选区→操作条→气泡 那套，store/组件全复用）
  const { bubble, setBubble, closeBubble, apiKey, loadApiKey } = useTranslationStore();
  const saveExcerpt = useSaveExcerpt();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const transcriptRef = useRef<HTMLDivElement | null>(null);
  /** 当前选区起点那句的时间位置（复制 / 摘录带出处用） */
  const selPosRef = useRef<string | null>(null);
  useEffect(() => { void loadApiKey(); }, [loadApiKey]);

  const handleMouseUp = useCallback(() => {
    const sel = window.getSelection();
    const text = sel?.toString().trim() ?? '';
    if (!sel || sel.isCollapsed || !text || !rootRef.current) return;
    // 只认文字稿正文里的划选：标题、元信息、简介、转写进度这些界面文字选中了不出工具条
    const body = transcriptRef.current;
    if (!body || !sel.anchorNode || !sel.focusNode || !body.contains(sel.anchorNode) || !body.contains(sel.focusNode)) {
      closeBubble();
      return;
    }
    selPosRef.current = selectionPosition(sel, body);
    const coords = toContainerCoords(
      sel.getRangeAt(0).getBoundingClientRect(),
      rootRef.current.getBoundingClientRect(),
    );
    setBubble({
      showActionBar: true,
      visible: false,
      ...coords,
      selectedText: text,
      cfiRange: '', // transcript 无 CFI（红线②），时间位置另记在 selPosRef
      contextSentence: text,
      result: null,
      loading: false,
      error: null,
      savedId: null,
    });
  }, [setBubble, closeBubble]);

  const handleActionBarTranslate = useCallback(async () => {
    if (!apiKey) {
      setBubble({ showActionBar: false, visible: true, loading: false, error: i18n.t('reader:translation.noApiKey') });
      return;
    }
    setBubble({ showActionBar: false, visible: true, loading: true, error: null });
    try {
      const result = await translate(bubble.selectedText, bubble.contextSentence, apiKey);
      setBubble({ result, loading: false });
    } catch (err) {
      setBubble({ loading: false, error: String(err).replace('Error: ', '').slice(0, 80) });
    }
  }, [apiKey, bubble.selectedText, bubble.contextSentence, setBubble]);

  const handleActionBarSave = useCallback(async () => {
    if (!book || !bubble.selectedText) return;
    await saveExcerpt({ bookId: book.id, bookTitle: book.title, text: bubble.selectedText, position: selPosRef.current ?? undefined });
    closeBubble();
  }, [book, bubble.selectedText, saveExcerpt, closeBubble]);

  // 复制原文：出处位置是选区起点那句的时间（粘出来的角标点了从那句开始播）
  const handleActionBarCopy = useCallback(async () => {
    if (!book || !bubble.selectedText) return;
    await copySelectionAsBookRef({ selectedText: bubble.selectedText, cfiRange: selPosRef.current ?? '' }, book.id);
    closeBubble();
  }, [book, bubble.selectedText, closeBubble]);

  // Cmd+C 同一份出处
  const handleCopy = useCallback((e: ClipboardEvent<HTMLDivElement>) => {
    const sel = window.getSelection();
    if (writeSelectionAsBookRef(e.clipboardData, sel, book?.id, selectionPosition(sel, transcriptRef.current))) e.preventDefault();
  }, [book?.id]);

  const handleSaveTranslation = useCallback(async () => {
    if (!bubble.result || !book) return;
    const saved = await saveExcerpt({
      bookId: book.id,
      bookTitle: book.title,
      text: bubble.selectedText,
      translation: bubble.result.translation,
      position: selPosRef.current ?? undefined,
    });
    if (saved) setBubble({ savedId: saved.blockId });
  }, [bubble, book, saveExcerpt, setBubble]);

  const handleRetryTranslation = useCallback(async () => {
    if (!bubble.selectedText || !apiKey) return;
    setBubble({ loading: true, error: null });
    try {
      const result = await translate(bubble.selectedText, bubble.contextSentence, apiKey);
      setBubble({ result, loading: false });
    } catch (err) {
      setBubble({ loading: false, error: String(err).replace('Error: ', '').slice(0, 80) });
    }
  }, [bubble.selectedText, bubble.contextSentence, apiKey, setBubble]);

  // ── 数据 ────────────────────────────────────────────────────────────────
  const [paragraphs, setParagraphs] = useState<TranscriptParagraph[] | null>(null);
  const [intro, setIntro] = useState('');
  const { sentences, offsets, paraOf } = useMemo(() => {
    const flat: TranscriptSentence[] = [];
    const offs: number[] = [];
    const owner: number[] = [];
    (paragraphs ?? []).forEach((p, pi) => {
      offs.push(flat.length);
      for (const s of p.sentences) { flat.push(s); owner.push(pi); }
    });
    return { sentences: flat, offsets: offs, paraOf: owner };
  }, [paragraphs]);

  // ── 播放状态 ─────────────────────────────────────────────────────────────
  const [curSeg, setCurSeg] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [currentMs, setCurrentMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [rate, setRate] = useState<number>(1);
  const [collapsed, setCollapsed] = useState(false);
  const [mediaError, setMediaError] = useState(false);
  /** 放行时就找不到文件（真的被移动或删除了）；文件在但放不了是 mediaError */
  const [fileMissing, setFileMissing] = useState(false);
  const [truncation, setTruncation] = useState<MediaTruncation | null>(null);
  /** 半截文件里真实音频的长度（毫秒），正常文件是 Infinity；事件回调里要读最新值，所以放 ref */
  const playableMsRef = useRef(Infinity);
  const [mtimeMs, setMtimeMs] = useState<number | null>(null);
  // 跟随滚动：follow = 开关；detached = 播放中被用户自己滚走了（浮出「回到正在播放的位置」）
  const [follow, setFollow] = useState(true);
  const [detached, setDetached] = useState(false);

  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const sentenceEls = useRef<(HTMLSpanElement | null)[]>([]);
  const restoreMsRef = useRef(0);
  /** 外面要求跳到的时刻，媒体还没就绪时先记着 */
  const pendingSeekRef = useRef<number | null>(initialSeekMs != null && initialSeekMs > 0 ? initialSeekMs : null);
  const lastSaveRef = useRef(0);
  const lastFollowRef = useRef(0);
  const curSegRef = useRef(-1);
  curSegRef.current = curSeg;
  const currentMsRef = useRef(0);
  currentMsRef.current = currentMs;
  const playingRef = useRef(false);
  playingRef.current = playing;

  const youTubeId = book ? youTubeVideoIdOf(book) : null;
  // YouTube 播在线流（桌面版才取得到）；本地下的音频只给转写用。
  // 打开不取：先摆封面，点播放 / 点某一句才取（取一次十来秒，还可能要借登录）
  const youTube = useYouTubeStream(youTubeId && isDesktop() ? youTubeId : null, { autoStart: false });
  const localMediaPath = youTubeId ? undefined : book?.mediaPath;
  const isVideo = youTubeId ? true : localMediaPath ? VIDEO_EXTS.includes(getExtension(localMediaPath).toLowerCase()) : false;
  // ⑤ asset 作用域已收窄为空：播放前先对这一个文件动态授权，授权后再生成可播 URL
  const [mediaUrl, setMediaUrl] = useState('');
  useEffect(() => {
    let cancelled = false;
    const path = localMediaPath;
    setMediaError(false);
    setFileMissing(false);
    setTruncation(null);
    playableMsRef.current = Infinity;
    if (!path || !isDesktop()) { setMediaUrl(''); return; }
    void (async () => {
      try {
        const info = await invoke<{ mtimeMs?: number | null; truncation?: MediaTruncation | null } | undefined>('allow_media_file', { path });
        if (!cancelled) {
          setMtimeMs(info?.mtimeMs ?? null);
          setTruncation(info?.truncation ?? null);
          playableMsRef.current = info?.truncation?.actualMs ?? Infinity;
        }
      } catch {
        // 授权失败仍尝试，至多走 mediaError
        if (!cancelled) setFileMissing(true);
      }
      if (!cancelled) setMediaUrl(localFileUrl(path));
    })();
    return () => { cancelled = true; };
  }, [localMediaPath]);
  const playUrl = youTubeId ? (youTube.state.kind === 'ready' ? youTube.state.url : '') : mediaUrl;
  // 事件回调里要读最新的那份
  const youTubeRef = useRef({ id: youTubeId, stream: youTube, lastRefreshAt: 0 });
  youTubeRef.current.id = youTubeId;
  youTubeRef.current.stream = youTube;
  // 点了封面 / 某一句才开始取流的：取到、元数据就绪后接着放
  const autoPlayRef = useRef(false);
  const startYouTube = useCallback(() => {
    const yt = youTubeRef.current;
    if (!yt.id || yt.stream.state.kind !== 'idle') return;
    autoPlayRef.current = true;
    yt.stream.start();
  }, []);

  // 播客音频还没下到本地（导入时的下载失败了 / 重启过）：打开就补下
  const needsDownload = !!book && !youTubeId && book.format === 'transcript' && !book.mediaPath && !!book.sourceUrl;
  // 补下发起之前的那一帧也算「下载中」，下载失败后才落到「源文件不可用」
  const [downloadKicked, setDownloadKicked] = useState(false);
  useEffect(() => {
    if (needsDownload && book) void downloadMedia(book);
    setDownloadKicked(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsDownload, bookId]);

  const peaks = useWaveformPeaks(isVideo ? '' : mediaUrl, durationMs || null);

  // 载入段落 + 上次播放位置；转写结束时重读一次（提取完的文字稿直接显示出来）
  useEffect(() => {
    if (transcribing) return;
    let cancelled = false;
    void (async () => {
      const [ps, pos] = await Promise.all([
        loadTranscriptParagraphs(bookId).catch(() => []),
        getTranscriptPosition(bookId).catch(() => 0),
      ]);
      if (cancelled) return;
      restoreMsRef.current = pos;
      setParagraphs(ps);
    })();
    return () => { cancelled = true; };
  }, [bookId, transcribing]);

  useEffect(() => {
    let cancelled = false;
    void getContentRawText(bookId).catch(() => '').then(text => { if (!cancelled) setIntro(text.trim()); });
    return () => { cancelled = true; };
  }, [bookId]);

  // 句子表变了（转写完成）按当前时间重算当前句
  useEffect(() => {
    const m = mediaRef.current;
    setCurSeg(sentenceIndexAt(sentences, m ? m.currentTime * 1000 : restoreMsRef.current));
  }, [sentences]);

  // 跟随滚动：当前句变了就把它滚到中间（节流）
  useEffect(() => {
    if (!follow || curSeg < 0) return;
    const wait = Math.max(0, lastFollowRef.current + FOLLOW_THROTTLE_MS - Date.now());
    const timer = setTimeout(() => {
      lastFollowRef.current = Date.now();
      sentenceEls.current[curSeg]?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
    }, wait);
    return () => clearTimeout(timer);
  }, [curSeg, follow]);

  // 播放中用户自己滚动 → 关掉跟随，浮出「回到正在播放的位置」
  const handleUserScroll = useCallback(() => {
    if (!playingRef.current) return;
    setFollow(f => {
      if (f) setDetached(true);
      return false;
    });
  }, []);

  const backToPlaying = useCallback(() => {
    setDetached(false);
    setFollow(true);
    lastFollowRef.current = 0;
    const i = curSegRef.current;
    if (i >= 0) sentenceEls.current[i]?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  }, []);

  const applyTime = useCallback((ms: number) => {
    setCurrentMs(ms);
    const i = sentenceIndexAt(sentences, ms);
    if (i !== curSegRef.current) setCurSeg(i);
  }, [sentences]);

  const seek = useCallback((ms: number, play: boolean) => {
    const m = mediaRef.current;
    if (!m) {
      // 还没有播放器（YouTube 没开始取流）：记下位置，要放的话顺手开始取
      pendingSeekRef.current = ms;
      if (play) startYouTube();
      return;
    }
    const elementMax = Number.isFinite(m.duration) && m.duration > 0 ? m.duration * 1000 : Infinity;
    const max = Math.min(elementMax, playableMsRef.current - TRUNCATED_SEEK_MARGIN_MS);
    const target = Math.max(0, Math.min(ms, max));
    m.currentTime = target / 1000;
    applyTime(target);
    if (play) void m.play().catch(() => {});
  }, [applyTime, startYouTube]);

  const seekTo = useCallback((ms: number) => seek(ms, true), [seek]);

  // BEV-218④：把跳播能力暴露给工作台（AI 引用「t:<ms>」点句跳播）
  useImperativeHandle(ref, () => ({ seekTo }), [seekTo]);

  // 外面要求跳到某一刻（书角标带过来的 t:<ms>）：就绪了直接跳，没就绪等 loadedmetadata
  useEffect(() => {
    if (initialSeekMs == null || initialSeekMs <= 0) return;
    const m = mediaRef.current;
    if (m && m.readyState >= 1) { seek(initialSeekMs, false); setFollow(true); setDetached(false); }
    else pendingSeekRef.current = initialSeekMs;
  }, [initialSeekMs, seek]);

  // 点时间点或任意一句：从那里开始播（拖选文字时不跳）
  const handleTranscriptClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim()) return;
    const hit = (e.target as Element).closest?.('[data-seek-ms]');
    if (!hit) return;
    const ms = Number(hit.getAttribute('data-seek-ms'));
    if (!Number.isFinite(ms)) return;
    if (detached) { setDetached(false); setFollow(true); }
    seek(ms, true);
  }, [seek, detached]);

  const togglePlay = useCallback(() => {
    const m = mediaRef.current;
    if (!m) { startYouTube(); return; }
    if (m.paused) void m.play().catch(() => {});
    else m.pause();
  }, [startYouTube]);

  const skip = useCallback((delta: number) => {
    const m = mediaRef.current;
    if (m) seek(Math.min(m.currentTime * 1000, playableMsRef.current) + delta, false);
  }, [seek]);

  const cycleRate = useCallback(() => {
    setRate(r => {
      const next = PLAYBACK_RATES[(PLAYBACK_RATES.indexOf(r as typeof PLAYBACK_RATES[number]) + 1) % PLAYBACK_RATES.length];
      if (mediaRef.current) mediaRef.current.playbackRate = next;
      return next;
    });
  }, []);

  const events = useMemo<MediaEvents>(() => ({
    onTimeUpdate: (e: SyntheticEvent<HTMLMediaElement>) => {
      const m = e.currentTarget;
      // 半截文件播完时浏览器会把时间直接跳到文件头写的总长
      const ms = Math.min(m.currentTime * 1000, playableMsRef.current);
      applyTime(ms);
      // 节流持久化播放进度（红线②：时间，不用 CFI）
      const now = Date.now();
      if (now - lastSaveRef.current > 3000) {
        lastSaveRef.current = now;
        void saveTranscriptPosition(bookId, ms);
        const totalMs = Math.min(m.duration * 1000, playableMsRef.current);
        if (totalMs > 0) {
          void saveProgress(bookId, { progressPercent: Math.round((ms / totalMs) * 100), lastReadAt: now });
        }
      }
    },
    onLoadedMetadata: (e: SyntheticEvent<HTMLMediaElement>) => {
      const m = e.currentTarget;
      m.playbackRate = rate;
      const totalMs = Math.min(m.duration * 1000, playableMsRef.current);
      if (Number.isFinite(totalMs)) setDurationMs(totalMs);
      const pending = pendingSeekRef.current;
      pendingSeekRef.current = null;
      const pos = pending ?? restoreMsRef.current;
      if (pos > 0 && pos < totalMs - 1000) {
        m.currentTime = pos / 1000;
        applyTime(pos);
      }
      if (autoPlayRef.current) {
        autoPlayRef.current = false;
        void m.play().catch(() => {});
      }
    },
    onDurationChange: (e: SyntheticEvent<HTMLMediaElement>) => {
      const d = Math.min(e.currentTarget.duration * 1000, playableMsRef.current);
      if (Number.isFinite(d) && d > 0) setDurationMs(d);
    },
    onPlay: () => setPlaying(true),
    onPause: () => setPlaying(false),
    onError: () => {
      const yt = youTubeRef.current;
      if (!yt.id) { setMediaError(true); return; }
      setPlaying(false);
      // 流地址过期 / 换了网络：重取一次，接着放到的地方（loadedmetadata 时跳过去）
      const now = Date.now();
      if (now - yt.lastRefreshAt < YOUTUBE_REFRESH_GAP_MS) { yt.stream.fail('playback'); return; }
      yt.lastRefreshAt = now;
      const at = Math.max(mediaRef.current ? mediaRef.current.currentTime * 1000 : 0, currentMsRef.current);
      if (at > 0) pendingSeekRef.current = at;
      yt.stream.refresh();
    },
    // rate 只在 loadedmetadata 时读一次（换源时恢复速度），不必让事件对象跟着变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [applyTime, bookId, saveProgress]);

  const setMediaEl = useCallback((el: HTMLMediaElement | null) => { mediaRef.current = el; }, []);

  // 卸载时存一次最终位置
  useEffect(() => {
    return () => {
      const m = mediaRef.current;
      if (m && m.currentTime > 0) void saveTranscriptPosition(bookId, Math.min(m.currentTime * 1000, playableMsRef.current));
    };
  }, [bookId]);

  // ── 页头元信息 ─────────────────────────────────────────────────────────────
  const ready = !!book?.transcriptReady || sentences.length > 0;
  const totalMs = durationMs || (paragraphs?.length ? paragraphs[paragraphs.length - 1].endMs : 0);
  const recorded = !book?.sourceUrl && mtimeMs ? formatMonthDayFromMs(mtimeMs) : null;
  // 来源：链接导入写作者 / 站点；本地文件只在文件名和标题不一样时写（同名就是重复）
  const fileName = book && !book.sourceUrl ? getFileName(book.mediaPath || book.filePath) : '';
  const source = book
    ? book.sourceUrl
      ? book.author || sourceHost(book.sourceUrl)
      : fileName && fileName.replace(/\.[^.]+$/, '') !== book.title ? fileName : null
    : null;

  const watchUrl = youTubeId ? canonicalYouTubeUrl(youTubeId) : '';
  const youTubeState = youTube.state;
  const youTubeUnavailable = !youTubeId || !isDesktop() || youTubeState.kind === 'ready' ? null
    : youTubeState.kind === 'idle' || (youTubeState.kind === 'loading' && !youTubeState.firstRun) ? (
    <YouTubePoster
      videoId={youTubeId}
      cover={book?.coverData}
      loading={youTubeState.kind === 'loading'}
      durationMs={totalMs}
      onPlay={startYouTube}
    />
  ) : (
    <YouTubeStreamStatus
      stream={youTube}
      frameClassName="aspect-video w-full rounded-md bg-hover"
      onDecline={() => youTube.fail('login-needed')}
      openOnYouTube={(
        <a
          href={watchUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
          onClick={event => { event.preventDefault(); void openUrl(watchUrl).catch(() => {}); }}
        >{t('youtube.openOnYouTubeStandalone')}</a>
      )}
    />
  );

  const unavailable = youTubeUnavailable ?? (downloading || (needsDownload && !downloadKicked) ? (
    <div className="flex items-center gap-2 rounded-md bg-muted px-3 py-2.5 text-xs text-muted-foreground">
      {t('transcript.downloading')}
    </div>
  ) : localMediaPath && isDesktop() && !mediaUrl && !mediaError ? (
    <div className="h-12" />
  ) : mediaError || !playUrl ? (
    <div className="flex items-center gap-2 rounded-md bg-warning/10 px-3 py-2.5 text-xs text-warning">
      <TriangleAlert className="size-3 shrink-0" />
      {fileMissing || !playUrl ? t('transcript.mediaMissing') : t('transcript.mediaUnplayable')}
    </div>
  ) : undefined);

  const truncatedNotice = truncation ? (
    <div data-truncated-notice="" className="flex items-center gap-2 rounded-md bg-warning/10 px-3 py-2.5 text-xs text-warning">
      <TriangleAlert className="size-3 shrink-0" />
      {t('transcript.mediaTruncated', { actual: formatClock(truncation.actualMs), declared: formatClock(truncation.declaredMs) })}
    </div>
  ) : undefined;

  // YouTube 提取文字被要求登录、用户又还没同意借 Chrome 登录：报错里直接给「借用 Chrome 登录并重试」，
  // 不用先去播放器里点一遍（这类网络每个视频都要登录，先点提取文字是常见路径）
  const loginBlocked = !!youTubeId && transcribeError === i18n.t('import:transcribe.youtubeLoginNeeded') && !hasChromeLoginConsent();
  const retryWithChromeLogin = () => {
    grantChromeLoginConsent();
    void retryTranscription(bookId);
  };

  const showCapsule = detached && !follow && curSeg >= 0;

  return (
    <div ref={rootRef} className="relative flex h-full flex-col bg-background">
      <div
        ref={scrollRef}
        onMouseUp={handleMouseUp}
        onWheel={handleUserScroll}
        onTouchMove={handleUserScroll}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        {/* 标题 + 带图标的元信息一行；版心和总结页一致：不封顶、跟着可用宽度走，左右 64、顶 26（同 DOC_WRAP + DOC_CARD） */}
        <div className="flex w-full flex-col gap-5 px-16 pt-6.5 pb-[120px]">
          <header data-transcript-head="">
            {book && <h1 className={cn(DOC_H1, 'mb-0')}>{book.title}</h1>}
            <div data-transcript-meta="" className="mt-1.5 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-xs text-muted-foreground">
              <span>{isVideo ? t('transcript.kindVideo') : t('transcript.kindAudio')}</span>
              {totalMs > 0 && <MetaItem icon={<Clock className="size-3" />}>{formatClock(totalMs)}</MetaItem>}
              {recorded && <MetaItem icon={<CalendarDays className="size-3" />}>{t('transcript.recordedAt', { date: recorded })}</MetaItem>}
              {source && <MetaItem icon={book?.sourceUrl ? <Link2 className="size-3" /> : <File className="size-3" />}>{source}</MetaItem>}
              {ready && (
                <span data-ai-transcribed="" className="inline-flex h-5 items-center rounded-full bg-link/10 px-[7px] text-meta text-link">
                  {t('transcript.aiTranscribed')}
                </span>
              )}
            </div>
          </header>

          {intro && <TranscriptIntro text={intro} onSeek={seekTo} />}

          <MediaPlayer
            src={playUrl}
            isVideo={isVideo}
            mediaRef={setMediaEl}
            events={events}
            unavailable={unavailable}
            notice={truncatedNotice}
            playing={playing}
            currentMs={currentMs}
            durationMs={durationMs}
            rate={rate}
            peaks={peaks}
            currentText={curSeg >= 0 ? sentences[curSeg]?.text : undefined}
            onTogglePlay={togglePlay}
            onSkip={skip}
            onSeekMs={ms => seek(ms, false)}
            onCycleRate={cycleRate}
            collapsed={collapsed}
            onToggleCollapsed={setCollapsed}
          />

          <section data-transcript="" className="mt-3">
            {/* 「文字稿」标题行：左边名字，右边「跟着播放滚动」与「重新提取」（有文字稿才出；没有时空状态里给「提取文字」），底下一条分隔线 */}
            <div className="mb-1 flex h-9 items-center justify-between gap-2 border-b border-border-soft">
              <h2 className="text-sm font-semibold text-foreground">{t('transcript.heading')}</h2>
              {!transcribing && !!paragraphs?.length && (
                <div className="flex items-center gap-3">
                <label className="flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground">
                  {t('transcript.follow')}
                  <Switch
                    size="sm"
                    checked={follow}
                    onCheckedChange={on => {
                      setFollow(on);
                      setDetached(false);
                      if (on) lastFollowRef.current = 0;
                    }}
                    className="data-checked:bg-foreground"
                  />
                </label>
                {book && <TranscribeButton book={book} knownDurationMs={durationMs || null} />}
                </div>
              )}
            </div>
            {transcribing ? (
              <div className="mx-auto flex max-w-[320px] flex-col items-stretch gap-2 py-12">
                <div className="h-1 overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full bg-primary transition-[width] duration-300"
                    style={{ width: `${Math.max(3, transcribeView?.percent ?? 3)}%` }}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-meta text-muted-foreground">
                  <span>{transcribeView?.label ?? t('transcript.transcribing')}</span>
                  <span className="tabular-nums">{transcribeView?.percent ?? 0}%</span>
                </div>
                {transcribeView?.note && <div className="text-meta text-muted-foreground">{transcribeView.note}</div>}
              </div>
            ) : paragraphs === null ? (
              <div className="relative min-h-[200px]"><LoadingVeil label={t('transcript.loading')} /></div>
            ) : paragraphs.length === 0 ? (
              transcribeError ? (
                <div className="mx-auto flex max-w-[360px] flex-col items-center gap-3 py-12 text-center">
                  <div className="flex items-center gap-1.5 text-xs text-foreground">
                    <TriangleAlert className="size-3 shrink-0 text-destructive" />
                    {t('transcript.failed')}
                  </div>
                  <p className="text-meta leading-prose break-all text-muted-foreground">{transcribeError}</p>
                  {loginBlocked ? (
                    <Button onClick={retryWithChromeLogin}>{t('transcript.retryWithChromeLogin')}</Button>
                  ) : (
                    <Button variant="outline" onClick={() => void retryTranscription(bookId)}>{t('transcript.retry')}</Button>
                  )}
                </div>
              ) : (
                <div className="flex flex-col items-center gap-3 py-12 text-center">
                  <div className="text-xs text-muted-foreground">{t('transcript.empty')}</div>
                  {book && <TranscribeButton book={book} variant="primary" knownDurationMs={durationMs || null} />}
                </div>
              )
            ) : (
              <>
                {transcribeError && (
                  <div className="mb-3 flex items-center gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-meta text-muted-foreground">
                    <TriangleAlert className="size-3 shrink-0 text-destructive" />
                    <span className="min-w-0 flex-1 truncate" title={transcribeError}>{t('transcript.failed')} · {transcribeError}</span>
                    <Button variant="ghost" size="sm" onClick={loginBlocked ? retryWithChromeLogin : () => void retryTranscription(bookId)}>
                      {loginBlocked ? t('transcript.retryWithChromeLogin') : t('transcript.retry')}
                    </Button>
                  </div>
                )}
                <div ref={transcriptRef} onClick={handleTranscriptClick} onCopy={handleCopy}>
                  <TranscriptBody
                    paragraphs={paragraphs}
                    offsets={offsets}
                    curSeg={curSeg}
                    curPara={curSeg >= 0 ? paraOf[curSeg] : -1}
                    sentenceEls={sentenceEls}
                    seekLabel={t('transcript.seekHere')}
                  />
                </div>
              </>
            )}
          </section>
        </div>
      </div>

      {showCapsule && (
        <button
          type="button"
          onClick={backToPlaying}
          className="absolute bottom-4 left-1/2 z-20 flex h-7 -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full border border-border bg-background px-3 text-xs text-foreground shadow-md hover:bg-muted"
        >
          <ArrowDown className="size-3" />
          {t('transcript.backToPlaying')}
        </button>
      )}

      {/* BEV-218②：划词 → 操作条 + 翻译气泡（复用 ReaderPage 同款组件/store） */}
      {bubble.showActionBar && (
        <SelectionActionBar
          x={bubble.x}
          y={bubble.y}
          yBottom={bubble.yBottom}
          containerWidth={rootRef.current?.offsetWidth ?? 0}
          containerHeight={rootRef.current?.offsetHeight ?? 0}
          onTranslate={handleActionBarTranslate}
          onSave={handleActionBarSave}
          onCopy={handleActionBarCopy}
          onAskAi={aiCompanionAvailable() && book ? () => {
            if (askAiAbout(bubble.selectedText ?? '', { kind: 'book', title: book.title, short_id: bookShortId(book.id), ...(book.relPath ? { path: book.relPath } : {}) })) closeBubble();
          } : undefined}
        />
      )}
      <TranslationBubble
        bubble={bubble}
        containerWidth={rootRef.current?.offsetWidth ?? 0}
        containerHeight={rootRef.current?.offsetHeight ?? 0}
        onSave={handleSaveTranslation}
        onClose={closeBubble}
        onRetry={handleRetryTranslation}
      />
    </div>
  );
}
