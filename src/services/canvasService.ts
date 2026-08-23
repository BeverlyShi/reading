/**
 * canvasService.ts — 画布落库层 · barrel 再导出
 *
 * 实现按域拆在 src/services/canvas/*（types / cardDocs / componentManifest /
 * componentLibrary）。本文件仅做再导出，保持历史 import 路径 `./canvasService` 不变。
 *
 * 沿用项目惯例：前端经 @tauri-apps/plugin-sql 直接读写 SQLite，isTauri() 守卫；
 * 内存状态由 canvasCardStore / componentLibraryStore（Zustand）持有。
 */

export * from './canvas/types';
// 画布交互重构 批1：写作卡片（画布上的文档流卡）
export * from './canvas/cardDocs';
// 画布交互重构 批2：组件库（粘贴代码入库 → 卡片里当沙箱方块插入）
export * from './canvas/componentManifest';
export * from './canvas/componentLibrary';
