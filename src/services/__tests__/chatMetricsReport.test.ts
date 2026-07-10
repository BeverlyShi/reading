/**
 * chatMetricsReport.test.ts — BEV-326 S8 分轮报表聚合逻辑测试
 *
 * MetricsCollector 从 scripts/chat-metrics-report.mjs 导入（CLI 有 import.meta 守卫，
 * 被 import 时只导出类不执行 main）。
 */

import { describe, it, expect } from 'vitest';
// @ts-expect-error mjs 无类型声明，聚合逻辑纯 JS
import { MetricsCollector } from '../../../scripts/chat-metrics-report.mjs';

function feed(collector: any, records: any[]) {
  for (const r of records) collector.addRecord(r);
}

describe('MetricsCollector', () => {
  it('turn_start 带 turnType 才计入总轮次；无 turnType 的旧记录被跳过', () => {
    const c = new MetricsCollector();
    feed(c, [
      { kind: 'turn_start', turnType: 'first' },
      { kind: 'turn_start', turnType: 'followup' },
      { kind: 'turn_start' }, // 旧记录无 turnType，跳过
    ]);
    expect(c.metrics.first.totalTurns).toBe(1);
    expect(c.metrics.followup.totalTurns).toBe(1);
  });

  it('校验失败率：(partial+unsupported)/总数，按 turnType 分桶', () => {
    const c = new MetricsCollector();
    feed(c, [
      { kind: 'verify', turnType: 'first', verifySupported: 8, verifyPartial: 1, verifyUnsupported: 1 },
      { kind: 'verify', turnType: 'followup', verifySupported: 2, verifyPartial: 1, verifyUnsupported: 1 },
    ]);
    const m = c.computeMetrics();
    expect(m.first.verifyFailureRate).toBe('20.0');   // 2/10
    expect(m.followup.verifyFailureRate).toBe('50.0'); // 2/4
  });

  it('claim 删除率：Σdeleted/Σtotal', () => {
    const c = new MetricsCollector();
    feed(c, [
      { kind: 'answer_summary', turnType: 'first', answerTotalClaims: 10, answerDeletedClaims: 1 },
      { kind: 'answer_summary', turnType: 'first', answerTotalClaims: 10, answerDeletedClaims: 3 },
    ]);
    const m = c.computeMetrics();
    expect(m.first.claimDeleteRate).toBe('20.0'); // 4/20
  });

  it('账本复用率：直答放行中 validECount>0 的占比；闸门打回计入打回率', () => {
    const c = new MetricsCollector();
    feed(c, [
      { kind: 'turn_start', turnType: 'first' },
      { kind: 'turn_start', turnType: 'first' },
      { kind: 'gate', turnType: 'first', gateWhere: 'direct', gateWouldIntercept: false, gateValidECount: 2 },
      { kind: 'gate', turnType: 'first', gateWhere: 'direct', gateWouldIntercept: false, gateValidECount: 0 },
      { kind: 'gate', turnType: 'first', gateWhere: 'direct', gateWouldIntercept: true, gateValidECount: 0 },
      { kind: 'exit_bounce', turnType: 'first' },
    ]);
    const m = c.computeMetrics();
    expect(m.first.ledgerReuseRate).toBe('50.0');   // 放行 2 次，其中 1 次有 E 背书
    expect(m.first.bounceRate).toBe('100.0');       // (1 拦截 + 1 退出打回) / 2 轮
  });

  it('空数据各指标为 N/A，不除零崩溃', () => {
    const c = new MetricsCollector();
    const m = c.computeMetrics();
    expect(m.first.verifyFailureRate).toBe('N/A');
    expect(m.first.claimDeleteRate).toBe('N/A');
  });
});
