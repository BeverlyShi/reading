/**
 * TranscriptReaderPage — BEV-217 视频/音频「转写阅读器」（与 epub/pdf/article 阅读器并列）。
 *
 * 顶部播放器（播原媒体文件）+ 正文按「时间块（清洗后自然段）」分块、段首时间码 chip。
 * 点段跳播、播放时当前段高亮 + 自动滚动。进度用播放时间持久化（红线②，不套 CFI）。
 * 交互参照 demo `prototype/BEV-209-demo` 的 buildReader，样式照原型 .block/.tc/.btext。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { X, FileVideo, AlertTriangle } from 'lucide-react';
import { useBookStore } from '@/stores/bookStore';
import { isTauri } from '@/services/env';
import { getExtension } from '@/services/fileService';
import {
  loadTranscriptBlocks,
  getTranscriptPosition,
  saveTranscriptPosition,
  formatTimecode,
  type TranscriptBlock,
} from '@/services/transcriptReadService';

const VIDEO_EXTS = ['mp4', 'mov'];

export function TranscriptReaderPage({
  bookId,
  embedded,
  onClose,
}: {
  bookId: string;
  embedded?: boolean;
  onClose: () => void;
}) {
  const book = useBookStore(s => s.books.find(b => b.id === bookId));
  const saveProgress = useBookStore(s => s.saveProgress);

  const [blocks, setBlocks] = useState<TranscriptBlock[] | null>(null);
  const [curIdx, setCurIdx] = useState(-1);
  const [mediaError, setMediaError] = useState(false);

  const mediaRef = useRef<HTMLMediaElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const blockEls = useRef<(HTMLDivElement | null)[]>([]);
  const restoreMsRef = useRef(0);
  const lastSaveRef = useRef(0);

  const isVideo = book?.mediaPath ? VIDEO_EXTS.includes(getExtension(book.mediaPath)) : true;
  const mediaUrl = useMemo(
    () => (book?.mediaPath && isTauri() ? convertFileSrc(book.mediaPath) : ''),
    [book?.mediaPath],
  );

  // 载入时间块 + 上次播放位置
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [bs, pos] = await Promise.all([
        loadTranscriptBlocks(bookId).catch(() => []),
        getTranscriptPosition(bookId).catch(() => 0),
      ]);
      if (cancelled) return;
      restoreMsRef.current = pos;
      setBlocks(bs);
    })();
    return () => { cancelled = true; };
  }, [bookId]);

  // 当前块 = startMs ≤ 当前播放时间的最后一块
  const blockIndexAt = useCallback(
    (ms: number) => {
      if (!blocks) return -1;
      let i = -1;
      for (let k = 0; k < blocks.length; k++) {
        if (ms >= blocks[k].startMs) i = k;
        else break;
      }
      return i;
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
    <div className="flex h-full flex-col bg-background">
      {/* 顶栏 */}
      <div className="flex items-center gap-2 border-b border-border/50 px-4 py-2.5">
        <FileVideo className="h-4 w-4 shrink-0 text-teal-500" />
        <span className="flex-1 truncate text-[14px] font-[650]">{book?.title ?? '转写'}</span>
        <button
          onClick={onClose}
          title={embedded ? '关闭阅读面板' : '返回'}
          className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* 播放器 */}
      <div className="border-b border-border/50 bg-black/[0.02] p-3 dark:bg-white/[0.02]">
        {mediaError || !mediaUrl ? (
          <div className="flex items-center gap-2 rounded-lg bg-amber-500/10 px-3 py-2.5 text-[12.5px] text-amber-700 dark:text-amber-400">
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
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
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
                    ? 'bg-[#fff3cf] shadow-[inset_0_0_0_1px_#ffd97a] dark:bg-amber-400/10 dark:shadow-[inset_0_0_0_1px_rgba(251,191,36,0.4)]'
                    : 'hover:bg-muted/50')
                }
              >
                <button
                  onClick={e => { e.stopPropagation(); seekTo(b.startMs); }}
                  className={
                    'mb-1.5 inline-flex items-center rounded-md px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums transition-colors ' +
                    (i === curIdx
                      ? 'bg-white text-[#9a6a12] dark:bg-amber-400/20 dark:text-amber-300'
                      : 'bg-muted text-muted-foreground group-hover:bg-teal-500/15 group-hover:text-teal-600')
                  }
                  title="跳到这一刻"
                >
                  {formatTimecode(b.startMs)}
                </button>
                <p className="font-serif text-[16.5px] leading-[1.95] text-foreground">{b.text}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
