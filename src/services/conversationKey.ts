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
 */

/** 全局唯一会话键：ai_conversations 与 agent_* 两层共用 */
export const GLOBAL_CONVERSATION_KEY = 'global:main';

/**
 * 恒返回全局会话键。参数保留（bookId / scope 仍是各调用点的天然入参），以免六个消费点
 * 为「键不再依赖上下文」这一件事各改一遍签名；上下文本身改由消息的 env 字段留痕。
 */
export function conversationKeyFor(_ctx: { bookId: string; scope?: { projectId: string } }): string {
  return GLOBAL_CONVERSATION_KEY;
}
