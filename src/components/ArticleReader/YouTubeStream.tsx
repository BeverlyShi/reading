/**
 * YouTubeStream — 「在 app 里播放」取视频直链的那一段，文章里的 YouTubePlayer 与音视频页共用：
 *   · useYouTubeStream：调主进程用 yt-dlp 取直链（第一次要先装播放组件，听安装进度）；被要求登录时停在 consent，
 *     用户同意借 Chrome 登录后重取；refresh 跳过缓存重取（地址约 6 小时过期，放着放着断了用它）。
 *     autoStart=false 时先停在 idle、不碰网络，等 start()（音视频页：打开先给封面，点播放才取——取一次要十来秒，
 *     这台网络还常被要求登录，打开就转圈太难受）。
 *   · YouTubeStreamStatus：没拿到地址时那一块（装组件进度 / 加载中 / 问要不要借登录 / 取不到与重试）。
 * 拿到地址后放哪个 <video> 由调用方决定。
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  grantChromeLoginConsent,
  hasChromeLoginConsent,
  isYouTubeToolReady,
  resolveYouTubeStream,
  watchYouTubeToolProgress,
  type YouTubeStreamFailure,
  type YouTubeToolProgress,
} from '@/services/youtubePlayback';
import { cn } from '@/lib/utils';
import { LoadingVeil } from '@/components/LoadingVeil';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';

export type YouTubeStreamState =
  | { kind: 'idle' }
  | { kind: 'loading'; firstRun: boolean }
  | { kind: 'consent' }
  | { kind: 'ready'; url: string; quality: string | null }
  | { kind: 'error'; code: YouTubeStreamFailure | 'playback' };

export interface YouTubeStream {
  state: YouTubeStreamState;
  /** idle 时开始取（autoStart=false 的调用方用）；已经在取或取到了什么也不做 */
  start: () => void;
  /** 第一次装播放组件时的进度 */
  progress: YouTubeToolProgress | null;
  retry: () => void;
  /** 跳过主进程缓存重新取（手上的地址放不了了） */
  refresh: () => void;
  /** 用户同意借 Chrome 登录：记下同意并重取 */
  acceptConsent: () => void;
  /** 标成放不了（<video> 报错时用） */
  fail: (code: YouTubeStreamFailure | 'playback') => void;
}

/** videoId 为空时什么都不做（音视频页不是 YouTube 资料时也要调这个 hook） */
export function useYouTubeStream(videoId: string | null, { autoStart = true }: { autoStart?: boolean } = {}): YouTubeStream {
  const [state, setState] = useState<YouTubeStreamState>(autoStart ? { kind: 'loading', firstRun: false } : { kind: 'idle' });
  const [attempt, setAttempt] = useState({ n: autoStart ? 1 : 0, fresh: false });
  // 换了视频：不自动取的回到 idle 等点播放
  const [prevVideoId, setPrevVideoId] = useState(videoId);
  if (prevVideoId !== videoId) {
    setPrevVideoId(videoId);
    if (!autoStart) {
      setAttempt({ n: 0, fresh: false });
      setState({ kind: 'idle' });
    }
  }
  const [progress, setProgress] = useState<YouTubeToolProgress | null>(null);
  const firstRun = state.kind === 'loading' && state.firstRun;

  // 第一次装播放组件：听主进程推的进度
  useEffect(() => {
    if (!firstRun) return;
    let unlisten: (() => void) | null = null;
    let cancelled = false;
    void watchYouTubeToolProgress(p => { if (!cancelled) setProgress(p); }).then(fn => {
      if (cancelled) fn();
      else unlisten = fn;
    });
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [firstRun]);

  useEffect(() => {
    if (!videoId || attempt.n === 0) return;
    let cancelled = false;
    setState({ kind: 'loading', firstRun: false });
    void (async () => {
      const ready = await isYouTubeToolReady();
      if (cancelled) return;
      if (!ready) setState({ kind: 'loading', firstRun: true });
      let result;
      try {
        result = await resolveYouTubeStream(videoId, hasChromeLoginConsent(), attempt.fresh);
      } catch {
        result = { ok: false as const, code: 'failed' as const };
      }
      if (cancelled) return;
      if (result.ok) setState({ kind: 'ready', url: result.url, quality: result.quality });
      else if (result.code === 'login-needed') setState({ kind: 'consent' });
      else setState({ kind: 'error', code: result.code });
    })();
    return () => { cancelled = true; };
  }, [videoId, attempt]);

  const start = useCallback(() => setAttempt(a => (a.n === 0 ? { n: 1, fresh: false } : a)), []);
  const retry = useCallback(() => setAttempt(a => ({ n: a.n + 1, fresh: false })), []);
  const refresh = useCallback(() => setAttempt(a => ({ n: a.n + 1, fresh: true })), []);
  const acceptConsent = useCallback(() => {
    grantChromeLoginConsent();
    setAttempt(a => ({ n: a.n + 1, fresh: false }));
  }, []);
  const fail = useCallback((code: YouTubeStreamFailure | 'playback') => setState({ kind: 'error', code }), []);

  return { state, progress, start, retry, refresh, acceptConsent, fail };
}

/**
 * 没拿到地址时的那一块（ready 时返回 null）。frame 是加载 / 安装进度那一块的外框样式（文章里是 16:9 的大块）。
 * onDecline：不同意借登录（文章里回到嵌入播放器，音视频页标成放不了）。
 */
export function YouTubeStreamStatus({ stream, openOnYouTube, onDecline, frameClassName }: {
  stream: YouTubeStream;
  openOnYouTube: ReactNode;
  onDecline: () => void;
  frameClassName: string;
}) {
  const { t } = useTranslation('reader');
  const { state, progress } = stream;
  if (state.kind === 'ready' || state.kind === 'idle') return null;
  if (state.kind === 'loading' && state.firstRun) {
    return (
      <div className={cn('flex items-center justify-center', frameClassName)}>
        <ToolInstallProgress progress={progress} />
      </div>
    );
  }
  if (state.kind === 'loading') {
    return (
      <div className={cn('relative overflow-hidden', frameClassName)}>
        <LoadingVeil label={t('youtube.nativeLoading')} />
      </div>
    );
  }
  if (state.kind === 'consent') {
    return (
      <div role="status" className="rounded-lg bg-muted p-4 text-ui text-muted-foreground">
        <p>{t('youtube.consentBody')}</p>
        <div className="mt-3 flex gap-2">
          <Button onClick={stream.acceptConsent}>{t('youtube.consentAccept')}</Button>
          <Button variant="ghost" onClick={onDecline}>{t('youtube.consentCancel')}</Button>
        </div>
      </div>
    );
  }
  return (
    <div role="status" className="rounded-lg bg-muted p-4 text-ui text-muted-foreground">
      <p>{t(`youtube.nativeErrors.${state.code}`)}</p>
      <div className="mt-3 flex items-center gap-2">
        <Button variant="outline" onClick={state.code === 'playback' ? stream.refresh : stream.retry}>{t('youtube.retry')}</Button>
        <span className="text-meta">{openOnYouTube}</span>
      </div>
    </div>
  );
}

const formatMB = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

/** 第一次在 app 里播放：下载播放组件的进度（下载有百分比，后面几步只报阶段） */
export function ToolInstallProgress({ progress }: { progress: YouTubeToolProgress | null }) {
  const { t } = useTranslation('reader');
  const downloading = !progress || progress.phase === 'download';
  const percent = progress && progress.total > 0 ? Math.min(100, Math.round((progress.received / progress.total) * 100)) : null;
  let detail: string;
  if (!progress) detail = t('youtube.toolStarting');
  else if (progress.phase === 'download') {
    detail = progress.total > 0
      ? t('youtube.toolDownloading', { received: formatMB(progress.received), total: formatMB(progress.total), percent })
      : t('youtube.toolDownloadingBytes', { received: formatMB(progress.received) });
  } else detail = t(`youtube.toolPhase.${progress.phase}`);
  return (
    <div role="status" className="flex w-64 flex-col gap-2 text-center">
      <p className="text-ui text-muted-foreground">{t('youtube.nativeFirstRun')}</p>
      <Progress value={downloading ? percent : null} aria-label={t('youtube.nativeFirstRun')} />
      <p className="text-meta text-muted-foreground tabular-nums">{detail}</p>
    </div>
  );
}
