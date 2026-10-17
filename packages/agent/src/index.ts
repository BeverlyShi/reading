/**
 * @reading/agent — 深读内置助手的核心（A 线）。见 docs「Agent 核心开发方案」。
 */

export { createWenjiAgent, loadPi, COMPACT_AT_TOKENS, DEFAULT_SKILLS_DIR, KEEP_RECENT_TOKENS } from './agent.js';
export type { SessionChoice, ThinkingLevel, WenjiAgent, WenjiAgentOptions } from './agent.js';
export { checkToolCall, guardExtension } from './guard.js';
export type { GuardOptions, SessionMode } from './guard.js';
export { DEFAULT_MODEL, MissingApiKeyError, MODEL_IDS, MODEL_LABELS, isModelId } from './models.js';
export type { WenjiModelId } from './models.js';
export { agentHome, piAgentDir, sessionsDir } from './paths.js';
export { systemPrompt } from './prompt.js';
export type { Lang } from './prompt.js';
export { pageChangesOf } from './tools.js';
export type { PageChange, PageChangeAction, WenjiToolDetails } from './tools.js';
