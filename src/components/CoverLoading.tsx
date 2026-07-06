import { cn } from '@/lib/utils';
import { getPlaceholderColor } from '@/lib/cover';

interface CoverLoadingProps {
  title: string;
  author: string;
  coverData?: string;
  /** 'show' = fully visible, 'fade' = fading out, 'done' = unmounted */
  phase: 'show' | 'fade';
}

export function CoverLoading({ title, author, coverData, phase }: CoverLoadingProps) {
  const placeholderColor = getPlaceholderColor(title);

  return (
    <div
      className={cn(
        'absolute inset-0 z-10 flex flex-col items-center justify-center',
        'transition-opacity duration-700 ease-in-out',
        phase === 'fade' ? 'opacity-0 pointer-events-none' : 'opacity-100'
      )}
      style={{ willChange: 'opacity' }}
    >
      {/* Blurred cover background */}
      {coverData ? (
        <div
          className="absolute inset-0"
          style={{
            backgroundImage: `url(${coverData})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            filter: 'blur(28px)',
            transform: 'scale(1.15)',
          }}
        />
      ) : (
        <div className="absolute inset-0" style={{ backgroundColor: placeholderColor }} />
      )}

      {/* Dim overlay */}
      <div className="absolute inset-0 bg-black/55" />

      {/* Content card */}
      <div className="relative flex flex-col items-center gap-5">
        {/* Cover thumbnail */}
        <div className="h-40 w-auto rounded-xl overflow-hidden shadow-2xl ring-1 ring-white/10">
          {coverData ? (
            <img src={coverData} alt={title} className="h-full w-auto object-cover" />
          ) : (
            <div
              className="h-full w-28 flex items-end p-3"
              style={{ backgroundColor: placeholderColor }}
            >
              <span className="text-white/80 text-xs font-medium leading-snug line-clamp-3">{title}</span>
            </div>
          )}
        </div>

        {/* Title + author（标题可能是超长文章标题——截断 2 行 + 断词，避免撑爆封面唤醒态） */}
        <div className="text-center px-8 max-w-md">
          <p className="text-white font-semibold text-base leading-snug line-clamp-2 break-words">{title}</p>
          {author && (
            <p className="text-white/55 text-sm mt-1">{author}</p>
          )}
        </div>

        {/* Indeterminate progress bar — uses transform only (compositor thread) */}
        <div className="relative w-44 h-[2px] rounded-full overflow-hidden bg-white/20">
          <div
            className="absolute left-0 h-full w-[45%] rounded-full bg-white/75"
            style={{ animation: 'indeterminate 1.6s ease-in-out infinite', willChange: 'transform' }}
          />
        </div>
      </div>
    </div>
  );
}

