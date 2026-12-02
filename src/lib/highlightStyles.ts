/**
 * highlightStyles — 高亮五色在界面上的写法（token 见 App.css 的 --hl-*）
 *
 * tint：铺在原文上的淡底（色块、页边标记）；line：同色实线（摘句左边的竖线）。
 * EPUB 画在 SVG 上读不到 CSS 变量，用 resolveHighlightColor 现取算好的值。
 */

import type { HighlightColor } from '@/services/wiki/highlights';

export const HIGHLIGHT_TINT: Record<HighlightColor, string> = {
  yellow: 'bg-hl-yellow',
  green: 'bg-hl-green',
  blue: 'bg-hl-blue',
  pink: 'bg-hl-pink',
  purple: 'bg-hl-purple',
};

export const HIGHLIGHT_LINE: Record<HighlightColor, string> = {
  yellow: 'border-hl-yellow-line',
  green: 'border-hl-green-line',
  blue: 'border-hl-blue-line',
  pink: 'border-hl-pink-line',
  purple: 'border-hl-purple-line',
};

/** `--hl-<色>` / `--hl-<色>-line` 此刻的值 */
export function resolveHighlightColor(color: HighlightColor, kind: 'tint' | 'line' = 'tint'): string {
  const name = kind === 'tint' ? `--hl-${color}` : `--hl-${color}-line`;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
