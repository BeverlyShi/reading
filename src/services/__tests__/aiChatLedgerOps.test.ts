import { describe, it, expect, beforeEach } from 'vitest';
import {
  defineRegisterTool,
  renderLedgerForResearch,
  renderRegisterDigest,
  renderLedgerForAnswer,
  applyRegisterSubmission,
  deriveSufficiency,
} from '../aiChatLedgerOps';
import { newLedger } from '../aiChatLedger';
import type { LedgerState, RegisterSubmission, CitationCandidate } from '../aiChatLedger';

const mockSources: CitationCandidate[] = [
  {
    index: 0,
    chunkId: 'chunk-001',
    text: '人工智能是当今科技发展的重要方向。AI 技术应用广泛，包括自然语言处理、计算机视觉等。',
    cfiStart: '/2/4[c01]!4[p01],0:0',
    cfiEnd: '/2/4[c01]!4[p01],1:120',
    bookId: 'book-a',
    bookTitle: '科技前沿',
    chapterTitle: '第一章 AI 基础',
  },
  {
    index: 1,
    chunkId: 'chunk-002',
    text: '深度学习是机器学习的一个分支，通过神经网络处理大规模数据。深度神经网络含有多个隐层。',
    cfiStart: '/2/4[c01]!4[p02],0:0',
    cfiEnd: '/2/4[c01]!4[p02],1:80',
    bookId: 'book-a',
    bookTitle: '科技前沿',
    chapterTitle: '第二章 深度学习',
  },
  {
    index: 2,
    chunkId: 'chunk-003',
    text: '自然语言处理涵盖文本分类、机器翻译、问答系统等任务。NLP 模型的发展促进了智能助手的普及。',
    cfiStart: '/2/4[c01]!4[p03],0:0',
    cfiEnd: '/2/4[c01]!4[p03],1:90',
    bookId: 'book-b',
    bookTitle: '语言与机器',
  },
];

describe('aiChatLedgerOps 渲染和工具', () => {
  let ledger: LedgerState;

  beforeEach(() => {
    ledger = newLedger();
  });

  it('defineRegisterTool() 返回合法工具 schema', () => {
    const toolDef = defineRegisterTool();
    expect(toolDef).toHaveProperty('type', 'function');
    expect(toolDef).toHaveProperty('function');
    const fn = (toolDef as any).function;
    expect(fn.name).toBe('update_research_state');
    expect(fn.parameters.properties).toHaveProperty('new_evidence');
    expect(fn.parameters.properties).toHaveProperty('questions');
    expect(fn.parameters.properties).toHaveProperty('conflicts');
  });

  it('renderLedgerForResearch 包含关键要素', () => {
    const submission: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是当今科技发展的重要方向', supports: ['Q1'] },
      ],
      questions: [
        { id: 'Q1', text: 'AI 是什么', status: 'open' },
        { id: 'Q2', text: '深度学习是什么', status: 'open' },
      ],
      conflicts: [],
    };
    applyRegisterSubmission(ledger, submission, mockSources);
    const rendered = renderLedgerForResearch(ledger);
    expect(rendered).toContain('当前研究状态');
    expect(rendered).toContain('Q1');
    expect(rendered).toContain('AI 是什么');
    expect(rendered).toContain('E1');
    expect(rendered).toContain('科技前沿');
    expect(rendered).toContain('人工智能是当今科技发展的重要方向');
  });

  it('renderLedgerForResearch 处理空清单', () => {
    const rendered = renderLedgerForResearch(ledger);
    expect(rendered).toContain('当前研究状态');
    expect(rendered).toContain('待初始化');
    expect(rendered).toContain('暂无');
  });

  it('renderRegisterDigest 包含关键要素', () => {
    const submission: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是当今科技发展的重要方向', supports: ['Q1'] },
      ],
      questions: [{ id: 'Q1', text: 'AI', status: 'open' }],
      conflicts: [],
    };
    const result = applyRegisterSubmission(ledger, submission, mockSources);
    const rendered = renderRegisterDigest(result.accepted, result.duplicates, ledger);
    expect(rendered).toContain('登记结果');
    expect(rendered).toContain('E1');
    expect(rendered).toContain('科技前沿');
    expect(rendered).toContain('人工智能');
    expect(rendered).toContain('Q1');
  });

  it('renderRegisterDigest 处理无新证据', () => {
    const rendered = renderRegisterDigest([], [], ledger);
    expect(rendered).toContain('登记结果');
    expect(rendered).toContain('本轮无新证据');
  });

  it('renderRegisterDigest 统计重复', () => {
    const submission1: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是当今科技发展的重要方向', supports: ['Q1'] },
        { source_para: 1, quote: '深度学习是机器学习的一个分支', supports: ['Q1'] },
      ],
      questions: [{ id: 'Q1', text: 'AI', status: 'open' }],
      conflicts: [],
    };
    applyRegisterSubmission(ledger, submission1, mockSources);

    const submission2: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是当今科技发展的重要方向', supports: ['Q2'] },
      ],
      questions: [
        { id: 'Q1', text: 'AI', status: 'open' },
        { id: 'Q2', text: '重要', status: 'open' },
      ],
      conflicts: [],
    };
    const result2 = applyRegisterSubmission(ledger, submission2, mockSources);
    const rendered = renderRegisterDigest(result2.accepted, result2.duplicates, ledger);
    expect(rendered).toContain('[1 条重复]');
  });

  it('renderLedgerForAnswer 包含完整内容和冲突', () => {
    const submission: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是当今科技发展的重要方向', supports: ['Q1'] },
        { source_para: 1, quote: '深度学习是机器学习的一个分支', supports: ['Q1'] },
      ],
      questions: [{ id: 'Q1', text: 'AI 基础', status: 'supported' }],
      conflicts: [{ a: 1, b: 2, note: '不同的角度' }],
    };
    applyRegisterSubmission(ledger, submission, mockSources);
    const sufficiency = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    const rendered = renderLedgerForAnswer(ledger, sufficiency);
    expect(rendered).toContain('研究账本');
    expect(rendered).toContain('E1');
    expect(rendered).toContain('E2');
    expect(rendered).toContain('人工智能是当今科技发展的重要方向');
    expect(rendered).toContain('深度学习是机器学习的一个分支');
    expect(rendered).toContain('观点冲突');
    expect(rendered).toContain('E1 ↔ E2');
    expect(rendered).toContain('不同的角度');
    expect(rendered).toContain('充分性判定');
    expect(rendered).toContain('充分');
  });

  it('renderLedgerForAnswer 处理无证据', () => {
    ledger.questions = [{ id: 'Q1', text: 'test', status: 'open' }];
    const sufficiency = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    const rendered = renderLedgerForAnswer(ledger, sufficiency);
    expect(rendered).toContain('证据：无');
  });

  it('renderLedgerForAnswer 处理无冲突', () => {
    const submission: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是当今科技发展的重要方向', supports: ['Q1'] },
      ],
      questions: [{ id: 'Q1', text: 'AI', status: 'supported' }],
      conflicts: [],
    };
    applyRegisterSubmission(ledger, submission, mockSources);
    const sufficiency = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    const rendered = renderLedgerForAnswer(ledger, sufficiency);
    expect(rendered).toContain('研究账本');
    expect(rendered).not.toContain('观点冲突');
  });

  it('applyRegisterSubmission 集成测试', () => {
    const submission: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是当今科技发展的重要方向', supports: ['Q1'] },
        { source_para: 1, quote: '深度学习是机器学习的一个分支', supports: ['Q2'] },
      ],
      questions: [
        { id: 'Q1', text: 'AI 定义', status: 'open' },
        { id: 'Q2', text: '深度学习定义', status: 'open' },
      ],
      conflicts: [],
    };
    const result = applyRegisterSubmission(ledger, submission, mockSources);
    expect(result.accepted).toHaveLength(2);
    expect(result.accepted[0].id).toBe(1);
    expect(result.accepted[1].id).toBe(2);
    expect(result.demoted).toHaveLength(0);
  });

  it('deriveSufficiency 集成：充分路径', () => {
    ledger.questions = [
      { id: 'Q1', text: '第一问', status: 'supported' },
      { id: 'Q2', text: '第二问', status: 'supported' },
    ];
    const suf = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    expect(suf.level).toBe('sufficient');
    expect(suf.gaps).toHaveLength(0);
  });

  it('deriveSufficiency 集成：部分路径', () => {
    ledger.questions = [
      { id: 'Q1', text: '第一问', status: 'open' },
      { id: 'Q2', text: '第二问', status: 'supported' },
    ];
    const suf = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    expect(suf.level).toBe('partial');
    expect(suf.gaps).toContain('第一问');
  });

  it('deriveSufficiency 集成：无路径 weakNoContent', () => {
    ledger.questions = [
      { id: 'Q1', text: '第一问', status: 'supported' },
    ];
    const suf = deriveSufficiency(ledger, { hardExit: false, weakNoContent: true });
    expect(suf.level).toBe('none');
    expect(suf.gaps).toContain('连续弱命中，书中无相关内容');
  });

  // BEV-322 混合场景缺口披露（deriveSufficiency 修复）
  it('deriveSufficiency 混合 supported+no_coverage：级别 sufficient，gaps 含未覆盖', () => {
    ledger.questions = [
      { id: 'Q1', text: 'HBM周期性分析', status: 'supported' },
      { id: 'Q2', text: 'SpaceX参与度', status: 'supported' },
      { id: 'Q3', text: '台积电前景', status: 'no_coverage' },
    ];
    const suf = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    expect(suf.level).toBe('sufficient');
    expect(suf.gaps).toContain('台积电前景');
    expect(suf.gaps.length).toBe(1);
  });

  it('deriveSufficiency 全 supported：gaps 空不误伤', () => {
    ledger.questions = [
      { id: 'Q1', text: '第一问', status: 'supported' },
      { id: 'Q2', text: '第二问', status: 'supported' },
    ];
    const suf = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    expect(suf.level).toBe('sufficient');
    expect(suf.gaps).toHaveLength(0);
  });

  it('deriveSufficiency 全 no_coverage：level none，现状不变', () => {
    ledger.questions = [
      { id: 'Q1', text: '问题1', status: 'no_coverage' },
      { id: 'Q2', text: '问题2', status: 'no_coverage' },
    ];
    const suf = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    expect(suf.level).toBe('none');
    expect(suf.gaps).toContain('全部子问题书中无覆盖');
  });

  it('deriveSufficiency open+no_coverage 混合：partial，gaps 同时含两类', () => {
    ledger.questions = [
      { id: 'Q1', text: '待解决问题', status: 'open' },
      { id: 'Q2', text: '书中未覆盖问题', status: 'no_coverage' },
    ];
    const suf = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    expect(suf.level).toBe('partial');
    expect(suf.gaps).toContain('待解决问题');
    expect(suf.gaps).toContain('书中未覆盖问题');
    expect(suf.gaps.length).toBe(2);
  });

  it('renderLedgerForAnswer quote 截断处理', () => {
    const longQuote = '这是一个非常长的引用片段'.repeat(20);
    const submission: RegisterSubmission = {
      newEvidence: [{ source_para: 0, quote: longQuote, supports: ['Q1'] }],
      questions: [{ id: 'Q1', text: 'test', status: 'open' }],
      conflicts: [],
    };
    const sub2: RegisterSubmission = {
      ...submission,
      newEvidence: [
        { source_para: 1, quote: '深度学习是机器学习的一个分支', supports: ['Q1'] },
      ],
    };
    applyRegisterSubmission(ledger, sub2, mockSources);
    const sufficiency = deriveSufficiency(ledger, { hardExit: false, weakNoContent: false });
    const rendered = renderLedgerForAnswer(ledger, sufficiency);
    expect(rendered).toContain('深度学习是机器学习的一个分支');
  });
});
