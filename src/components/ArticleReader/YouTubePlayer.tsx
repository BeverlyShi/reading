import { useEffect, useState, type ReactNode } from 'react';
import { invoke, openUrl } from '@/platform';
import { useTranslation } from 'react-i18next';
import { isDesktop } from '@/services/env';
import { checkYouTubeEmbeddable } from '@/services/youtubeEmbed';
import { getYouTubePlayerMode, setYouTubePlayerMode, type YouTubePlayerMode } from '@/services/youtubePlayback';
import { LoadingVeil } from '@/components/LoadingVeil';
import { useYouTubeStream, YouTubeStreamStatus } from './YouTubeStream';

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
  const desktop = isDesktop();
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
        const value = isDesktop()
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

function NativePlayer({ videoId, openOnYouTube, onUseEmbed }: {
  videoId: string;
  openOnYouTube: ReactNode;
  onUseEmbed: () => void;
}) {
  const { t } = useTranslation('reader');
  const stream = useYouTubeStream(videoId);
  const { state } = stream;

  return (
    <>
      {state.kind === 'ready' ? (
        <video
          key={state.url}
          src={state.url}
          controls
          preload="metadata"
          title={t('youtube.playerTitle')}
          className="aspect-video min-h-[200px] w-full rounded-lg bg-black"
          onError={() => stream.fail('playback')}
        />
      ) : (
        <YouTubeStreamStatus
          stream={stream}
          openOnYouTube={openOnYouTube}
          onDecline={onUseEmbed}
          frameClassName="aspect-video min-h-[200px] w-full rounded-lg bg-hover"
        />
      )}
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
