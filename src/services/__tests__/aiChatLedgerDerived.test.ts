import { describe, it, expect, beforeEach } from 'vitest';
import {
  newLedger,
  deriveSufficiency,
  parseRegisterSubmission,
  type LedgerState,
} from '../aiChatLedger';

describe('aiChatLedger 派生函数和解析', () => {
  let ledger: LedgerState;

  beforeEach(() => {
    ledger = newLedger();
  });

  it('deriveSufficiency: 清单缺失时判定', () => {
    let suf = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    expect(suf.level).toBe('none');
    expect(suf.gaps).toContain('子问题清单缺失');

    ledger.evidence.push({
      id: 1,
      quote: 'test',
      source: 'book',
      sourceIndex: 0,
      chunkId: 'chunk-001',
      cfiStart: 'start',
      cfiEnd: 'end',
      supports: [],
    });
    suf = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    expect(suf.level).toBe('partial');
  });

  it('deriveSufficiency: 全 no_coverage 时判定为 none', () => {
    ledger.questions = [
      { id: 'Q1', text: '问题1', status: 'no_coverage' },
      { id: 'Q2', text: '问题2', status: 'no_coverage' },
    ];
    const suf = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    expect(suf.level).toBe('none');
    expect(suf.gaps).toContain('全部子问题书中无覆盖');
  });

  it('deriveSufficiency: 软终止且全闭合时判定为 sufficient', () => {
    ledger.questions = [
      { id: 'Q1', text: '问题1', status: 'supported' },
      { id: 'Q2', text: '问题2', status: 'supported' },
    ];
    const suf = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    expect(suf.level).toBe('sufficient');
    expect(suf.gaps).toHaveLength(0);
  });

  it('deriveSufficiency: 硬终止时恒为 partial', () => {
    ledger.questions = [
      { id: 'Q1', text: '问题1', status: 'supported' },
      { id: 'Q2', text: '问题2', status: 'supported' },
    ];
    const suf = deriveSufficiency(ledger, { hardExit: true, weakNoContent: false });
    expect(suf.level).toBe('partial');
    expect(suf.gaps).toHaveLength(0);
  });

  it('deriveSufficiency: weakNoContent=true 时优先级最高返回 none', () => {
    ledger.questions = [
      { id: 'Q1', text: '问题1', status: 'supported' },
    ];
    const suf = deriveSufficiency(ledger, { hardExit: false, weakNoContent: true });
    expect(suf.level).toBe('none');
    expect(suf.gaps).toContain('连续弱命中，书中无相关内容');
  });

  it('deriveSufficiency: 有 open/partial 时判定为 partial', () => {
    ledger.questions = [
      { id: 'Q1', text: '问题1', status: 'supported' },
      { id: 'Q2', text: '未检索问题', status: 'open' },
      { id: 'Q3', text: '部分支撑的问题', status: 'partial', missing: '缺少实验数据' },
    ];
    const suf = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    expect(suf.level).toBe('partial');
    expect(suf.gaps).toContain('未检索问题');
    expect(suf.gaps.some(g => g.includes('部分支撑的问题'))).toBe(true);
  });

  it('parseRegisterSubmission 正常解析', () => {
    const json = JSON.stringify({
      new_evidence: [{ source_para: 0, quote: 'test', supports: ['Q1'] }],
      questions: [{ id: 'Q1', text: 'test q', status: 'open' }],
      conflicts: [],
    });
    const result = parseRegisterSubmission(json);
    expect(result).not.toBeNull();
    expect(result!.newEvidence).toHaveLength(1);
    expect(result!.questions).toHaveLength(1);
  });

  it('parseRegisterSubmission 容错处理', () => {
    expect(parseRegisterSubmission('invalid json')).toBeNull();
    expect(parseRegisterSubmission('null')).toBeNull();
    expect(parseRegisterSubmission('{}')).not.toBeNull();
  });
});
