/**
 * deepseekModels.ts — DeepSeek 模型与思考开关的单一来源（BEV-129 / S2）
 *
 * 把分散在各服务里硬编码的模型名集中到此处，便于：
 * ① 统一切换 / 回退模型；② 清理旧名 deepseek-chat / deepseek-reasoner（2026-07-24 弃用）隐患。
 *
 * 抽取层（C1）改用非思考的 flash：抽取本质是「逐句分类 + 套格式」，非思考足以胜任，
 * 且关闭思考模式后整个 token 预算给到 JSON 正文，消除「隐藏推理 token 吃额度 → 截断」的头号风险。
 * 关系判定层（C3）本期不变（仍 pro）；切换需它自己的打样，故只共享常量、不改其行为。
 */

/** 抽取层（canvasExtractService）：pro 底座但仍关思考——换更强模型验证抽取质量，
 *  同时保留「关思考」把 token 预算全留给 JSON 正文，规避隐藏推理 token 致截断的风险。 */
export const EXTRACT_MODEL = 'deepseek-v4-pro';

/** 关系判定层（canvasRelationService / C3）：本期保持 pro，行为不变 */
export const RELATION_MODEL = 'deepseek-v4-pro';

/** 关闭思考模式：不再产生隐藏推理 token（非思考模式下方可使用 temperature） */
export const THINKING_OFF = { type: 'disabled' } as const;

/** 开启思考模式：用于需要推理判断的环节（如多话题语义切分）。开思考后不可再传 temperature。 */
export const THINKING_ON = { type: 'enabled' } as const;

/** 抽取层 max_tokens：富节点 sections 更长，由 4096 上调留足空间 */
export const EXTRACT_MAX_TOKENS = 8192;
