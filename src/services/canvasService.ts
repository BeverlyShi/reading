/**
 * canvasService.ts — 画布落库层 · barrel 再导出
 *
 * 实现按域拆在 src/services/canvas/*（types / cardDocs）。本文件仅做再导出，保持历史
 * import 路径 `./canvasService` 不变。
 *
 * 沿用项目惯例：前端经 @tauri-apps/plugin-sql 直接读写 SQLite，isTauri() 守卫。
 */

export * from './canvas/types';
// 写作卡片（画布上的文档流卡）：画布退役后只剩 read_excerpts 一条读路径
export * from './canvas/cardDocs';
