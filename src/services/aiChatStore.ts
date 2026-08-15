/**
 * aiChatStore.ts — 对话历史的 SQLite 持久化（从 aiChatService 拆出，BEV-112/BEV-155）。
 * 「记忆」= ai_conversations 表：loadHistory 每轮回灌给模型、saveMessage 落库、
 * clearConversation 清空。纯 IO，无 Agent 逻辑。类型从 aiChatService 取（type-only，无运行时环）。
 *
 * BEV-368：键从 book_id 换成会话键 conversationKey，由 conversationKeyFor() 唯一派生，
 * 本模块只管按键存取，不关心键的构成（B 块起该键恒为 'global:main'）。
 */

import { getDb } from './db';
import { isTauri } from './env';
import { clearLedger } from './aiChatLedgerStore';
import type { AIChatMessage, Citation } from './aiChatService';
import type { ImportedBookCard, OutlineChangeCard } from './agentV2/protocol';

/**
 * 每次携带最近 N 轮（user+assistant 各算 1 条）；loadHistory 默认取 N*2 条。
 * B 块：会话合成一条全局时间线后首屏 20 条只够两三个话题，放宽到 30 轮（60 条），
 * 再往前由 loadHistoryBefore 游标翻页。
 */
export const HISTORY_ROUNDS = 30;

/** BEV-155：宽松解析 citations 列（损坏/旧行 NULL → undefined，不影响历史加载） */
function parseCitationsColumn(raw: string | null): Citation[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? (parsed as Citation[]) : undefined;
  } catch {
    return undefined;
  }
}

/** 同一口径解析 imported_books 列：坏值/旧行 NULL → undefined，不影响历史加载 */
function parseImportedBooksColumn(raw: string | null): ImportedBookCard[] | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? (parsed as ImportedBookCard[]) : undefined;
  } catch {
    return undefined;
  }
}

/** 同一口径解析 outline_change 列：坏值/旧行 NULL → undefined（单个对象，不是数组）。 */
function parseOutlineChangeColumn(raw: string | null): OutlineChangeCard | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as OutlineChangeCard)
      : undefined;
  } catch {
    return undefined;
  }
}

interface HistoryRow {
  id: string;
  role: string;
  content: string;
  citations: string | null;
  imported_books: string | null;
  outline_change: string | null;
  created_at: number;
  env: string | null;
}

function toMessage(r: HistoryRow): AIChatMessage {
  return {
    id: r.id,
    role: r.role as 'user' | 'assistant',
    content: r.content,
    citations: parseCitationsColumn(r.citations),
    importedBooks: parseImportedBooksColumn(r.imported_books),
    outlineChange: parseOutlineChangeColumn(r.outline_change),
    createdAt: r.created_at,
    ...(r.env ? { env: r.env } : {}),
  };
}

export async function loadHistory(conversationKey: string, limit = HISTORY_ROUNDS * 2): Promise<AIChatMessage[]> {
  if (!isTauri()) return [];
  try {
    const db = await getDb();
    const rows = await db.select<HistoryRow[]>(
      `SELECT id, role, content, citations, imported_books, outline_change, created_at, env
         FROM ai_conversations
        WHERE conversation_id = ?
        ORDER BY created_at DESC
        LIMIT ?`,
      [conversationKey, limit],
    );
    return rows.reverse().map(toMessage);
  } catch (e) {
    console.warn('[aiChat] 读取历史失败:', e);
    return [];
  }
}

/**
 * B 块「加载更早」：以最早一条已上屏消息的 created_at 为游标往前翻一页（升序返回）。
 * 同毫秒写入的多条消息按 created_at 严格小于筛选会整批漏掉，但那只发生在同一轮问答内部
 * （user/assistant 相邻两条），首屏窗口不会正好卡在中间，翻页多退一步即可，不为此引入 rowid 游标。
 */
export async function loadHistoryBefore(
  conversationKey: string,
  beforeCreatedAt: number,
  limit = HISTORY_ROUNDS * 2,
): Promise<AIChatMessage[]> {
  if (!isTauri()) return [];
  try {
    const db = await getDb();
    const rows = await db.select<HistoryRow[]>(
      `SELECT id, role, content, citations, imported_books, outline_change, created_at, env
         FROM ai_conversations
        WHERE conversation_id = ? AND created_at < ?
        ORDER BY created_at DESC
        LIMIT ?`,
      [conversationKey, beforeCreatedAt, limit],
    );
    return rows.reverse().map(toMessage);
  } catch (e) {
    console.warn('[aiChat] 读取更早历史失败:', e);
    return [];
  }
}

export async function saveMessage(
  conversationKey: string,
  role: 'user' | 'assistant',
  content: string,
  id: string = crypto.randomUUID(),
  citations?: Citation[],
  env?: string,
  /** 本轮导入落地的书卡片（v73）。写操作必须留痕：卡片只活在内存里，刷新一次就成了无头账 */
  importedBooks?: ImportedBookCard[],
  /** 本轮 Agent 的大纲变更结果卡（v79）。同上，且它还挂着撤销/确认入口 */
  outlineChange?: OutlineChangeCard,
): Promise<void> {
  if (!isTauri()) return;
  try {
    const db = await getDb();
    const citationsJson = citations && citations.length > 0 ? JSON.stringify(citations) : null;
    const importedJson = importedBooks && importedBooks.length > 0 ? JSON.stringify(importedBooks) : null;
    const outlineChangeJson = outlineChange ? JSON.stringify(outlineChange) : null;
    // 按 id upsert：撞 id 时只覆盖内容与引用、保留 created_at（消息顺序不变）——
    // 支撑「重新回答」就地覆盖旧回答与「停止生成」的半截落库；对现有新 id 调用幂等无害。
    // env 刻意不进 SET 子句：重答复用同一对 user/assistant id，而重答那一路不带 env，
    // 一旦覆盖就会把用户当初发问的环境抹成空，分隔线随之消失。
    // imported_books 用 COALESCE 合并而不是直接覆盖：重答重跑的是「答案」，不是已经发生的
    // 写操作——那一路不带卡片，直接覆盖就等于把书架里真实存在的书从历史里抹掉。
    // outline_change 同理：大纲已经改了（或有一份待确认方案还等着），覆盖掉就等于把撤销入口弄丢。
    await db.execute(
      `INSERT INTO ai_conversations (id, conversation_id, role, content, citations, imported_books, outline_change, created_at, env)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         content = excluded.content,
         citations = excluded.citations,
         imported_books = COALESCE(excluded.imported_books, ai_conversations.imported_books),
         outline_change = COALESCE(excluded.outline_change, ai_conversations.outline_change)`,
      [id, conversationKey, role, content, citationsJson, importedJson, outlineChangeJson, Date.now(), env ?? null],
    );
  } catch (e) {
    console.warn('[aiChat] 写入消息失败:', e);
  }
}

/**
 * BEV-141：删除本次对话记录与记忆。
 * 「记忆」即 ai_conversations 里的对话历史（loadHistory 每轮回灌给模型），
 * 删表即同时清空显示与记忆。仅清对话，画布提炼内容（canvas_*）不受影响。
 * BEV-324 S6-①：同时清空会话账本（证据、冲突），会话终结。
 * 本函数只管 V1 表；agent 侧记忆（agent_messages + 滚动摘要）由 useChatPanel 经
 * deleteAgentConversation 一并删除（A2 删除口径统一）。
 * 失败时抛出，让调用方据此决定是否清空 UI。
 */
export async function clearConversation(conversationKey: string): Promise<void> {
  if (!isTauri()) return;
  const db = await getDb();
  await db.execute('DELETE FROM ai_conversations WHERE conversation_id = ?', [conversationKey]);
  await clearLedger(conversationKey);  // BEV-324 S6-①：同步清空会话账本
}
