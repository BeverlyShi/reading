/**
 * canvasService.ts — 对话驱动画布（BEV-113 / C1 BEV-118）落库层 · barrel 再导出
 *
 * 实现已按域拆到 src/services/canvas/*（types / detail / mappers / dbUtil /
 * read / clusters / islands / nodes / edges / merge / projects）。
 * 本文件仅做再导出，保持历史 import 路径 `./canvasService` 不变。
 *
 * 三表（canvas_clusters / canvas_nodes / canvas_edges）的读写；内存状态由
 * canvasStore（Zustand）持有，本层只管 SQLite。沿用项目惯例：前端经
 * @tauri-apps/plugin-sql 直接读写，isTauri() 守卫。
 */

export * from './canvas/types';
export * from './canvas/detail';
export * from './canvas/read';
export * from './canvas/order';
export * from './canvas/clusters';
export * from './canvas/islands';
export * from './canvas/nodes';
export * from './canvas/edges';
export * from './canvas/merge';
export * from './canvas/projects';
// 大纲 2.0 阶段 2b：变更计划协议与 ChangeSet 执行器（消费方在阶段 3a 的 Agent 工具层）
export * from './canvas/materials';
export * from './canvas/changePlan';
export * from './canvas/changePlanValidate';
export * from './canvas/changePlanRisk';
export * from './canvas/changeSetStore';
export * from './canvas/outlineOps';
export * from './canvas/changeSetExecutor';
// 大纲 2.0 阶段 3a：大纲读取（骨架 / 详情 / 轻量摘要），消费方是 Agent 的 read_outline 与冻结包
export * from './canvas/outlineRead';
// 画布交互重构 批1：写作卡片（画布上的文档流卡，与岛 / 簇共存）
export * from './canvas/cardDocs';
// 画布交互重构 批2：组件库（粘贴代码入库 → 卡片里当沙箱方块插入）
export * from './canvas/componentManifest';
export * from './canvas/componentLibrary';
