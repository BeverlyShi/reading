import { useEffect, useState } from 'react';
import { invoke, listen, openUrl } from '@/platform';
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
  /** 在 app 里登录 YouTube 之后重挂播放器（换 key），新的一次请求才带上登录状态 */
  const [reloadKey, setReloadKey] = useState(0);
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

  // 登录窗口（点下面的「登录 YouTube」，或播放器里的「Sign in」）登录成功后，重新加载播放器
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void listen<{ ok: boolean }>('youtube-signed-in', event => {
      if (event.payload?.ok) setReloadKey(k => k + 1);
    }).then(off => { if (disposed) off(); else unlisten = off; });
    return () => { disposed = true; unlisten?.(); };
  }, []);

  const signIn = () => { void invoke('youtube_sign_in').catch(() => {}); };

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
        <div role="status" className="rounded-lg bg-muted p-4 text-ui text-muted-foreground">
          <p>{t('youtube.embedBlocked')}</p>
          <p className="mt-2">{openOnYouTubeLink(t('youtube.openOnYouTubeStandalone'))}</p>
        </div>
      ) : error ? (
        <p role="status" className="rounded-lg bg-muted p-4 text-ui text-muted-foreground">
          {t('youtube.loadFailed')}
        </p>
      ) : src ? (
        <iframe
          key={`${src}#${reloadKey}`}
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
      {!blocked && (
        <p className="mt-2 text-meta text-muted-foreground">
          {t('youtube.networkHintBefore')}<span className="ml-1">{openOnYouTubeLink(t('youtube.openOnYouTube'))}</span>
          {isTauri() ? (
            // 被「确认你不是机器人」拦下时：在 app 里登录一次 YouTube 再播
            <>
              {t('youtube.signInBefore')}
              <button type="button" className="underline" onClick={signIn}>{t('youtube.signIn')}</button>
              {t('youtube.signInAfter')}
            </>
          ) : t('youtube.networkHintAfter')}
        </p>
      )}
    </section>
  );
}
