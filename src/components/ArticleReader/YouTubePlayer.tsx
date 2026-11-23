import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { invoke, openUrl } from '@/platform';
import { useTranslation } from 'react-i18next';
import { isTauri } from '@/services/env';
import { checkYouTubeEmbeddable } from '@/services/youtubeEmbed';
import {
  getYouTubePlayerMode,
  grantChromeLoginConsent,
  hasChromeLoginConsent,
  isYouTubeToolReady,
  resolveYouTubeStream,
  setYouTubePlayerMode,
  watchYouTubeToolProgress,
  type YouTubePlayerMode,
  type YouTubeToolProgress,
  type YouTubeStreamFailure,
} from '@/services/youtubePlayback';
import { LoadingVeil } from '@/components/LoadingVeil';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';

/**
 * YouTube 视频：默认用 YouTube 嵌入播放器；桌面版另有「在 app 里播放」——主进程用 yt-dlp 取视频直链，
 * 交给自己的 <video> 放（嵌入被「请登录证明你不是机器人」拦住、或上传者禁止外站播放时用）。
 * 用户选过哪种，下次照用。
 */
export function YouTubePlayer({ videoId, className }: {
  videoId: string;
  /** 外层留白：缺省是老版心（720 居中、上 32）；装在页面卡片里的给自己的 */
  className?: string;
}) {
  const { t } = useTranslation('reader');
  const desktop = isTauri();
  const [mode, setMode] = useState<YouTubePlayerMode>(() => (desktop ? getYouTubePlayerMode() : 'embed'));
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

  const switchMode = (next: YouTubePlayerMode) => {
    setYouTubePlayerMode(next);
    setMode(next);
  };

  /** 句中用小写（en：…you can open it on YouTube.），单独成行用首字母大写的 Open on YouTube */
  const openOnYouTubeLink = (label: string) => (
    <a
      href={watchUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="underline"
      onClick={event => {
        if (desktop) {
          event.preventDefault();
          void openUrl(watchUrl).catch(() => {});
        }
      }}
    >{label}</a>
  );

  const inlineAction = (label: string, onClick: () => void) => (
    <button type="button" className="underline" onClick={onClick}>{label}</button>
  );

  return (
    <section aria-label={t('youtube.sectionLabel')} className={className ?? 'mx-auto max-w-[720px] px-8 pt-8'}>
      {mode === 'native' ? (
        <NativePlayer
          videoId={videoId}
          openOnYouTube={openOnYouTubeLink(t('youtube.openOnYouTubeStandalone'))}
          onUseEmbed={() => switchMode('embed')}
        />
      ) : (
        <EmbedPlayer
          videoId={videoId}
          openOnYouTube={openOnYouTubeLink}
          playInApp={desktop ? inlineAction(t('youtube.playInApp'), () => switchMode('native')) : null}
        />
      )}
    </section>
  );
}

function EmbedPlayer({ videoId, openOnYouTube, playInApp }: {
  videoId: string;
  openOnYouTube: (label: string) => ReactNode;
  playInApp: ReactNode | null;
}) {
  const { t } = useTranslation('reader');
  const [src, setSrc] = useState('');
  const [error, setError] = useState(false);
  /** 上传者禁止外站播放：挂 iframe 只会得到 YouTube 的一屏黑，换成提示卡 */
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setSrc('');
    setError(false);
    setBlocked(false);
    void (async () => {
      // 探不出来（null）就照常挂播放器，不误拦
      const embeddable = await checkYouTubeEmbeddable(videoId);
      if (cancelled) return;
      if (embeddable === false) {
        setBlocked(true);
        return;
      }
      try {
        // HTTP wrapper gives the embedded player a browser-supplied Referer in production WKWebView.
        const value = isTauri()
          ? await invoke<string>('get_youtube_player_url', { videoId })
          : `https://www.youtube.com/embed/${videoId}`;
        if (!cancelled) setSrc(value);
      } catch {
        if (!cancelled) setError(true);
      }
    })();
    return () => { cancelled = true; };
  }, [videoId]);

  if (blocked) {
    return (
      <div role="status" className="rounded-lg bg-muted p-4 text-ui text-muted-foreground">
        <p>{t('youtube.embedBlocked')}</p>
        <p className="mt-2">
          {playInApp ? <>{playInApp}<span className="mx-1">·</span></> : null}
          {openOnYouTube(t('youtube.openOnYouTubeStandalone'))}
        </p>
      </div>
    );
  }

  return (
    <>
      {error ? (
        <p role="status" className="rounded-lg bg-muted p-4 text-ui text-muted-foreground">
          {t('youtube.loadFailed')}
        </p>
      ) : src ? (
        <iframe
          key={src}
          title={t('youtube.playerTitle')}
          src={src}
          className="aspect-video min-h-[200px] w-full rounded-lg border-0 bg-black"
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onError={() => setError(true)}
        />
      ) : (
        <div className="relative aspect-video min-h-[200px] w-full overflow-hidden rounded-lg bg-hover">
          <LoadingVeil label={t('youtube.loading')} />
        </div>
      )}
      <p className="mt-2 text-meta text-muted-foreground">
        {t('youtube.networkHintBefore')}
        {playInApp ? <span className="mx-1">{playInApp}</span> : <span className="ml-1" />}
        {playInApp ? t('youtube.networkHintOr') : null}
        <span className="ml-1">{openOnYouTube(t('youtube.openOnYouTube'))}</span>
        {t('youtube.networkHintAfter')}
      </p>
    </>
  );
}

type NativeState =
  | { kind: 'loading'; firstRun: boolean }
  | { kind: 'consent' }
  | { kind: 'ready'; url: string; quality: string | null }
  | { kind: 'error'; code: YouTubeStreamFailure | 'playback' };

function NativePlayer({ videoId, openOnYouTube, onUseEmbed }: {
  videoId: string;
  openOnYouTube: ReactNode;
  onUseEmbed: () => void;
}) {
  const { t } = useTranslation('reader');
  const [state, setState] = useState<NativeState>({ kind: 'loading', firstRun: false });
  const [attempt, setAttempt] = useState(0);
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
    let cancelled = false;
    setState({ kind: 'loading', firstRun: false });
    void (async () => {
      const ready = await isYouTubeToolReady();
      if (cancelled) return;
      if (!ready) setState({ kind: 'loading', firstRun: true });
      let result;
      try {
        result = await resolveYouTubeStream(videoId, hasChromeLoginConsent());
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

  const retry = useCallback(() => setAttempt(n => n + 1), []);

  let body: ReactNode;
  if (state.kind === 'ready') {
    body = (
      <video
        key={state.url}
        src={state.url}
        controls
        preload="metadata"
        title={t('youtube.playerTitle')}
        className="aspect-video min-h-[200px] w-full rounded-lg bg-black"
        onError={() => setState({ kind: 'error', code: 'playback' })}
      />
    );
  } else if (state.kind === 'loading' && state.firstRun) {
    body = (
      <div className="flex aspect-video min-h-[200px] w-full items-center justify-center rounded-lg bg-hover">
        <ToolInstallProgress progress={progress} />
      </div>
    );
  } else if (state.kind === 'loading') {
    body = (
      <div className="relative aspect-video min-h-[200px] w-full overflow-hidden rounded-lg bg-hover">
        <LoadingVeil label={t('youtube.nativeLoading')} />
      </div>
    );
  } else if (state.kind === 'consent') {
    body = (
      <div role="status" className="rounded-lg bg-muted p-4 text-ui text-muted-foreground">
        <p>{t('youtube.consentBody')}</p>
        <div className="mt-3 flex gap-2">
          <Button
            onClick={() => {
              grantChromeLoginConsent();
              retry();
            }}
          >{t('youtube.consentAccept')}</Button>
          <Button variant="ghost" onClick={onUseEmbed}>{t('youtube.consentCancel')}</Button>
        </div>
      </div>
    );
  } else {
    body = (
      <div role="status" className="rounded-lg bg-muted p-4 text-ui text-muted-foreground">
        <p>{t(`youtube.nativeErrors.${state.code}`)}</p>
        <div className="mt-3 flex items-center gap-2">
          <Button variant="outline" onClick={retry}>{t('youtube.retry')}</Button>
          <span className="text-meta">{openOnYouTube}</span>
        </div>
      </div>
    );
  }

  return (
    <>
      {body}
      <p className="mt-2 text-meta text-muted-foreground">
        {state.kind === 'ready' && state.quality
          ? t('youtube.nativeHintQuality', { quality: state.quality })
          : t('youtube.nativeHint')}
        <button type="button" className="ml-1 underline" onClick={onUseEmbed}>{t('youtube.useEmbed')}</button>
        {t('youtube.networkHintAfter')}
      </p>
    </>
  );
}

const formatMB = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

/** 第一次在 app 里播放：下载播放组件的进度（下载有百分比，后面几步只报阶段） */
function ToolInstallProgress({ progress }: { progress: YouTubeToolProgress | null }) {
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
