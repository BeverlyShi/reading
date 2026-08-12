/**
 * assistantScope.ts — 给已落库的 assistant 消息盖上本轮冻结范围（§4.2）
 *
 * 从 appEntry.ts 抽出来共用：正常交付路径（sendMessageV2）与断点恢复路径（appResume）落的
 * 都是 assistant 消息，两边都得盖同一份章。复制第二份实现必然漂移——P0-2 当初就只修了
 * appEntry 那一条路，恢复出来的答案与旧结论照旧落进全局桶、跨主题注入。
 */

import type { FrozenTask, MemoryScope } from './protocol';
import { loadMessageScopes, setMessageScope } from './persistence/conversationStore';

/**
 * 把本轮冻结范围盖到已落库的 assistant 消息上，并回吐这份范围供可信旧答案继承。
 *
 * 范围由 agentAnswerActor 在 Agent Loop 之前解析一次、写在**提问消息**上（recordMessageScope），
 * 这里原样读回来——读的就是同一份冻结值，绝不重新解析（同一轮解析两次会得出两个范围，
 * 摘要盖章此后说不清哪个才是本轮的），也不为此新开表或新开一条运行态通道。
 *
 * 非盖不可的理由：摘要里大量条目的来源是 assistant 消息（priorAnswer 的 messageRef 就是它），
 * assistant 消息不带 scope 时这些条目按 sourceMessageId 回查一无所获 → 落进会话全局桶 →
 * 可信旧答案每轮跨主题注入，priorAnswers 这一整类的范围投影等于没做。
 *
 * 失败只 warn（同 touchSession 口径）：范围留痕丢了最坏是那几条摘要每轮都注入（啰嗦），
 * 而让一次 UPDATE 失败把已经答完的一轮变成失败，是实打实的功能损失。
 */
export async function stampAssistantScope(
  task: FrozenTask,
  assistantMessageId: string,
): Promise<MemoryScope | undefined> {
  const userMessageId = task.request.userMessageId;
  if (!userMessageId) return undefined;
  const scopes = await loadMessageScopes(task.request.conversationId, [userMessageId]);
  const scope = scopes.get(userMessageId);
  if (!scope) return undefined;
  await setMessageScope(task.request.conversationId, assistantMessageId, scope).catch((error: unknown) => {
    console.warn('[agentV2] assistant 消息范围盖章失败（不影响本轮交付）', error);
  });
  return scope;
}
