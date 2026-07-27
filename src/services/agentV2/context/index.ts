/**
 * context/index.ts — Agent V2 Context Builder 出口（BEV-362）
 * 全部为纯函数：Repository/UI 焦点 → Builder → 各阶段终态上下文。
 * 作答阶段无独立 builder：Answer 直接消费 ResearchOutput（见 services.ts）。
 *
 * BEV-375：researchContext.ts（Planner/Supervisor 终态上下文组装）随研究环 v1 固定阶段链
 * 一并下线——本文件不再导出它，探测环 probeContext/probeContextLoader 不受影响。
 */

export * from './probeContext';
export * from './probeContextLoader';
