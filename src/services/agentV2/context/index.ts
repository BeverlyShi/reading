/**
 * context/index.ts — Agent V2 Context Builder 出口（BEV-362）
 * 全部为纯函数：Repository/UI 焦点 → Builder → 各阶段终态上下文。
 * 作答阶段无独立 builder：Answer 直接消费 ResearchOutput（见 services.ts）。
 */

export * from './probeContext';
export * from './probeContextLoader';
export * from './researchContext';
