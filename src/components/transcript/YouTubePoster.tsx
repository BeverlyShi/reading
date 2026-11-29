/**
 * YouTubePoster — 音视频页里 YouTube 视频还没开始取流时的那一块：16:9 封面 + 居中播放键。
 *
 * 打开页面不碰网络（取一次直链要十来秒，还可能要借登录），先把封面摆出来，页面立刻是完整的；
 * 点播放（或点文字稿里某一句）才开始取，取的时候封面上叠一层「正在连接 YouTube…」。
 * 封面优先用导入时存下的 coverData，没有就用 YouTube 的公开缩略图，图也拿不到就只剩灰底。
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LoaderCircle, Play } from '@/components/ui/icons';
import { cn } from '@/lib/utils';
import { formatClock } from '@/services/transcriptReadService';

export function YouTubePoster({ videoId, cover, loading, durationMs, onPlay }: {
  videoId: string;
  cover?: string | null;
  /** 已经点了、正在取直链 */
  loading: boolean;
  durationMs?: number;
  onPlay: () => void;
}) {
  const { t } = useTranslation('reader');
  const [imgFailed, setImgFailed] = useState(false);
  const src = cover || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  return (
    <button
      type="button"
      data-youtube-poster=""
      aria-label={loading ? t('youtube.connecting') : t('youtube.play')}
      aria-busy={loading || undefined}
      disabled={loading}
      onClick={onPlay}
      className="group relative block aspect-video w-full overflow-hidden rounded-md bg-hover disabled:cursor-progress"
    >
      {!imgFailed && (
        <img
          src={src}
          alt=""
          draggable={false}
          onError={() => setImgFailed(true)}
          className="absolute inset-0 size-full object-cover"
        />
      )}
      <span className="absolute inset-0 bg-black/25 transition-colors group-hover:bg-black/35" />
      <span className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 text-white">
        <span className={cn(
          'flex size-14 items-center justify-center rounded-full bg-black/60 transition-transform',
          !loading && 'group-hover:scale-105',
        )}>
          {/* design-token-exception: 封面中央播放钮，56px 圆底配 24px 图标，比工具栏档位大 */}
          {loading && <LoaderCircle aria-hidden="true" className="size-6 animate-spin" />}
          {/* design-token-exception: 同上 */}
          {!loading && <Play aria-hidden="true" className="ml-0.5 size-6 fill-current" />}
        </span>
        {loading && <span className="rounded-sm bg-black/60 px-2 py-0.5 text-meta">{t('youtube.connecting')}</span>}
      </span>
      {!loading && !!durationMs && durationMs > 0 && (
        <span className="absolute right-2 bottom-2 rounded-sm bg-black/70 px-1.5 py-0.5 text-meta text-white tabular-nums">
          {formatClock(durationMs)}
        </span>
      )}
    </button>
  );
}
