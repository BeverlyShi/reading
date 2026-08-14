/**
 * conversationKey.ts — 统一会话键派生（BEV-368 统一研究会话）
 *
 * ChatPanel 历史层（ai_conversations/chat_evidence*）与 agentV2 记忆层（agent_*）
 * 共用同一份会话键，禁止各自拼键。用结构化参数类型（而非 BookContext 本身），
 * 避免与 aiChatService（BookContext 定义处）成环。
 *
 * 跨主题连续时间线（B 块）：会话键退化为全局唯一常量。历史口径按 project:/book: 分片，
 * 换一本书/换一个主题就整体换掉一份历史与一份记忆——助手成了全局浮层单例之后，这条
 * 分片线在产品上讲不通（用户眼里只有「一个助手」，切主题不该失忆）。改造后所有历史与
 * agent 记忆挂在同一条时间线上，环境切换只留一条分隔线（见 chatUtils.envDividerBefore），
 * 存量数据由迁移 v68 归并。
 *
 * 多 Session（上下文架构 阶段 3）：会话键不再是全局唯一常量，而是「用户当前选中的
 * Session」——单条时间线聊久了上下文装不下，用户只能删历史；换一个 Session 继续聊、
 * 旧 Session 随时可回，才是出路。键仍不由浏览环境派生（切主题不换会话，这条不变），
 * 唯一来源是 agentV2/session/activeSession 里的当前选中值；v68 收敛出来的 'global:main'
 * 成为默认 Session（DEFAULT_SESSION_ID），历史一条不丢。
 */

import { activeSessionId } from './agentV2/session/activeSession';

/**
 * 默认 Session 的键。定义在 agentV2/session/activeSession（那里才是 Session 层），
 * 这里原样转出：两层共用同一份会话键这条规矩，读的人应该只认本文件这一个入口。
 */
export { DEFAULT_SESSION_ID } from './agentV2/session/activeSession';

/** 当前会话键 = 当前选中的 Session id（sessionId 即 agent_conversations.id） */
export function activeConversationKey(): string {
  return activeSessionId();
}
