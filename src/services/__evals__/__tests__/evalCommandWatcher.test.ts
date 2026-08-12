import { describe, expect, it } from 'vitest';
import { branchGateDecision, isKnownCommandAction } from '../evalCommandWatcher';

type GitState = NonNullable<Parameters<typeof branchGateDecision>[0]>;

function git(overrides: Partial<GitState> = {}): GitState {
  return {
    isPreview: true,
    headSha: 'abcdef1234567890',
    currentBranch: 'main',
    dirty: false,
    branches: [],
    ...overrides,
  };
}

function ack(state: 'received' | 'switching' | 'running' | 'done' | 'error', id = 'cmd-1') {
  return { id, state, updatedAt: new Date().toISOString() };
}

describe('isKnownCommandAction', () => {
  it('认得全部在用的 action', () => {
    for (const action of [
      'start', 'stop', 'export-questions',
    ]) {
      expect(isKnownCommandAction(action)).toBe(true);
    }
  });

  it('认不出已下线或拼错的 action——否则会落到跑批分支真去跑一整批评测', () => {
    // 2026-08-09 真实案例：旧平台页面发来这条已下线的指令。
    expect(isKnownCommandAction('research-prompt-sessions')).toBe(false);
    expect(isKnownCommandAction('prompt-test')).toBe(false);
    expect(isKnownCommandAction('research-prompt-test')).toBe(false);
    expect(isKnownCommandAction('')).toBe(false);
    expect(isKnownCommandAction('Start')).toBe(false);
  });
});

describe('branchGateDecision', () => {
  it('分支已就位时放行', () => {
    expect(branchGateDecision(git(), null, 'cmd-1', 'main')).toEqual({ kind: 'ready' });
  });

  it('分支不一致且在预览 worktree 时发起切换', () => {
    expect(branchGateDecision(git(), null, 'cmd-1', 'feat-x')).toEqual({ kind: 'switch' });
  });

  it('本指令已在切换途中时等待，不重复发起', () => {
    expect(branchGateDecision(git(), ack('switching'), 'cmd-1', 'feat-x')).toEqual({ kind: 'wait' });
    // 别人的 switching ack 不算数——那是上一条指令留下的。
    expect(branchGateDecision(git(), ack('switching', 'cmd-0'), 'cmd-1', 'feat-x')).toEqual({ kind: 'switch' });
  });

  it('非预览 worktree 无法自动切分支', () => {
    const gate = branchGateDecision(git({ isPreview: false }), null, 'cmd-1', 'feat-x');
    expect(gate.kind).toBe('error');
    expect(gate.kind === 'error' && gate.message).toContain('非预览 worktree');
  });

  it('detached HEAD 的错误提示回落到 sha', () => {
    const gate = branchGateDecision(git({ isPreview: false, currentBranch: null }), null, 'cmd-1', 'feat-x');
    expect(gate.kind === 'error' && gate.message).toContain('abcdef1');
  });

  it('取不到 git 状态时报错而不是盲目执行', () => {
    const gate = branchGateDecision(null, null, 'cmd-1', 'feat-x');
    expect(gate.kind).toBe('error');
    expect(gate.kind === 'error' && gate.message).toContain('无法校验分支');
  });
});
