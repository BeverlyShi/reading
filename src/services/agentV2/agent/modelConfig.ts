/**
 * agent/modelConfig.ts — agent 循环的模型调用配置
 *
 * 单独成常量而非写死在装配层：生产装配（appEntryV2Assembly.ts）与 Agent Lab 默认档必须是
 * 同一套参数，否则 Lab 里测出来的表现不代表线上。是否开思考待验收数据决定，改这里一处即可。
 */

/** 与 Agent Lab 默认档对齐，显式关思考 */
export const AGENT_MODEL_STREAM_CONFIG = { thinking: false } as const;
