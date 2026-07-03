import type { CSSProperties } from 'react';
import type { ReaderTheme } from '@/types/book';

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
  isDark: boolean;
  glassIconStyle: CSSProperties;
  glassBarStyle: CSSProperties;
  resizeOverlay: ResizeOverlayStyle;
}

// ── Glass token（三主题共享，方案 C：主题色融合玻璃）────────────────────────
export function buildGlass(theme: ReaderTheme): GlassBundle {
  const glass = ({
    light: { bg: 'rgba(255,255,255,0.34)', stroke: 'rgba(255,255,255,0.62)', shadow: 'rgba(31,24,12,0.18)',  text: 'rgba(42,39,35,0.85)'   },
    warm:  { bg: 'rgba(255,248,232,0.42)', stroke: 'rgba(255,255,255,0.52)', shadow: 'rgba(82,54,18,0.19)',  text: 'rgba(58,46,32,0.85)'   },
    dark:  { bg: 'rgba(255,255,255,0.08)', stroke: 'rgba(255,255,255,0.28)', shadow: 'rgba(0,0,0,0.55)',     text: 'rgba(233,230,223,0.85)' },
  } as const)[theme];

  // 深色模式用更强的模糊 + 更亮的顶边高光，让玻璃"退隐"而非"存在"
  const isDark = theme === 'dark';

  const glassIconStyle: CSSProperties = {
    border: `1px solid ${glass.stroke}`,
    background: glass.bg,
    backdropFilter: isDark ? 'blur(28px) saturate(1.8)' : 'blur(20px) saturate(1.6)',
    WebkitBackdropFilter: isDark ? 'blur(28px) saturate(1.8)' : 'blur(20px) saturate(1.6)',
    boxShadow: `0 6px 18px ${glass.shadow}, inset 0 1px 0 rgba(255,255,255,${isDark ? '0.35' : '0.20'})`,
    color: glass.text,
  };

  const glassBarStyle: CSSProperties = {
    border: `1px solid ${glass.stroke}`,
    background: glass.bg,
    backdropFilter: isDark ? 'blur(32px) saturate(1.8)' : 'blur(26px) saturate(1.7)',
    WebkitBackdropFilter: isDark ? 'blur(32px) saturate(1.8)' : 'blur(26px) saturate(1.7)',
    boxShadow: `0 12px 36px ${glass.shadow}, inset 0 1px 0 rgba(255,255,255,${isDark ? '0.35' : '0.25'})`,
  };

  // ── Resize overlay 主题样式 ───────────────────────────────────────────────
  const resizeOverlay = ({
    light: { backdrop: 'blur(18px) saturate(1.08)', bg: 'rgba(220,222,228,0.38)', pillColor: 'rgba(30,30,40,0.68)',   pillBg: 'rgba(255,255,255,0.52)', pillBorder: 'rgba(200,200,210,0.45)' },
    warm:  { backdrop: 'blur(18px) saturate(1.12)', bg: 'rgba(255,247,235,0.34)', pillColor: 'rgba(69,47,31,0.72)',   pillBg: 'rgba(255,255,255,0.45)', pillBorder: 'rgba(255,255,255,0.42)' },
    dark:  { backdrop: 'blur(18px) brightness(0.82) saturate(0.90)', bg: 'rgba(20,20,24,0.48)', pillColor: 'rgba(210,210,220,0.78)', pillBg: 'rgba(55,55,65,0.60)',   pillBorder: 'rgba(255,255,255,0.12)' },
  } as const)[theme];

  return { glass, isDark, glassIconStyle, glassBarStyle, resizeOverlay };
}
