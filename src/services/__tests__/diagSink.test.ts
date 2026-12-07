// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn((..._args: unknown[]) => Promise.resolve(0));
vi.mock('@/platform', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
const desktop = vi.fn(() => true);
vi.mock('../env', () => ({ isDesktop: () => desktop() }));

import { diagRecord, flushDiag, resetDiagSink, setDiagView } from '../diagSink';

beforeEach(() => {
  resetDiagSink();
  invoke.mockClear();
  desktop.mockReturnValue(true);
});
afterEach(() => resetDiagSink());

const sent = () => invoke.mock.calls.flatMap(c => (c[1] as { records: Record<string, unknown>[] }).records);

describe('diagSink', () => {
  it('攒批送给 diag_log，带上当前页面类型', async () => {
    setDiagView({ page: 'tab', tab: 'home' });
    diagRecord({ kind: 'longtask', ms: 80 });
    setDiagView({ page: 'wiki' });
    diagRecord({ kind: 'error', message: 'boom' });
    await flushDiag();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0][0]).toBe('diag_log');
    expect(sent()).toMatchObject([
      { kind: 'longtask', ms: 80, view: 'tab:home' },
      { kind: 'error', message: 'boom', view: 'wiki' },
    ]);
  });

  it('每分钟超过上限的只计数，下一批补一条 dropped', async () => {
    for (let i = 0; i < 130; i++) diagRecord({ kind: 'longtask', ms: i });
    await flushDiag();
    const recs = sent();
    expect(recs.filter(r => r.kind === 'longtask')).toHaveLength(120);
    expect(recs[recs.length - 1]).toMatchObject({ kind: 'dropped', count: 10 });
  });

  it('不在桌面壳里什么都不送', async () => {
    desktop.mockReturnValue(false);
    diagRecord({ kind: 'error', message: 'x' });
    await flushDiag();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('主进程不认 diag_log 时停送，不反复报错', async () => {
    invoke.mockRejectedValueOnce(new Error('unknown command'));
    diagRecord({ kind: 'error', message: 'a' });
    await flushDiag();
    diagRecord({ kind: 'error', message: 'b' });
    await flushDiag();
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
