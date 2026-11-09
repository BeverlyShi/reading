/**
 * MediaPlayer — 音视频原文页的「播放器」模块（套统一外框 ModuleFrame）。
 *
 * 视频：16:9 画面；音频：波形（≤30 分钟才算，已播部分黑色，点哪播哪），算不出波形就是普通进度条。
 * 控件一排：播放/暂停、后退 15 秒、前进 15 秒、「当前 / 总长」、进度条（视频或没有波形时）、速度 1× / 1.5× / 2× 循环。
 * 收起后是迷你播放条：标题行里留播放键、时间、正在说的那句，底边 2px 进度线；外层负责把它 sticky 贴顶。
 * 媒体元素一直挂着（收起只是把内容区高度收成 0），收起不打断播放。
 */
import { memo, useRef, type ReactNode, type SyntheticEvent } from 'react';
import { AudioLines, Pause, Play, RotateCcw, RotateCw, Video } from '@/components/ui/icons';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { ModuleFrame } from '@/components/ui/module-frame';
import { formatClock } from '@/services/transcriptReadService';

export const PLAYBACK_RATES = [1, 1.5, 2] as const;

/** 播放键：黑底白字的圆（照原型 .pbtn / .mini-play） */
const ROUND_PLAY = 'shrink-0 rounded-full bg-foreground text-background hover:bg-foreground/85';
/** 前进 / 后退 15 秒：图标 + 数字的小按钮 */
const SKIP = 'h-7 gap-0.5 px-1.5 text-meta text-muted-foreground tabular-nums hover:text-foreground [&_svg]:size-3';

export interface MediaEvents {
  onTimeUpdate: (e: SyntheticEvent<HTMLMediaElement>) => void;
  onLoadedMetadata: (e: SyntheticEvent<HTMLMediaElement>) => void;
  onDurationChange: (e: SyntheticEvent<HTMLMediaElement>) => void;
  onPlay: () => void;
  onPause: () => void;
  onError: () => void;
}

function ratioFromPointer(el: HTMLElement, clientX: number): number {
  const r = el.getBoundingClientRect();
  return r.width > 0 ? Math.min(1, Math.max(0, (clientX - r.left) / r.width)) : 0;
}

/** 拖动 / 点击都跳：按下就跳一次，按住拖继续跳 */
function useScrub(onSeekRatio: (ratio: number) => void) {
  const dragging = useRef(false);
  return {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      dragging.current = true;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      onSeekRatio(ratioFromPointer(e.currentTarget, e.clientX));
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      if (dragging.current) onSeekRatio(ratioFromPointer(e.currentTarget, e.clientX));
    },
    onPointerUp: () => { dragging.current = false; },
    onPointerCancel: () => { dragging.current = false; },
  };
}

function sliderKeys(ratio: number, durationMs: number, onSeekRatio: (r: number) => void) {
  return (e: React.KeyboardEvent) => {
    if (durationMs <= 0) return;
    const step = 5000 / durationMs;
    if (e.key === 'ArrowLeft') { e.preventDefault(); onSeekRatio(Math.max(0, ratio - step)); }
    if (e.key === 'ArrowRight') { e.preventDefault(); onSeekRatio(Math.min(1, ratio + step)); }
  };
}

const WaveBars = memo(function WaveBars({ peaks, className }: { peaks: number[]; className: string }) {
  return (
    <div className={cn('absolute inset-0 flex items-center gap-px', className)}>
      {peaks.map((p, i) => (
        <span key={i} className="min-w-0 flex-1 rounded-full bg-current" style={{ height: `${Math.max(6, p * 100)}%` }} />
      ))}
    </div>
  );
});

function Waveform({ peaks, ratio, durationMs, onSeekRatio, label }: {
  peaks: number[];
  ratio: number;
  durationMs: number;
  onSeekRatio: (r: number) => void;
  label: string;
}) {
  const scrub = useScrub(onSeekRatio);
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Math.round(durationMs / 1000)}
      aria-valuenow={Math.round((ratio * durationMs) / 1000)}
      aria-valuetext={formatClock(ratio * durationMs)}
      data-waveform=""
      {...scrub}
      onKeyDown={sliderKeys(ratio, durationMs, onSeekRatio)}
      className="relative h-18 w-full cursor-pointer touch-none rounded-md outline-hidden select-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <WaveBars peaks={peaks} className="text-fg-5" />
      <div className="absolute inset-0" style={{ clipPath: `inset(0 ${(1 - ratio) * 100}% 0 0)` }}>
        <WaveBars peaks={peaks} className="text-foreground" />
      </div>
    </div>
  );
}

function SeekBar({ ratio, durationMs, onSeekRatio, label }: {
  ratio: number;
  durationMs: number;
  onSeekRatio: (r: number) => void;
  label: string;
}) {
  const scrub = useScrub(onSeekRatio);
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Math.round(durationMs / 1000)}
      aria-valuenow={Math.round((ratio * durationMs) / 1000)}
      aria-valuetext={formatClock(ratio * durationMs)}
      {...scrub}
      onKeyDown={sliderKeys(ratio, durationMs, onSeekRatio)}
      className="group/seek relative flex h-6 min-w-0 flex-1 cursor-pointer touch-none items-center outline-hidden select-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <div className="h-1 w-full overflow-hidden rounded-full bg-foreground/10">
        <div className="h-full bg-foreground" style={{ width: `${ratio * 100}%` }} />
      </div>
      <span
        className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground opacity-0 transition-opacity group-hover/seek:opacity-100"
        style={{ left: `${ratio * 100}%` }}
      />
    </div>
  );
}

export function MediaPlayer({
  src, isVideo, mediaRef, events, unavailable, notice,
  playing, currentMs, durationMs, rate, peaks, currentText,
  onTogglePlay, onSkip, onSeekMs, onCycleRate,
  collapsed, onToggleCollapsed,
}: {
  src: string;
  isVideo: boolean;
  mediaRef: (el: HTMLMediaElement | null) => void;
  events: MediaEvents;
  /** 放不了（下载中 / 源文件不可用）时代替画面与控件的那一块 */
  unavailable?: ReactNode;
  /** 能放，但要提醒一句（比如文件不完整），显示在控件下面 */
  notice?: ReactNode;
  playing: boolean;
  currentMs: number;
  durationMs: number;
  rate: number;
  /** 波形峰值；null = 没有波形（视频 / 太长 / 解码失败），用进度条 */
  peaks: number[] | null;
  /** 正在说的那句（迷你播放条里显示；没转写为空） */
  currentText?: string;
  onTogglePlay: () => void;
  onSkip: (deltaMs: number) => void;
  onSeekMs: (ms: number) => void;
  onCycleRate: () => void;
  collapsed: boolean;
  onToggleCollapsed: (collapsed: boolean) => void;
}) {
  const { t } = useTranslation('reader');
  const ratio = durationMs > 0 ? Math.min(1, currentMs / durationMs) : 0;
  const seekRatio = (r: number) => { if (durationMs > 0) onSeekMs(r * durationMs); };
  const disabled = !!unavailable;
  const time = `${formatClock(currentMs)} / ${durationMs > 0 ? formatClock(durationMs) : '--:--'}`;
  const playLabel = playing ? t('transcript.pause') : t('transcript.play');
  const PlayIcon = playing ? Pause : Play;

  return (
    <ModuleFrame
      title={t('transcript.player')}
      icon={isVideo ? <Video className="size-3" /> : <AudioLines className="size-3" />}
      collapsed={collapsed}
      onToggle={onToggleCollapsed}
      className={cn(collapsed && 'sticky top-2 z-10 shadow-sm')}
      collapsedExtra={(
        <div data-mini-player="" className="flex min-w-0 flex-1 items-center gap-2">
          <Button size="icon-sm" aria-label={playLabel} title={playLabel} disabled={disabled} onClick={onTogglePlay} className={ROUND_PLAY}>
            <PlayIcon className="size-2.5 fill-current" />
          </Button>
          <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{time}</span>
          {currentText && <span className="min-w-0 flex-1 truncate text-xs text-foreground" title={currentText}>{currentText}</span>}
        </div>
      )}
      footer={collapsed && !disabled ? (
        <div aria-hidden="true" className="absolute inset-x-0 bottom-0 h-[2px] bg-foreground/10">
          <div className="h-full bg-foreground" style={{ width: `${ratio * 100}%` }} />
        </div>
      ) : null}
    >
      <div className="flex flex-col gap-2">
        {unavailable ?? (
          <>
            {isVideo ? (
              <div className="relative">
                <video
                  ref={mediaRef}
                  src={src}
                  playsInline
                  onClick={onTogglePlay}
                  className="block aspect-video w-full rounded-md bg-black object-contain"
                  {...events}
                />
                {/* 停着时画面正中一个大播放键（照原型）；播放中点画面暂停 */}
                {!playing && (
                  <button
                    type="button"
                    aria-label={playLabel}
                    onClick={onTogglePlay}
                    className="absolute top-1/2 left-1/2 grid size-14 -translate-x-1/2 -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-black/45 text-white outline-hidden hover:bg-black/60 focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <Play className="size-4 fill-current" />
                  </button>
                )}
              </div>
            ) : (
              <audio ref={mediaRef} src={src} preload="metadata" className="hidden" {...events} />
            )}
            {!isVideo && peaks && (
              <Waveform peaks={peaks} ratio={ratio} durationMs={durationMs} onSeekRatio={seekRatio} label={t('transcript.seek')} />
            )}
            <div className="mt-1 flex min-w-0 items-center gap-1.5">
              <Button size="icon" aria-label={playLabel} title={playLabel} onClick={onTogglePlay} className={cn(ROUND_PLAY, 'size-8')}>
                <PlayIcon className="size-3 fill-current" />
              </Button>
              <Button variant="ghost" size="sm" aria-label={t('transcript.back15')} title={t('transcript.back15')} onClick={() => onSkip(-15000)} className={SKIP}>
                <RotateCcw className="size-3" />15
              </Button>
              <Button variant="ghost" size="sm" aria-label={t('transcript.forward15')} title={t('transcript.forward15')} onClick={() => onSkip(15000)} className={SKIP}>
                15<RotateCw className="size-3" />
              </Button>
              <span className="mx-1 shrink-0 text-xs text-muted-foreground tabular-nums">{time}</span>
              {isVideo || !peaks
                ? <SeekBar ratio={ratio} durationMs={durationMs} onSeekRatio={seekRatio} label={t('transcript.seek')} />
                : <div className="flex-1" />}
              <Button
                variant="outline"
                size="sm"
                aria-label={t('transcript.speed')}
                title={t('transcript.speed')}
                onClick={onCycleRate}
                className="h-6 min-w-10 px-2 text-xs text-muted-foreground tabular-nums hover:text-foreground"
              >
                {rate}×
              </Button>
            </div>
            {notice}
          </>
        )}
      </div>
    </ModuleFrame>
  );
}
