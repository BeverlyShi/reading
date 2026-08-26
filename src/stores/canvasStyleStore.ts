/**
 * canvasStyleStore.ts — 画布上此刻生效的样式预设覆盖（画布资产 V2.1 · 批 3）
 *
 * 库里存的是「引用」（画布一条、每块区域各一条），能直接写进 CSS 的 token 得现解析一次
 * （见 services/presentation/styleResolver）。解析结果放内存：画布装载时解一次，
 * present_outline 应用完再解一次（canvas:presentation-changed 事件带着这一下）。
 *
 * 谁消费：**画布所在的那一列**与卡片/区域节点把它写成内联 CSS 变量（宿主 DOM 那层走级联），
 * 皮肤 iframe 与组件 iframe 在拼 srcdoc 时把它合并进 `:root{}`（沙箱继承不到宿主的级联）。
 * 注在工作区那一层而不是画布容器上：画布的底色（`--canvas-bg`）画在工作台列上，只注到
 * 容器里的话预设换了卡片、画布底色纹丝不动，风格会割成两截（画布资产 V2 · 批 3）。
 *
 * 另有一层**预览覆盖**（批 4）：AI 造出一份样式预设草稿后先在画布上临时套一下，不落库，
 * 用户点「退出预览」或发布 / 换一次预览即消失。它压在画布级之上、区域级之下——预览的是
 * 一份画布级预设，不该把用户特意给某块区域设的覆盖也顶掉。
 */
import { useMemo } from 'react';
import { create } from 'zustand';
import { resolveCanvasStyleTokensForProject } from '@/services/presentation/styleResolver';
import { scopeKey, type CanvasScope } from '@/services/canvasService';

const NO_TOKENS: Record<string, string> = {};

/** 此刻正在预览的那份草稿：名字给浮条显示，token 只活在内存里 */
export interface CanvasStylePreview {
  name: string;
  tokens: Record<string, string>;
}

interface CanvasStyleStore {
  /** 画布级覆盖 */
  canvas: Record<string, string>;
  /** 区域 id → 该区域的覆盖 */
  regions: Map<string, Record<string, string>>;
  /** 临时预览覆盖（不落库）；null = 没在预览 */
  preview: CanvasStylePreview | null;
  /** 当前这份解析结果属于哪个范围；null = 还没解析过 */
  loadedScopeKey: string | null;
  /** 内容签名：画布层用它判断要不要重建节点对象 */
  signature: string;
  loadStyles: (scope: CanvasScope) => Promise<void>;
  /** 套上一次预览：新的顶掉旧的 */
  setPreview: (name: string, tokens: Record<string, string>) => void;
  clearPreview: () => void;
  reset: () => void;
}

/** 同 canvasRegionStore：只有最后一次发起的解析能写回结果 */
let loadSeq = 0;

function signatureOf(
  canvas: Record<string, string>,
  regions: Map<string, Record<string, string>>,
  preview: CanvasStylePreview | null,
): string {
  const parts = [JSON.stringify(canvas), `preview:${JSON.stringify(preview)}`];
  [...regions.keys()].sort().forEach(id => parts.push(`${id}:${JSON.stringify(regions.get(id))}`));
  return parts.join('|');
}

export const useCanvasStyleStore = create<CanvasStyleStore>((set, get) => ({
  canvas: NO_TOKENS,
  regions: new Map(),
  preview: null,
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
    const { preview } = get();
    set({ canvas, regions, loadedScopeKey: key, signature: signatureOf(canvas, regions, preview) });
  },

  setPreview: (name, tokens) => {
    const preview: CanvasStylePreview = { name, tokens };
    const { canvas, regions } = get();
    set({ preview, signature: signatureOf(canvas, regions, preview) });
  },

  clearPreview: () => {
    if (!get().preview) return;
    const { canvas, regions } = get();
    set({ preview: null, signature: signatureOf(canvas, regions, null) });
  },

  reset: () => {
    loadSeq += 1;
    set({ canvas: NO_TOKENS, regions: new Map(), preview: null, loadedScopeKey: null, signature: '' });
  },
}));

/**
 * 画布级此刻生效的内联变量：画布预设 ⊕ 预览覆盖。区域级那层写在各自的节点上，
 * 靠 DOM 级联天然压过这里——预览不该顶掉用户特意给某块区域设的覆盖。
 * 工作区列与画布容器共用这一份，退出预览 / 清掉预设即回落 `:root` 的默认值。
 */
export function useCanvasStyleVars(): Record<string, string> {
  const canvas = useCanvasStyleStore(s => s.canvas);
  const preview = useCanvasStyleStore(s => s.preview);
  return useMemo(() => ({ ...canvas, ...preview?.tokens }), [canvas, preview]);
}

/** 某块区域此刻的合并覆盖：画布级打底，预览压在中间，区域级最后落笔。 */
export function canvasStyleTokensFor(regionId?: string | null): Record<string, string> {
  const { canvas, regions, preview } = useCanvasStyleStore.getState();
  const region = regionId ? regions.get(regionId) : undefined;
  if (!region && !preview) return canvas;
  return { ...canvas, ...preview?.tokens, ...region };
}
