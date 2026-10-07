import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { isTauri } from '@/services/env';
import { checkYouTubeEmbeddable } from '@/services/youtubeEmbed';

export function YouTubePlayer({ videoId }: { videoId: string }) {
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

  const openOnYouTube = (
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
    >在 YouTube 打开</a>
  );

  return (
    <section aria-label="YouTube 视频" className="mx-auto max-w-[720px] px-8 pt-8">
      {blocked ? (
        <div role="status" className="rounded-lg bg-muted p-4 text-[13px] text-muted-foreground">
          <p>这个视频的上传者不允许在其他网站播放</p>
          <p className="mt-2">{openOnYouTube}</p>
        </div>
      ) : error ? (
        <p role="status" className="rounded-lg bg-muted p-4 text-[13px] text-muted-foreground">
          播放器加载失败，文字仍可阅读。
        </p>
      ) : src ? (
        <iframe
          key={src}
          title="YouTube 视频播放器"
          src={src}
          className="aspect-video min-h-[200px] w-full rounded-lg border-0 bg-black"
          allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
          allowFullScreen
          referrerPolicy="strict-origin-when-cross-origin"
          onError={() => setError(true)}
        />
      ) : (
        <p role="status" className="text-[13px] text-muted-foreground">正在加载播放器…</p>
      )}
      {!blocked && (
        <p className="mt-2 text-[11px] text-muted-foreground">
          需要联网。若视频无法播放，可<span className="ml-1">{openOnYouTube}</span>。
        </p>
      )}
    </section>
  );
}
