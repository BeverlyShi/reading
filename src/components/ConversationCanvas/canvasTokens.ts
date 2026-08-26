/**
 * canvasTokens.ts — 把画布配色 token 的当前值读出来，喂给沙箱 iframe（画布布局模板 · 批 1）
 *
 * 皮肤文档是独立文档，继承不到应用的 :root，所以皮肤里写的 `var(--canvas-accent)` 必须
 * 由宿主把值一起送进去（buildSkinDoc 会拼进文档的 :root）。跟着主题切换走：每次渲染现读，
 * 深色模式下拿到的自然是深色的那一份。
 */

/**
 * 模板皮肤 / 组件能用的 token 白名单——皮肤里只准用这些名字（见 templateSamples 的写法）。
 * 前半是配色，后半是画布资产 V2.1 加的设计 token（字体 / 字号 / 密度 / 圆角 / 阴影 / 边框宽），
 * 默认值即卡片与区域当前的渲染口径，样式预设日后只覆盖这些变量的值，不改结构。
 */
export const CANVAS_TOKEN_NAMES = [
  '--canvas-bg', '--canvas-bd', '--canvas-dot', '--canvas-node', '--canvas-node-bd',
  '--canvas-title', '--canvas-sum', '--canvas-edge', '--canvas-handle',
  '--canvas-accent', '--canvas-accent-title', '--canvas-accent-tint', '--canvas-accent-soft',
  '--canvas-body', '--canvas-chip-bg', '--canvas-chip-tx', '--canvas-rule', '--canvas-th',
  '--canvas-font-body', '--canvas-font-title',
  '--canvas-fs-title', '--canvas-fs-sum', '--canvas-fs-body', '--canvas-fs-chip',
  '--canvas-lh-body', '--canvas-fw-title',
  '--canvas-pad-card', '--canvas-pad-block', '--canvas-gap',
  '--canvas-radius-card', '--canvas-radius-chip',
  '--canvas-shadow-card', '--canvas-bw',
] as const;

export function readCanvasTokens(): Record<string, string> {
  if (typeof document === 'undefined') return {};
  const style = getComputedStyle(document.documentElement);
  const out: Record<string, string> = {};
  CANVAS_TOKEN_NAMES.forEach(name => {
    const value = style.getPropertyValue(name).trim();
    if (value) out[name] = value;
  });
  return out;
}
