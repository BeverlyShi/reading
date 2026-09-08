import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import { isTauri } from '@/services/env';

export function YouTubePlayer({ videoId }: { videoId: string }) {
  const [src, setSrc] = useState('');
  const [error, setError] = useState(false);
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;

  useEffect(() => {
    let cancelled = false;
    setSrc('');
    setError(false);
    // HTTP wrapper gives the embedded player a browser-supplied Referer in production WKWebView.
    const url = isTauri()
      ? invoke<string>('get_youtube_player_url', { videoId })
      : Promise.resolve(`https://www.youtube.com/embed/${videoId}`);
    void url.then(value => {
      if (!cancelled) setSrc(value);
    }).catch(() => {
      if (!cancelled) setError(true);
    });
    return () => { cancelled = true; };
  }, [videoId]);

  return (
    <section aria-label="YouTube 视频" className="mx-auto max-w-[720px] px-8 pt-8">
      {error ? (
        <p role="status" className="rounded-lg bg-muted p-4 text-sm text-muted-foreground">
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
        <p role="status" className="text-sm text-muted-foreground">正在加载播放器…</p>
      )}
      <p className="mt-2 text-xs text-muted-foreground">
        需要联网。若视频无法播放，可
        <a
          href={watchUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="ml-1 underline"
          onClick={event => {
            if (isTauri()) {
              event.preventDefault();
              void openUrl(watchUrl).catch(() => setError(true));
            }
          }}
        >在 YouTube 打开</a>。
      </p>
    </section>
  );
}
