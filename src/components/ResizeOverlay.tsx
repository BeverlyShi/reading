
interface ResizeOverlayStyle {
  backdrop: string;
  bg: string;
  pillColor: string;
  pillBg: string;
  pillBorder: string;
}

interface ResizeOverlayProps {
  isResizing: boolean;
  style: ResizeOverlayStyle;
}

/** Resize blur overlay (Apple Books style, BEV-19). */
export function ResizeOverlay({ isResizing, style: s }: ResizeOverlayProps) {
  return (
    <div
      aria-hidden="true"
      className="absolute inset-0 pointer-events-none"
      style={{
        zIndex: 18,
        backdropFilter: s.backdrop,
        background: s.bg,
        opacity: isResizing ? 1 : 0,
        visibility: isResizing ? 'visible' : 'hidden',
        transition: isResizing
          ? 'opacity 180ms ease'
          : 'opacity 220ms ease, visibility 0s linear 220ms',
      }}
    >
      <span
        className="absolute left-1/2 -translate-x-1/2"
        style={{
          bottom: '42px',
          padding: '8px 14px',
          borderRadius: '999px',
          color: s.pillColor,
          background: s.pillBg,
          border: `1px solid ${s.pillBorder}`,
          fontSize: '14px',
          boxShadow: '0 8px 28px rgba(0,0,0,0.12)',
          whiteSpace: 'nowrap',
        }}
      >
        正在重新排版…
      </span>
    </div>
  );
}

