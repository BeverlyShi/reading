/**
 * canvasTokens.ts — 把画布配色 token 的当前值读出来，喂给沙箱 iframe（画布布局模板 · 批 1）
 *
 * 皮肤文档是独立文档，继承不到应用的 :root，所以皮肤里写的 `var(--canvas-accent)` 必须
 * 由宿主把值一起送进去（buildSkinDoc 会拼进文档的 :root）。跟着主题切换走：每次渲染现读，
 * 深色模式下拿到的自然是深色的那一份。
 *
 * 从哪个元素读也有讲究：样式预设（画布资产 V2.1）把覆盖值写成画布容器 / 区域节点上的内联
 * 变量，从那棵子树里的元素读到的才是「三层合并之后」的值——所以 from 参数默认根元素，
 * 需要合并结果的调用方（组件方块）传自己所在的那个元素。
 */
export { CANVAS_TOKEN_NAMES } from '@/services/canvas/tokenSafety';

import { CANVAS_TOKEN_NAMES } from '@/services/canvas/tokenSafety';

export function readCanvasTokens(from?: Element | null): Record<string, string> {
  if (typeof document === 'undefined') return {};
  const style = getComputedStyle(from ?? document.documentElement);
  const out: Record<string, string> = {};
  CANVAS_TOKEN_NAMES.forEach(name => {
    const value = style.getPropertyValue(name).trim();
    if (value) out[name] = value;
  });
  return out;
}
