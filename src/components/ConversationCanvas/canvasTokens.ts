/**
 * canvasTokens.ts — 把画布配色 token 的当前值读出来，喂给沙箱 iframe（画布布局模板 · 批 1）
 *
 * 皮肤文档是独立文档，继承不到应用的 :root，所以皮肤里写的 `var(--canvas-accent)` 必须
 * 由宿主把值一起送进去（buildSkinDoc 会拼进文档的 :root）。跟着主题切换走：每次渲染现读，
 * 深色模式下拿到的自然是深色的那一份。
 */

/** 模板皮肤能用的 token 白名单——皮肤里只准用这些名字（见 templateSamples 的写法）。 */
export const CANVAS_TOKEN_NAMES = [
  '--canvas-bg', '--canvas-bd', '--canvas-dot', '--canvas-node', '--canvas-node-bd',
  '--canvas-title', '--canvas-sum', '--canvas-edge', '--canvas-handle',
  '--canvas-accent', '--canvas-accent-title', '--canvas-accent-tint', '--canvas-accent-soft',
  '--canvas-body', '--canvas-chip-bg', '--canvas-chip-tx', '--canvas-rule', '--canvas-th',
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
