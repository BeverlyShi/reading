/**
 * agentSessionUiStore.test.ts — 多 Session 面板的界面状态迁移
 * （临时会话 → 首发落库、未读置入/清除、运行态生命周期、草稿与删除清理）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useAgentSessionUiStore } from '../agentSessionUiStore';
import { listSessions, type AgentSessionMeta } from '@/services/agentV2/persistence/sessionStore';

vi.mock('@/services/agentV2/persistence/sessionStore', () => ({
  listSessions: vi.fn(async () => [] as AgentSessionMeta[]),
}));

function meta(id: string): AgentSessionMeta {
  return { id, title: `会话 ${id}`, createdAt: '2026-08-13T00:00:00.000Z', lastActiveAt: '2026-08-13T00:00:00.000Z' };
}

const s = () => useAgentSessionUiStore.getState();

beforeEach(() => {
  vi.mocked(listSessions).mockResolvedValue([]);
  useAgentSessionUiStore.setState({
    sessions: [], tempSessionId: null, runningSessionId: null, unread: new Set(), drafts: {},
  });
});

describe('agentSessionUiStore', () => {
  it('refreshSessions 写缓存并把新列表交回调用方（删完当前会话要拿它定落点）', async () => {
    vi.mocked(listSessions).mockResolvedValue([meta('a'), meta('b')]);
    const returned = await s().refreshSessions();
    expect(returned.map(x => x.id)).toEqual(['a', 'b']);
    expect(s().sessions.map(x => x.id)).toEqual(['a', 'b']);
  });

  it('DB 不可用（listSessions 返回 []）时缓存清空，不报错', async () => {
    useAgentSessionUiStore.setState({ sessions: [meta('a')] });
    await s().refreshSessions();
    expect(s().sessions).toEqual([]);
  });

  it('临时会话：建立时只拿到一个本地 id，首发落库后临时态清掉', async () => {
    const id = s().beginTempSession();
    expect(id).toMatch(/^session_\d+_[a-z0-9]+$/);
    expect(s().tempSessionId).toBe(id);
    // 两次新建不撞 id
    expect(s().beginTempSession()).not.toBe(id);

    // 首条消息发出去 → createSession 落库 → 临时态结束、列表里出现它
    const savedId = s().tempSessionId!;
    vi.mocked(listSessions).mockResolvedValue([meta(savedId)]);
    s().clearTempSession();
    await s().refreshSessions();
    expect(s().tempSessionId).toBeNull();
    expect(s().sessions.map(x => x.id)).toEqual([savedId]);
  });

  it('未读：后台完成置入、回去看时清除，同值不产生新状态', () => {
    s().markUnread('a');
    expect(s().unread.has('a')).toBe(true);
    const before = useAgentSessionUiStore.getState();
    s().markUnread('a');
    expect(useAgentSessionUiStore.getState()).toBe(before);

    s().clearUnread('a');
    expect(s().unread.has('a')).toBe(false);
    const after = useAgentSessionUiStore.getState();
    s().clearUnread('a');
    expect(useAgentSessionUiStore.getState()).toBe(after);
  });

  it('运行态：一轮开始记发起会话，了结后清空；同值不产生新状态', () => {
    s().setRunningSession('a');
    expect(s().runningSessionId).toBe('a');
    const before = useAgentSessionUiStore.getState();
    s().setRunningSession('a');
    expect(useAgentSessionUiStore.getState()).toBe(before);
    s().setRunningSession(null);
    expect(s().runningSessionId).toBeNull();
  });

  it('草稿按会话各记一份，互不串味', () => {
    s().setDraft('a', '写到一半的问题');
    s().setDraft('b', '另一个会话的半句');
    expect(s().drafts).toEqual({ a: '写到一半的问题', b: '另一个会话的半句' });
    const before = useAgentSessionUiStore.getState();
    s().setDraft('a', '写到一半的问题');
    expect(useAgentSessionUiStore.getState()).toBe(before);
  });

  it('dropSession：删掉的会话连未读、草稿、临时态与运行态一起清干净', () => {
    useAgentSessionUiStore.setState({ sessions: [meta('a'), meta('b')] });
    s().markUnread('a');
    s().setDraft('a', '残留草稿');
    s().setRunningSession('a');
    useAgentSessionUiStore.setState({ tempSessionId: 'a' });

    s().dropSession('a');
    expect(s().sessions.map(x => x.id)).toEqual(['b']);
    expect(s().unread.has('a')).toBe(false);
    expect('a' in s().drafts).toBe(false);
    expect(s().tempSessionId).toBeNull();
    expect(s().runningSessionId).toBeNull();
  });

  it('dropSession 删别的会话时，当前的运行态与草稿一律不动', () => {
    useAgentSessionUiStore.setState({ sessions: [meta('a'), meta('b')] });
    s().setDraft('b', '当前会话的草稿');
    s().setRunningSession('b');
    s().dropSession('a');
    expect(s().drafts.b).toBe('当前会话的草稿');
    expect(s().runningSessionId).toBe('b');
  });
});
