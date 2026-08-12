/**
 * sessionUiHelpers.ts — 多 Session 列表的纯展示逻辑（标题派生 / 相对时间 / 分组 / 流式归属）
 *
 * 单独成文件是为了可测：这些规则决定用户在历史里能不能认出自己那段讨论，
 * 出错时的表现（标题成空串、全部会话挤进「更早」）在组件里很难被发现。
 */

import type { AgentSessionMeta } from '@/services/agentV2/persistence/sessionStore';

/** 标题最长字数，超出截断加省略号（与交互 demo 的 createTitle 同口径） */
const TITLE_MAX = 18;
/** 首问为空 / 全是标点时的兜底标题 */
const FALLBACK_TITLE = '新对话';

/**
 * 从首条提问派生会话标题：去掉问号句号感叹号与换行、压掉连续空白，超长截断。
 * 只在「临时会话的第一条消息」发送时用一次，之后标题归用户（重命名）管。
 */
export function deriveSessionTitle(text: string, max = TITLE_MAX): string {
  const compact = text.replace(/[？?。！!\n]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!compact) return FALLBACK_TITLE;
  return compact.length > max ? `${compact.slice(0, max)}…` : compact;
}

/** 当天零点（毫秒）——分组按自然日算，不按 24 小时滑窗，才与用户说的「今天」一致 */
function startOfDay(ts: number): number {
  const d = new Date(ts);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** 相隔几个自然日；未来时间（本机时钟回拨）一律按 0 天算，不显示「-1 天前」 */
function dayDistance(ts: number, now: number): number {
  return Math.max(0, Math.round((startOfDay(now) - startOfDay(ts)) / 86_400_000));
}

/**
 * 会话行右侧的相对时间：一小时内给「刚刚 / N 分钟前」，当天给时分，
 * 再往前给「昨天 / N 天前」，超过一周给月日。now 可注入，便于测试。
 */
export function relativeTime(iso: string, now = Date.now()): string {
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return '';
  const diff = now - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  const days = dayDistance(ts, now);
  if (days === 0) {
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  if (days === 1) return '昨天';
  if (days < 7) return `${days} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export type SessionGroupKey = 'today' | 'week' | 'earlier';

export interface SessionGroup {
  key: SessionGroupKey;
  label: string;
  sessions: AgentSessionMeta[];
}

const GROUP_LABELS: Array<[SessionGroupKey, string]> = [
  ['today', '今天'],
  ['week', '过去 7 天'],
  ['earlier', '更早'],
];

/**
 * 按最近活跃时间分「今天 / 过去 7 天 / 更早」三组，空组不返回（不渲染只有标题的空段）。
 * 组内顺序原样保留——listSessions 已按 lastActiveAt 倒序，这里不再二次排序。
 */
export function groupSessions(sessions: AgentSessionMeta[], now = Date.now()): SessionGroup[] {
  const buckets: Record<SessionGroupKey, AgentSessionMeta[]> = { today: [], week: [], earlier: [] };
  for (const s of sessions) {
    const ts = new Date(s.lastActiveAt).getTime();
    // 时间坏掉（NULL 兜底也没兜住）的行不该消失，归到「更早」里仍能被找到
    const days = Number.isFinite(ts) ? dayDistance(ts, now) : Infinity;
    buckets[days === 0 ? 'today' : days < 7 ? 'week' : 'earlier'].push(s);
  }
  return GROUP_LABELS
    .filter(([key]) => buckets[key].length > 0)
    .map(([key, label]) => ({ key, label, sessions: buckets[key] }));
}

/**
 * 流式更新是否该落到当前视图（§3.4 守卫）：一轮问答的 token / 归因 / 完成态永远属于
 * 发起它的会话，人切走之后再灌进来就是「B 会话里冒出 A 的回答」。
 * owner 为空 = 当前没有登记归属的轮次（如刚挂载），照常放行。
 */
export function shouldApplyStreamUpdate(owner: string | null, active: string): boolean {
  return !owner || owner === active;
}
