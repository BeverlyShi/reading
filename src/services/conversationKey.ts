/**
 * conversationKey.ts — 统一会话键派生（BEV-368 统一研究会话）
 *
 * ChatPanel 历史层（ai_conversations/chat_evidence*）与 agentV2 记忆层（agent_*）
 * 共用同一份会话键，禁止各自拼键。用结构化参数类型（而非 BookContext 本身），
 * 避免与 aiChatService（BookContext 定义处）成环。
 */
export function conversationKeyFor(ctx: { bookId: string; scope?: { projectId: string } }): string {
  return ctx.scope ? `project:${ctx.scope.projectId}` : `book:${ctx.bookId}`;
}
