/**
 * TranscriptReaderPage — BEV-217 视频/音频「转写阅读器」（与 epub/pdf/article 阅读器并列）。
 *
 * 顶部播放器（播原媒体文件）+ 正文按「时间块（清洗后自然段）」分块、段首时间码 chip。
 * 点段跳播、播放时当前段高亮 + 自动滚动。进度用播放时间持久化（红线②，不套 CFI）。
 * 交互参照 demo `prototype/BEV-209-demo` 的 buildReader，样式照原型 .block/.tc/.btext。
 */
import { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import type { Ref } from 'react';
import type { ReaderShell } from '@/types/reader';
import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { X, FileVideo, AlertTriangle, Sparkles, Maximize2, Minimize2, PanelLeft } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useBookStore } from '@/stores/bookStore';
import { useTranslationStore } from '@/stores/translationStore';
import { isTauri } from '@/services/env';
import { getExtension } from '@/services/fileService';
import { translate } from '@/services/translationService';
import { TranslationBubble } from '@/components/TranslationBubble';
import { SelectionActionBar } from '@/components/SelectionActionBar';
import {
  loadTranscriptBlocks,
  getTranscriptPosition,
  saveTranscriptPosition,
  formatTimecode,
  type TranscriptBlock,
} from '@/services/transcriptReadService';
import { ensureTranscriptIndexed } from '@/services/transcriptIndexService';

const VIDEO_EXTS = ['mp4', 'mov'];

/** 说话人编号 → 展示名（BEV-250 diarization）。0 基转 1 基，更符合人类阅读。 */
function speakerLabel(id: number): string {
  return `说话人 ${id + 1}`;
}

/** 命令式句柄：供工作台在 AI 引用点句跳播时驱动播放器（红线②：用时间，不套 CFI）。 */
export interface TranscriptReaderHandle {
  seekTo: (ms: number) => void;
}

export function TranscriptReaderPage({
  bookId,
  shell,
  onExtractBlock,
  initialSeekMs,
  ref,
}: {
  bookId: string;
  /** 阅读栏外壳能力（形态 / 放大 / 拖窗把手 / 关闭）：状态在画布主壳那边 */
  shell: ReaderShell;
  /** BEV-218①：把一个时间块提炼到画布（由工作台承载，单书阅读器/全屏可不传） */
  onExtractBlock?: (block: TranscriptBlock) => void;
  /** BEV-250：挂载时跳到的时刻（毫秒，「看原文·进原书这一处」）。优先于上次播放位置；空 = 沿用上次。 */
  initialSeekMs?: number | null;
  /** BEV-218④：命令式跳播句柄（React 19 ref prop；工作台 AI 引用点句跳播用） */
  ref?: Ref<TranscriptReaderHandle>;
}) {
  const book = useBookStore(s => s.books.find(b => b.id === bookId));
  const saveProgress = useBookStore(s => s.saveProgress);

  // BEV-218②：划词翻译（复用 ReaderPage 的选区→操作条→气泡 那套，store/组件全复用）
  const { bubble, setBubble, closeBubble, apiKey, loadApiKey, save: saveTranslation } = useTranslationStore();
  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { void loadApiKey(); }, [loadApiKey]);

  const handleMouseUp = useCallback(() => {
    const sel = window.getSelection();
    const text = sel?.toString().trim() ?? '';
    if (!sel || sel.isCollapsed || !text || !rootRef.current) return;
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    const root = rootRef.current.getBoundingClientRect();
    setBubble({
      showActionBar: true,
      visible: false,
      x: rect.left - root.left + rect.width / 2,
      y: rect.top - root.top,
      yBottom: rect.bottom - root.top,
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
      setBubble({ showActionBar: false, visible: true, loading: false, error: '请先在设置中填写 DeepSeek API Key' });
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
    const isWord = bubble.selectedText.trim().length <= 4;
    try {
      await saveTranslation({
        bookId: book.id,
        sourceText: bubble.selectedText,
        targetText: '',
        contextSentence: bubble.contextSentence,
        cfiPosition: undefined, // transcript 不存 CFI
        highlightType: isWord ? 'word' : 'sentence',
        isFlashcard: true,
      });
    } catch { /* ignore */ }
    closeBubble();
  }, [book, bubble.selectedText, bubble.contextSentence, saveTranslation, closeBubble]);

  const handleSaveTranslation = useCallback(async () => {
    if (!bubble.result || !book) return;
    const isWord = bubble.selectedText.trim().length <= 4;
    const t = await saveTranslation({
      bookId: book.id,
      sourceText: bubble.selectedText,
      targetText: bubble.result.translation,
      contextSentence: bubble.contextSentence,
      cfiPosition: undefined,
      highlightType: isWord ? 'word' : 'sentence',
      isFlashcard: isWord,
    });
    setBubble({ savedId: t.id });
  }, [bubble, book, saveTranslation, setBubble]);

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

  const theme = typeof document !== 'undefined' && document.documentElement.classList.contains('dark') ? 'dark' : 'light';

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

  // 载入时间块 + 上次播放位置
  useEffect(() => {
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
    // 安全网：缺向量的转写后台自愈（重切块 + 补向量），让 AI 能检索它；不阻塞阅读
    void ensureTranscriptIndexed(bookId).catch(() => {});
    return () => { cancelled = true; };
  }, [bookId]);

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
      {/* 顶栏（同时是拖窗把手：按下即拖，贴边态越过阈值就变浮窗） */}
      <div
        onMouseDown={shell.onHeaderMouseDown}
        className={cn(
          'flex items-center gap-2 border-b border-border/50 pr-4 py-2.5 select-none',
          !shell.maximized && 'cursor-grab active:cursor-grabbing',
          // 侧栏收起时主舞台顶到窗口左上角，标题行要排到 macOS 红绿灯右侧
          shell.trafficLightInset ? 'pl-12' : 'pl-4',
        )}
      >
        <FileVideo className="h-4 w-4 shrink-0 text-type-video" />
        <span className="flex-1 truncate text-sm font-semibold">{book?.title ?? '转写'}</span>
        {/* 浮窗态才给「贴回左栏」：拖到左边缘吸附是另一条路，这里是按钮那条 */}
        {shell.floating && !shell.maximized && (
          <button
            onClick={shell.onDockBack}
            title="贴回左栏"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <PanelLeft className="h-4 w-4" />
          </button>
        )}
        {/* 放大 = 阅读栏铺满主体、盖住画布；再点一下缩回阅读栏 */}
        <button
          onClick={shell.onToggleMaximize}
          title={shell.maximized ? '缩小' : '放大'}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          {shell.maximized ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
        </button>
        {/* 右上「✕ 关闭」= 收起整条阅读栏（画布全宽） */}
        <button
          onClick={shell.onClose}
          title="关闭阅读栏"
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* 播放器 */}
      <div className="border-b border-border/50 bg-black/[0.02] p-3 dark:bg-white/[0.02]">
        {mediaError || !mediaUrl ? (
          <div className="flex items-center gap-2 rounded-lg bg-warning/10 px-3 py-2.5 text-[13px] text-warning">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            源文件不可用（可能已被移动或删除）——文本仍可阅读，但无法播放。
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
        {blocks === null ? (
          <div className="py-12 text-center text-[13px] text-muted-foreground">加载中…</div>
        ) : blocks.length === 0 ? (
          <div className="py-12 text-center text-[13px] text-muted-foreground">转写尚未完成，完成后即可在此阅读。</div>
        ) : (
          <div className="mx-auto max-w-[680px]">
            {blocks.map((b, i) => (
              <div
                key={i}
                ref={el => { blockEls.current[i] = el; }}
                onClick={() => seekTo(b.startMs)}
                className={
                  'group relative mb-2.5 cursor-pointer rounded-xl px-3.5 py-3 transition-colors ' +
                  (i === curIdx
                    ? 'bg-warning/10 shadow-[inset_0_0_0_1px_var(--warning)] dark:bg-warning/10 dark:shadow-[inset_0_0_0_1px_var(--warning)/40]'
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
                    'mb-1.5 inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums transition-colors ' +
                    (i === curIdx
                      ? 'bg-white text-warning dark:bg-warning/20 dark:text-warning'
                      : 'bg-muted text-muted-foreground group-hover:bg-progress/15 group-hover:text-progress')
                  }
                  title="跳到这一刻"
                >
                  {formatTimecode(b.startMs)}
                </button>
                {/* BEV-218①：提炼到画布（hover 出现，由工作台承载） */}
                {onExtractBlock && (
                  <button
                    onClick={e => { e.stopPropagation(); onExtractBlock(b); }}
                    title="提炼到画布"
                    className="absolute right-2 top-2 inline-flex items-center gap-1 rounded-md bg-background/80 px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground opacity-0 shadow-sm transition-opacity hover:text-progress group-hover:opacity-100"
                  >
                    <Sparkles className="h-3 w-3" />
                    提炼
                  </button>
                )}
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
          theme={theme}
          onTranslate={handleActionBarTranslate}
          onSave={handleActionBarSave}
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
