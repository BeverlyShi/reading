import type { CSSProperties } from 'react';

/** Resize overlay 主题样式（传给 ResizeOverlay 的 style prop）。 */
export interface ResizeOverlayStyle {
  backdrop: string;
  bg: string;
  pillColor: string;
  pillBg: string;
  pillBorder: string;
}

export interface GlassBundle {
  /** 主题色融合玻璃 token（方案 C）。 */
  glass: { bg: string; stroke: string; shadow: string; text: string };
  glassIconStyle: CSSProperties;
  glassBarStyle: CSSProperties;
  resizeOverlay: ResizeOverlayStyle;
}

// ── Glass token（方案 C：主题色融合玻璃）──────────────────────────────────
export function buildGlass(): GlassBundle {
  const glass = { bg: 'rgba(255,255,255,0.34)', stroke: 'rgba(255,255,255,0.62)', shadow: 'rgba(31,24,12,0.18)', text: 'rgba(42,39,35,0.85)' };

  const glassIconStyle: CSSProperties = {
    border: `1px solid ${glass.stroke}`,
    background: glass.bg,
    backdropFilter: 'blur(20px) saturate(1.6)',
    WebkitBackdropFilter: 'blur(20px) saturate(1.6)',
    boxShadow: `0 6px 18px ${glass.shadow}, inset 0 1px 0 rgba(255,255,255,0.20)`,
    color: glass.text,
  };

  const glassBarStyle: CSSProperties = {
    border: `1px solid ${glass.stroke}`,
    background: glass.bg,
    backdropFilter: 'blur(26px) saturate(1.7)',
    WebkitBackdropFilter: 'blur(26px) saturate(1.7)',
    boxShadow: `0 12px 36px ${glass.shadow}, inset 0 1px 0 rgba(255,255,255,0.25)`,
  };

  // ── Resize overlay 样式 ───────────────────────────────────────────────────
  const resizeOverlay: ResizeOverlayStyle = {
    backdrop: 'blur(18px) saturate(1.08)', bg: 'rgba(220,222,228,0.38)', pillColor: 'rgba(30,30,40,0.68)', pillBg: 'rgba(255,255,255,0.52)', pillBorder: 'rgba(200,200,210,0.45)',
  };

  return { glass, glassIconStyle, glassBarStyle, resizeOverlay };
}
