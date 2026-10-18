/**
 * AiCompanionIcon — 「AI 伴读」按钮上的图标：缩小的助手球（同右下角悬浮球的两团颜色），一眼认出是助手。
 * 工具条不一定加载了 agent.css，样式写在行内。
 */

export function AiCompanionIcon({ size = 12 }: { size?: number }) {
  return (
    <span
      aria-hidden
      style={{
        display: 'inline-block',
        flex: 'none',
        width: size,
        height: size,
        borderRadius: 999,
        background: 'radial-gradient(circle at 38% 22%,#f6a684 0%,#e8754d 32%,rgba(232,117,77,0) 58%),radial-gradient(circle at 62% 92%,#4a8a6c 0%,#346b52 42%,#1f4334 80%)',
        boxShadow: 'inset -1px -2px 3px rgba(0,0,0,.25)',
      }}
    />
  );
}
