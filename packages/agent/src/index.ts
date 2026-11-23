/**
 * @reading/agent — 深读内置助手的核心（A 线）。见 docs「Agent 核心开发方案」。
 */

export { createWenjiAgent, loadPi, COMPACT_AT_TOKENS, DEFAULT_SKILLS_DIR, KEEP_RECENT_TOKENS } from './agent.js';
export type { SessionChoice, ThinkingLevel, WenjiAgent, WenjiAgentOptions } from './agent.js';
export { ASK_USER_TOOL } from './tools/askUser.js';
export type { AskAnswer, AskQuestion } from './tools/askUser.js';
export { classifyError, translateEvent } from './events.js';
export type { WenjiErrorKind, WenjiEvent } from './events.js';
export { checkToolCall, guardExtension } from './extensions/guard.js';
export type { GuardOptions, SessionMode } from './extensions/guard.js';
export { DEFAULT_MODEL, MissingApiKeyError, MODEL_IDS, MODEL_LABELS, isModelId } from './models.js';
export type { WenjiModelId } from './models.js';
export { agentHome, piAgentDir, sessionsDir, workspaceDir } from './paths.js';
export { systemPrompt } from './prompt.js';
export type { Lang } from './prompt.js';
export { deleteSession, listSessions, renameSession, sessionTitle } from './sessions.js';
export type { SessionSummary } from './sessions.js';
export { pageChangesOf } from './tools/tools.js';
export type { PageChange, PageChangeAction, ToolOverride, WenjiToolDetails } from './tools/tools.js';
export { formatUserContext, USER_CONTEXT_TYPE } from './extensions/userContext.js';
export type { UserContextSource } from './extensions/userContext.js';
export { defaultApps } from './apps/registry.js';
export type { WenjiApp, WenjiAppTool } from './apps/registry.js';
export { TOOL_SEARCH_TOOL, toolLoadModeFrom } from './tools/toolSearch.js';
export type { ToolLoadMode } from './tools/toolSearch.js';
