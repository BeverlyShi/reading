import { useEffect, useState } from 'react';
import { invoke, openUrl } from '@/platform';
import { useTranslation } from 'react-i18next';
import { isTauri } from '@/services/env';
import { checkYouTubeEmbeddable } from '@/services/youtubeEmbed';
import { LoadingVeil } from '@/components/LoadingVeil';

export function YouTubePlayer({ videoId }: { videoId: string }) {
  const { t } = useTranslation('reader');
  const [src, setSrc] = useState('');
  const [error, setError] = useState(false);
  /** 上传者禁止外站播放：挂 iframe 只会得到 YouTube 的一屏黑，换成提示卡 */
  const [blocked, setBlocked] = useState(false);
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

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

  /** 句中用小写（en：…you can open it on YouTube.），单独成行用首字母大写的 Open on YouTube */
  const openOnYouTubeLink = (label: string) => (
    <a
      href={watchUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="underline"
      onClick={event => {
        if (isTauri()) {
          event.preventDefault();
          void openUrl(watchUrl).catch(() => setError(true));
        }
      }}
    >{label}</a>
  );

  return (
    <section aria-label={t('youtube.sectionLabel')} className="mx-auto max-w-[720px] px-8 pt-8">
      {blocked ? (
        <div role="status" className="rounded-lg bg-muted p-4 text-[13px] text-muted-foreground">
          <p>{t('youtube.embedBlocked')}</p>
          <p className="mt-2">{openOnYouTubeLink(t('youtube.openOnYouTubeStandalone'))}</p>
        </div>
      ) : error ? (
        <p role="status" className="rounded-lg bg-muted p-4 text-[13px] text-muted-foreground">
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
        <div className="relative aspect-video min-h-[200px] w-full overflow-hidden rounded-lg bg-muted/40">
          <LoadingVeil label={t('youtube.loading')} />
        </div>
      )}
      {!blocked && (
        <p className="mt-2 text-[11px] text-muted-foreground">
          {t('youtube.networkHintBefore')}<span className="ml-1">{openOnYouTubeLink(t('youtube.openOnYouTube'))}</span>{t('youtube.networkHintAfter')}
        </p>
      )}
    </section>
  );
}
