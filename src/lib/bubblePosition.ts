/**
 * bubblePosition.ts
 * 共享的气泡定位计算逻辑，供 TranslationBubble 和 SourceQuoteBubble 使用。
 */

// ── Layout constants ──────────────────────────────────────────────────────────
export const ABOVE_GAP        = 12;   // gap: bubble-bottom → anchor-top (show-above mode)
export const BELOW_GAP        = 10;   // gap: anchor-bottom → bubble-top (show-below mode)
export const NAV_H            = 68;   // clearance for floating nav bar at container bottom
export const TOP_MARGIN       = 8;    // min distance from container top edge
export const MIN_USABLE_HEIGHT = 80;  // minimum spaceAbove required to show bubble above selection;
                                      // matches the maxHeight floor — avoids introducing new magic numbers

/**
 * 计算气泡的定位参数。
 *
 * @param x               锚点水平中心（容器坐标系）
 * @param y               锚点顶部（容器坐标系）
 * @param yBottom         锚点底部（容器坐标系）
 * @param bubbleW         气泡宽度（px）
 * @param formCap         气泡最大高度上限（px）
 * @param containerWidth  容器宽度
 * @param containerHeight 容器高度
 * @param minUsableHeight 上方空间低于此值时降级到下方显示（默认 MIN_USABLE_HEIGHT=80）。
 *                        含固定 UI（标题栏/导航栏）的气泡应传入更大的值，
 *                        例如 SourceQuoteBubble 传入 FIXED_H(100) + MIN_CONTENT_H(80) = 180。
 */
export function calcPosition(
  x: number,
  y: number,
  yBottom: number,
  bubbleW: number,
  formCap: number,
  containerWidth: number,
  containerHeight: number,
  minUsableHeight: number = MIN_USABLE_HEIGHT,
) {
  // 水平方向：以锚点中心为基准，左右各留 8px 边距防止被裁切

  // Guard: return safe defaults when container dimensions are not yet available.
  // This prevents NaN propagation and React render crashes during panel transitions
  // or when the reader area DOM ref is temporarily detached.
  if (containerWidth <= 0 || containerHeight <= 0) {
    return {
      clampedX: x,
      topPx: y - ABOVE_GAP,
      transform: "translateX(-50%) translateY(-100%)",
      maxHeight: minUsableHeight,
    };
  }
  const clampedX = Math.max(
    bubbleW / 2 + 8,
    Math.min(x, containerWidth - bubbleW / 2 - 8),
  );

  const spaceAbove = y - ABOVE_GAP - TOP_MARGIN;
  const spaceBelow = containerHeight - yBottom - BELOW_GAP - NAV_H;

  // 优先上方：仅当上方可用空间不足 minUsableHeight 时才降级到下方。
  // 翻译气泡用默认值 80px；含固定 UI 的气泡（如 SourceQuoteBubble）传入更大阈值，
  // 确保内容区拥有最小可读高度，避免气泡被压缩到几乎不可用的状态。
  let showBelow = spaceAbove < minUsableHeight;

  // Safety flip: when the preferred side (below) has even less usable height
  // than above, flip back to above. Prevents bubble squish when the
  // selection extends to the bottom of the page and below offers negligible space.
  if (showBelow && spaceBelow < spaceAbove) {
    showBelow = false;
  }

  const maxHeight = Math.max(minUsableHeight, Math.min(formCap, showBelow ? spaceBelow : spaceAbove));

  const topPx = showBelow
    ? Math.min(yBottom + BELOW_GAP, containerHeight - maxHeight - NAV_H - 4)
    : y - ABOVE_GAP;

  const transform = showBelow
    ? 'translateX(-50%)'
    : 'translateX(-50%) translateY(-100%)';

  return { clampedX, topPx, transform, maxHeight };
}
