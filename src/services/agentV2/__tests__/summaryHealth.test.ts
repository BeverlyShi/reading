/**
 * summaryHealth.test.ts — 滚动摘要降级信号（P1-4）
 *
 * 只测内存 store 本体：计数/清零/透明规则、多会话隔离、订阅退订、快照引用稳定。
 * 与 triggerSummaryMaintenance 的接线验证见 summaryMaintenance.test.ts 的 onFailure 用例。
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SUMMARY_DEGRADE_THRESHOLD,
  __resetSummaryHealthForTest,
  getSummaryHealth,
  recordSummaryFailureDetail,
  recordSummaryMaintenanceResult,
  subscribeSummaryHealth,
} from '../summary/summaryHealth';

afterEach(() => {
  __resetSummaryHealthForTest();
});

describe('summaryHealth', () => {
  it('连续 3 次 failed 才达标降级；2 次不达标', () => {
    expect(SUMMARY_DEGRADE_THRESHOLD).toBe(3);

    recordSummaryMaintenanceResult('c1', 'failed');
    recordSummaryMaintenanceResult('c1', 'failed');
    expect(getSummaryHealth('c1')).toMatchObject({ degraded: false, consecutiveFailures: 2 });

    recordSummaryMaintenanceResult('c1', 'failed');
    expect(getSummaryHealth('c1')).toMatchObject({ degraded: true, consecutiveFailures: 3 });
  });

  it('updated / rebuilt 清零并解除降级', () => {
    recordSummaryMaintenanceResult('c1', 'failed');
    recordSummaryMaintenanceResult('c1', 'failed');
    recordSummaryMaintenanceResult('c1', 'failed');
    expect(getSummaryHealth('c1').degraded).toBe(true);

    recordSummaryMaintenanceResult('c1', 'updated');
    expect(getSummaryHealth('c1')).toMatchObject({ degraded: false, consecutiveFailures: 0 });

    recordSummaryMaintenanceResult('c1', 'failed');
    recordSummaryMaintenanceResult('c1', 'failed');
    recordSummaryMaintenanceResult('c1', 'failed');
    expect(getSummaryHealth('c1').degraded).toBe(true);
    recordSummaryMaintenanceResult('c1', 'rebuilt');
    expect(getSummaryHealth('c1')).toMatchObject({ degraded: false, consecutiveFailures: 0 });
  });

  it('skipped 不改变计数（failed×2 → skipped → failed → 达标 3 次）', () => {
    recordSummaryMaintenanceResult('c1', 'failed');
    recordSummaryMaintenanceResult('c1', 'failed');
    recordSummaryMaintenanceResult('c1', 'skipped');
    expect(getSummaryHealth('c1')).toMatchObject({ degraded: false, consecutiveFailures: 2 });

    recordSummaryMaintenanceResult('c1', 'failed');
    expect(getSummaryHealth('c1')).toMatchObject({ degraded: true, consecutiveFailures: 3 });
  });

  it('多会话隔离：A 降级不影响 B', () => {
    recordSummaryMaintenanceResult('a', 'failed');
    recordSummaryMaintenanceResult('a', 'failed');
    recordSummaryMaintenanceResult('a', 'failed');
    expect(getSummaryHealth('a').degraded).toBe(true);
    expect(getSummaryHealth('b')).toMatchObject({ degraded: false, consecutiveFailures: 0 });
  });

  it('subscribeSummaryHealth：计数变化时收到通知，退订后不再收到', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeSummaryHealth(listener);

    recordSummaryMaintenanceResult('c1', 'failed');
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
    recordSummaryMaintenanceResult('c1', 'failed');
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('recordSummaryFailureDetail 写入 lastError 且不参与计数', () => {
    recordSummaryFailureDetail('c1', new Error('model down'));
    const health = getSummaryHealth('c1');
    expect(health.consecutiveFailures).toBe(0);
    expect(health.degraded).toBe(false);
    expect(health.lastError).toContain('model down');
  });

  it('快照引用稳定：状态未变时 getSummaryHealth 返回同一对象', () => {
    recordSummaryMaintenanceResult('c1', 'failed');
    const snap1 = getSummaryHealth('c1');
    const snap2 = getSummaryHealth('c1');
    expect(snap1).toBe(snap2);

    recordSummaryMaintenanceResult('c1', 'failed');
    const snap3 = getSummaryHealth('c1');
    expect(snap3).not.toBe(snap1);
  });
});
