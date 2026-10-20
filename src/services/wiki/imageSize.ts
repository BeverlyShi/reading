/**
 * 正文图片的三档宽度。没设 = 原图大小、最宽到整栏；图片一律独占一行居中。
 * Markdown 里记在 alt 末尾：`![说明|medium](a.png)`，同 Obsidian 在 alt 里用 `|` 记尺寸的写法；
 * 原生主题 JSON 里就是 image 节点的 size 属性。编辑态（imageBlock）与阅读态（WikiMarkdown）共用。
 */

export const IMAGE_SIZES = ['small', 'medium', 'large'] as const;
export type ImageSize = typeof IMAGE_SIZES[number];

/** 三档占正文栏的比例（%） */
export const IMAGE_SIZE_PERCENT: Record<ImageSize, number> = { small: 33, medium: 60, large: 100 };

const IMAGE_ALT_SIZE = /^([\s\S]*)\|(small|medium|large)$/;

export function isImageSize(value: unknown): value is ImageSize {
  return typeof value === 'string' && (IMAGE_SIZES as readonly string[]).includes(value);
}

/** alt 原文 → 说明 + 尺寸；末尾没有尺寸标记就原样返回 */
export function splitImageAlt(alt: string | null | undefined): { alt: string | null; size: ImageSize | null } {
  if (alt == null) return { alt: null, size: null };
  const m = IMAGE_ALT_SIZE.exec(alt);
  return m ? { alt: m[1], size: m[2] as ImageSize } : { alt, size: null };
}

/** 最接近的一档（拖把手松手时吸附） */
export function nearestImageSize(percent: number): ImageSize {
  let best: ImageSize = 'medium';
  let diff = Infinity;
  for (const size of IMAGE_SIZES) {
    const d = Math.abs(IMAGE_SIZE_PERCENT[size] - percent);
    if (d < diff) { diff = d; best = size; }
  }
  return best;
}
