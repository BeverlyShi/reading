import { create } from 'zustand';

/**
 * 镜头单一真相（BEV-160 / D · AC5）。
 *
 * 「在读哪本 / 看全景」收敛为一个全局状态：画布范围（book ⇄ project 镜头）、
 * 中栏书页显隐、对话范围（F/BEV-162 接入）全部由它派生，杜绝「画布切了、对话没切」的裂缝。
 *
 * 写侧真相仍是路由（App 持有 bookId/projectId）：ReaderPage 在挂载 / 切书 / 升级项目时调
 * `enter(bookId, projectId)` 把路由身份同步进来；读侧消费方一律读本 store，而不是各自存局部镜头。
 *
 * - `reading`  = 读这本：画布 book 镜头、中栏书页展开。
 * - `panorama` = 看全景：画布 project 镜头（须有 projectId）、中栏书页收起、画布铺满。
 */
export type LensMode = 'reading' | 'panorama';

interface LensStore {
  mode: LensMode;
  /** 当前研究项目 id（独立书阅读 = null）。来自路由。 */
  projectId: string | null;
  /** 在读的书 id。来自路由。 */
  bookId: string | null;
  /**
   * 进阅读时左栏的「范围已收窄」系统提示（AC4）。从全景/某领地进某本书时设上，
   * ReaderPage 在左栏渲染为一条系统消息条，数秒后自动清。
   */
  notice: string | null;

  /**
   * 同步路由身份。换书 = 镜头重置回 reading（切到另一本在读的书必然是阅读态）；
   * 仅 projectId 变化（如「展开研究」升级，书没变）则保留当前镜头，让升级后能停在 panorama。
   */
  enter: (bookId: string, projectId: string | null) => void;
  /** 切到看全景（须先有 projectId，否则无项目可看，静默忽略）。 */
  switchToPanorama: () => void;
  /** 切到读这本。 */
  switchToReading: () => void;
  /** 在读 ⇄ 全景间切换。 */
  toggle: () => void;
  /** 设/清「范围已收窄」系统提示。 */
  setNotice: (notice: string | null) => void;
}

export const useLensStore = create<LensStore>((set) => ({
  mode: 'reading',
  projectId: null,
  bookId: null,
  notice: null,

  enter: (bookId, projectId) => set(s => ({
    bookId,
    projectId,
    mode: s.bookId === bookId ? s.mode : 'reading',
  })),

  switchToPanorama: () => set(s => (s.projectId ? { mode: 'panorama' } : {})),
  switchToReading: () => set({ mode: 'reading' }),
  toggle: () => set(s => ({ mode: s.mode === 'panorama' ? 'reading' : (s.projectId ? 'panorama' : 'reading') })),
  setNotice: (notice) => set({ notice }),
}));
