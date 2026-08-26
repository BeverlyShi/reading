/**
 * canvasStyleStore.ts — 画布上此刻生效的样式预设覆盖（画布资产 V2.1 · 批 3）
 *
 * 库里存的是「引用」（画布一条、每块区域各一条），能直接写进 CSS 的 token 得现解析一次
 * （见 services/presentation/styleResolver）。解析结果放内存：画布装载时解一次，
 * present_outline 应用完再解一次（canvas:presentation-changed 事件带着这一下）。
 *
 * 谁消费：画布容器与卡片/区域节点把它写成内联 CSS 变量（宿主 DOM 那层走级联），
 * 皮肤 iframe 与组件 iframe 在拼 srcdoc 时把它合并进 `:root{}`（沙箱继承不到宿主的级联）。
 */
import { create } from 'zustand';
import { resolveCanvasStyleTokensForProject } from '@/services/presentation/styleResolver';
import { scopeKey, type CanvasScope } from '@/services/canvasService';

const NO_TOKENS: Record<string, string> = {};

interface CanvasStyleStore {
  /** 画布级覆盖 */
  canvas: Record<string, string>;
  /** 区域 id → 该区域的覆盖 */
  regions: Map<string, Record<string, string>>;
  /** 当前这份解析结果属于哪个范围；null = 还没解析过 */
  loadedScopeKey: string | null;
  /** 内容签名：画布层用它判断要不要重建节点对象 */
  signature: string;
  loadStyles: (scope: CanvasScope) => Promise<void>;
  reset: () => void;
}

/** 同 canvasRegionStore：只有最后一次发起的解析能写回结果 */
let loadSeq = 0;

function signatureOf(canvas: Record<string, string>, regions: Map<string, Record<string, string>>): string {
  const parts = [JSON.stringify(canvas)];
  [...regions.keys()].sort().forEach(id => parts.push(`${id}:${JSON.stringify(regions.get(id))}`));
  return parts.join('|');
}

export const useCanvasStyleStore = create<CanvasStyleStore>(set => ({
  canvas: NO_TOKENS,
  regions: new Map(),
  loadedScopeKey: null,
  signature: '',

  loadStyles: async (scope) => {
    const key = scopeKey(scope);
    const seq = ++loadSeq;
    // 只有项目画布跟着大纲呈现走，书籍画布没有主题也就没有样式预设
    const resolved = scope.kind === 'project'
      ? await resolveCanvasStyleTokensForProject(scope.id).catch(() => null)
      : null;
    if (seq !== loadSeq) return;
    const canvas = resolved?.canvas ?? NO_TOKENS;
    const regions = resolved?.regions ?? new Map<string, Record<string, string>>();
    set({ canvas, regions, loadedScopeKey: key, signature: signatureOf(canvas, regions) });
  },

  reset: () => {
    loadSeq += 1;
    set({ canvas: NO_TOKENS, regions: new Map(), loadedScopeKey: null, signature: '' });
  },
}));

/** 某块区域此刻的合并覆盖：画布级打底，区域级压在上面。 */
export function canvasStyleTokensFor(regionId?: string | null): Record<string, string> {
  const { canvas, regions } = useCanvasStyleStore.getState();
  const region = regionId ? regions.get(regionId) : undefined;
  if (!region) return canvas;
  return { ...canvas, ...region };
}
