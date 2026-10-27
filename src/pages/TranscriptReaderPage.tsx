/**
 * TranscriptReaderPage — BEV-217 视频/音频「转写阅读器」（与 epub/pdf/article 阅读器并列）。
 *
 * 顶部播放器（播原媒体文件）+ 正文按「时间块（清洗后自然段）」分块、段首时间码 chip。
 * 点段跳播、播放时当前段高亮 + 自动滚动。进度用播放时间持久化（红线②，不套 CFI）。
 * 交互参照 demo `prototype/BEV-209-demo` 的 buildReader，样式照原型 .block/.tc/.btext。
 */
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { Ref } from 'react';
import { convertFileSrc, invoke } from '@/platform';
import { AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import i18n from '@/i18n';
import { useBookStore } from '@/stores/bookStore';
import { useTranslationStore } from '@/stores/translationStore';
import { useSaveExcerpt } from '@/hooks/useSaveExcerpt';
import { isTauri } from '@/services/env';
import { getExtension } from '@/services/fileService';
import { translate } from '@/services/translationService';
import { TranslationBubble } from '@/components/TranslationBubble';
import { SelectionActionBar } from '@/components/SelectionActionBar';
import { copySelectionAsBookRef } from '@/lib/readerCopy';
import { bookShortId } from '@reading/core/tools';
import { aiCompanionAvailable, askAiAbout } from '@/services/aiCompanion';
import { toContainerCoords } from '@/lib/selectionCoords';
import {
  loadTranscriptBlocks,
  getTranscriptPosition,
  saveTranscriptPosition,
  formatTimecode,
  type TranscriptBlock,
} from '@/services/transcriptReadService';
import { LoadingVeil } from '@/components/LoadingVeil';
import { Button } from '@/components/ui/button';
import { TranscribeButton } from '@/components/transcript/TranscribeAction';

const VIDEO_EXTS = ['mp4', 'mov'];

/** 说话人编号 → 展示名（BEV-250 diarization）。0 基转 1 基，更符合人类阅读。 */
function speakerLabel(id: number): string {
  return i18n.t('reader:transcript.speaker', { n: id + 1 });
}

/** 命令式句柄：供工作台在 AI 引用点句跳播时驱动播放器（红线②：用时间，不套 CFI）。 */
export interface TranscriptReaderHandle {
  seekTo: (ms: number) => void;
}

export function TranscriptReaderPage({
  bookId,
  initialSeekMs,
  ref,
}: {
  bookId: string;
  /** BEV-250：挂载时跳到的时刻（毫秒，「看原文·进原书这一处」）。优先于上次播放位置；空 = 沿用上次。 */
  initialSeekMs?: number | null;
  /** BEV-218④：命令式跳播句柄（React 19 ref prop；工作台 AI 引用点句跳播用） */
  ref?: Ref<TranscriptReaderHandle>;
}) {
  const { t } = useTranslation('reader');
  const book = useBookStore(s => s.books.find(b => b.id === bookId));
  const saveProgress = useBookStore(s => s.saveProgress);
  const transcribing = useBookStore(s => s.transcribingIds.has(bookId));
  const transcribeView = useBookStore(s => s.transcribeProgress[bookId]);
  const transcribeError = useBookStore(s => s.transcribeErrors[bookId]);
  const retryTranscription = useBookStore(s => s.retryTranscription);

  // BEV-218②：划词翻译与摘录（复用 ReaderPage 的选区→操作条→气泡 那套，store/组件全复用）
  const { bubble, setBubble, closeBubble, apiKey, loadApiKey } = useTranslationStore();
  const saveExcerpt = useSaveExcerpt();
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { void loadApiKey(); }, [loadApiKey]);

  const handleMouseUp = useCallback(() => {
    const sel = window.getSelection();
    const text = sel?.toString().trim() ?? '';
    if (!sel || sel.isCollapsed || !text || !rootRef.current) return;
    const coords = toContainerCoords(
      sel.getRangeAt(0).getBoundingClientRect(),
      rootRef.current.getBoundingClientRect(),
    );
    setBubble({
      showActionBar: true,
      visible: false,
      ...coords,
      selectedText: text,
      cfiRange: '', // transcript 无 CFI（红线②）
      contextSentence: text,
      result: null,
      loading: false,
      error: null,
      savedId: null,
    });
  }, [setBubble]);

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

  // 转写稿没有 CFI（红线②），摘录条目因此不带位置行
  const handleActionBarSave = useCallback(async () => {
    if (!book || !bubble.selectedText) return;
    await saveExcerpt({ bookId: book.id, bookTitle: book.title, text: bubble.selectedText });
    closeBubble();
  }, [book, bubble.selectedText, saveExcerpt, closeBubble]);

  // 复制原文：转写稿没有位置，剪贴板上的出处只到书这一层（粘出来的角标跳回本页开头）
  const handleActionBarCopy = useCallback(async () => {
    if (!book || !bubble.selectedText) return;
    await copySelectionAsBookRef({ selectedText: bubble.selectedText, cfiRange: '' }, book.id);
    closeBubble();
  }, [book, bubble.selectedText, closeBubble]);

  const handleSaveTranslation = useCallback(async () => {
    if (!bubble.result || !book) return;
    const saved = await saveExcerpt({
      bookId: book.id,
      bookTitle: book.title,
      text: bubble.selectedText,
      translation: bubble.result.translation,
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

  const [blocks, setBlocks] = useState<TranscriptBlock[] | null>(null);
  const [curIdx, setCurIdx] = useState(-1);
  const [mediaError, setMediaError] = useState(false);

  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const blockEls = useRef<(HTMLDivElement | null)[]>([]);
  const restoreMsRef = useRef(0);
  const lastSaveRef = useRef(0);

  const isVideo = book?.mediaPath ? VIDEO_EXTS.includes(getExtension(book.mediaPath)) : true;
  // ⑤ asset 作用域已收窄为空：播放前先对这一个文件动态授权，授权后再生成可播 URL
  const [mediaUrl, setMediaUrl] = useState('');
  useEffect(() => {
    let cancelled = false;
    const path = book?.mediaPath;
    if (!path || !isTauri()) { setMediaUrl(''); return; }
    void (async () => {
      try { await invoke('allow_media_file', { path }); } catch { /* 授权失败仍尝试，至多走 mediaError */ }
      if (!cancelled) setMediaUrl(convertFileSrc(path));
    })();
    return () => { cancelled = true; };
  }, [book?.mediaPath]);

  // 载入时间块 + 上次播放位置；转写结束时重读一次（提取完的文字稿直接显示出来）
  useEffect(() => {
    if (transcribing) return;
    let cancelled = false;
    void (async () => {
      const [bs, pos] = await Promise.all([
        loadTranscriptBlocks(bookId).catch(() => []),
        getTranscriptPosition(bookId).catch(() => 0),
      ]);
      if (cancelled) return;
      // BEV-250：「看原文」带来的时刻优先于上次播放位置（媒体 onLoadedMetadata 时消费 → 跳 + 高亮 + 滚动）
      restoreMsRef.current = initialSeekMs != null && initialSeekMs > 0 ? initialSeekMs : pos;
      setBlocks(bs);
    })();
    return () => { cancelled = true; };
  }, [bookId, transcribing]);

  // 当前块 = startMs ≤ 当前播放时间的最后一块（blocks 按 startMs 升序，二分）
  const blockIndexAt = useCallback(
    (ms: number) => {
      if (!blocks || !blocks.length || ms < blocks[0].startMs) return -1;
      let lo = 0, hi = blocks.length - 1, ans = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (blocks[mid].startMs <= ms) { ans = mid; lo = mid + 1; }
        else hi = mid - 1;
      }
      return ans;
    },
    [blocks],
  );

  const scrollBlockIntoView = useCallback((i: number) => {
    const el = blockEls.current[i];
    const sc = scrollRef.current;
    if (!el || !sc) return;
    const r = el.getBoundingClientRect();
    const rc = sc.getBoundingClientRect();
    if (r.top < rc.top + 56 || r.bottom > rc.bottom - 36) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, []);

  const seekTo = useCallback((startMs: number) => {
    const m = mediaRef.current;
    if (!m) return;
    m.currentTime = startMs / 1000;
    void m.play().catch(() => {});
  }, []);

  // BEV-218④：把跳播能力暴露给工作台（AI 引用「t:<ms>」点句跳播）
  useImperativeHandle(ref, () => ({ seekTo }), [seekTo]);

  const handleTimeUpdate = useCallback(() => {
    const m = mediaRef.current;
    if (!m) return;
    const ms = m.currentTime * 1000;
    const i = blockIndexAt(ms);
    if (i !== curIdx) {
      setCurIdx(i);
      if (i >= 0) scrollBlockIntoView(i);
    }
    // 节流持久化播放进度（红线②：时间，不用 CFI）
    const now = Date.now();
    if (now - lastSaveRef.current > 3000) {
      lastSaveRef.current = now;
      void saveTranscriptPosition(bookId, ms);
      if (m.duration > 0) {
        void saveProgress(bookId, { progressPercent: Math.round((ms / 1000 / m.duration) * 100), lastReadAt: now });
      }
    }
  }, [blockIndexAt, curIdx, scrollBlockIntoView, bookId, saveProgress]);

  const handleLoadedMetadata = useCallback(() => {
    const m = mediaRef.current;
    if (!m) return;
    const pos = restoreMsRef.current;
    if (pos > 0 && pos / 1000 < m.duration - 1) {
      m.currentTime = pos / 1000;
      const i = blockIndexAt(pos);
      if (i >= 0) {
        setCurIdx(i);
        // 等 DOM 就绪后滚动
        requestAnimationFrame(() => scrollBlockIntoView(i));
      }
    }
  }, [blockIndexAt, scrollBlockIntoView]);

  // 卸载时存一次最终位置
  useEffect(() => {
    return () => {
      const m = mediaRef.current;
      if (m && m.currentTime > 0) void saveTranscriptPosition(bookId, m.currentTime * 1000);
    };
  }, [bookId]);

  return (
    <div ref={rootRef} className="relative flex h-full flex-col bg-background">
      {/* 顶栏归 App 统一那条（见 AppTopBar）；「提取文字」按钮由外壳 ReaderFocusPage 注入动作区 */}

      {/* 播放器 */}
      <div className="border-b border-border/50 bg-black/[0.02] p-3">
        {mediaError || !mediaUrl ? (
          <div className="flex items-center gap-2 rounded-lg bg-warning/10 px-3 py-2.5 text-xs text-warning">
            <AlertTriangle className="size-3.5 shrink-0" />
            {t('transcript.mediaMissing')}
          </div>
        ) : isVideo ? (
          <video
            ref={el => { mediaRef.current = el; }}
            src={mediaUrl}
            controls
            className="max-h-[40vh] w-full rounded-lg bg-black"
            onTimeUpdate={handleTimeUpdate}
            onLoadedMetadata={handleLoadedMetadata}
            onError={() => setMediaError(true)}
          />
        ) : (
          <audio
            ref={el => { mediaRef.current = el; }}
            src={mediaUrl}
            controls
            className="w-full"
            onTimeUpdate={handleTimeUpdate}
            onLoadedMetadata={handleLoadedMetadata}
            onError={() => setMediaError(true)}
          />
        )}
      </div>

      {/* 正文：时间块 */}
      <div ref={scrollRef} onMouseUp={handleMouseUp} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {transcribing ? (
          <div className="mx-auto flex max-w-[320px] flex-col items-stretch gap-2 py-12">
            <div className="h-1 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-progress transition-[width] duration-500"
                style={{ width: `${Math.max(3, transcribeView?.percent ?? 3)}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
              <span>{transcribeView?.label ?? t('transcript.transcribing')}</span>
              <span className="tabular-nums">{transcribeView?.percent ?? 0}%</span>
            </div>
            {transcribeView?.note && <div className="text-[11px] text-muted-foreground">{transcribeView.note}</div>}
          </div>
        ) : blocks === null ? (
          <div className="relative h-full min-h-[200px]"><LoadingVeil label={t('transcript.loading')} /></div>
        ) : blocks.length === 0 ? (
          transcribeError ? (
            <div className="mx-auto flex max-w-[360px] flex-col items-center gap-3 py-12 text-center">
              <div className="flex items-center gap-1.5 text-xs text-foreground">
                <AlertTriangle className="size-3 shrink-0 text-danger" />
                {t('transcript.failed')}
              </div>
              <p className="text-[11px] leading-relaxed text-muted-foreground break-all">{transcribeError}</p>
              <Button variant="outline" onClick={() => void retryTranscription(bookId)}>{t('transcript.retry')}</Button>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 py-12 text-center">
              <div className="text-xs text-muted-foreground">{t('transcript.empty')}</div>
              {book && <TranscribeButton book={book} variant="primary" />}
            </div>
          )
        ) : (
          <div className="mx-auto">
            {transcribeError && (
              <div className="mb-3 flex items-center gap-2 rounded-lg bg-danger/10 px-3 py-2 text-[11px] text-muted-foreground">
                <AlertTriangle className="size-3 shrink-0 text-danger" />
                <span className="min-w-0 flex-1 truncate" title={transcribeError}>{t('transcript.failed')} · {transcribeError}</span>
                <Button variant="ghost" size="sm" onClick={() => void retryTranscription(bookId)}>{t('transcript.retry')}</Button>
              </div>
            )}
            {blocks.map((b, i) => (
              <div
                key={i}
                ref={el => { blockEls.current[i] = el; }}
                onClick={() => seekTo(b.startMs)}
                className={
                  'group relative mb-2.5 cursor-pointer rounded-xl px-3.5 py-3 transition-colors ' +
                  (i === curIdx
                    ? 'bg-warning/10 shadow-[inset_0_0_0_1px_var(--warning)]'
                    : 'hover:bg-muted/50')
                }
              >
                {/* BEV-250：说话人切换处显示说话人标签（diarization；无说话人信息时不展示） */}
                {b.speakerId != null && (i === 0 || blocks[i - 1].speakerId !== b.speakerId) && (
                  <div className="mb-1 text-[11px] font-semibold text-progress">
                    {speakerLabel(b.speakerId)}
                  </div>
                )}
                <button
                  onClick={e => { e.stopPropagation(); seekTo(b.startMs); }}
                  className={
                    'mb-1.5 inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-[11px] tabular-nums transition-colors ' +
                    (i === curIdx
                      ? 'bg-white text-warning'
                      : 'bg-muted text-muted-foreground group-hover:bg-progress/15 group-hover:text-progress')
                  }
                  title={t('transcript.seekHere')}
                >
                  {formatTimecode(b.startMs)}
                </button>
                {/* design-token-exception: 阅读器正文字号，不收敛 */}
                <p className="font-serif text-[16.5px] leading-[1.95] text-foreground">{b.text}</p>
              </div>
            ))}
          </div>
        )}
      </div>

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
            if (askAiAbout(bubble.selectedText ?? '', { kind: 'book', title: book.title, short_id: bookShortId(book.id) })) closeBubble();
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
