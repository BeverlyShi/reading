import { describe, it, expect, beforeEach } from 'vitest';
import {
  newLedger,
  applyRegisterSubmission,
  type LedgerState,
  type RegisterSubmission,
  type CitationCandidate,
} from '../aiChatLedger';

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

describe('aiChatLedger 核心逻辑', () => {
  let ledger: LedgerState;

  beforeEach(() => {
    ledger = newLedger();
  });

  it('newLedger() 初始化账本', () => {
    expect(ledger.questions).toEqual([]);
    expect(ledger.evidence).toEqual([]);
    expect(ledger.conflicts).toEqual([]);
    expect(ledger.nextEvidenceId).toBe(1);
    expect(ledger.rejectedCount).toBe(0);
  });

  it('E 编号从 1 开始连续递增', () => {
    const submission: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是当今科技发展的重要方向', supports: ['Q1'] },
        { source_para: 1, quote: '深度学习是机器学习的一个分支', supports: ['Q2'] },
        { source_para: 2, quote: '自然语言处理涵盖文本分类、机器翻译、问答系统等任务', supports: ['Q3'] },
      ],
      questions: [
        { id: 'Q1', text: 'AI 是什么', status: 'open' },
        { id: 'Q2', text: '深度学习的定义', status: 'open' },
        { id: 'Q3', text: 'NLP 包含哪些任务', status: 'open' },
      ],
      conflicts: [],
    };
    const result = applyRegisterSubmission(ledger, submission, mockSources);
    expect(result.accepted).toHaveLength(3);
    expect(result.accepted[0].id).toBe(1);
    expect(result.accepted[1].id).toBe(2);
    expect(result.accepted[2].id).toBe(3);
    expect(ledger.nextEvidenceId).toBe(4);
  });

  it('逐字校验通过的 quote 被接受', () => {
    const submission: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是当今科技发展的重要方向', supports: ['Q1'] },
      ],
      questions: [{ id: 'Q1', text: 'AI', status: 'open' }],
      conflicts: [],
    };
    const result = applyRegisterSubmission(ledger, submission, mockSources);
    expect(result.accepted).toHaveLength(1);
    expect(result.rejected).toHaveLength(0);
    expect(result.accepted[0].quote).toBe('人工智能是当今科技发展的重要方向');
  });

  it('改写的 quote 被校验拒绝', () => {
    const submission: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是科技发展的最重要方向', supports: ['Q1'] },
      ],
      questions: [{ id: 'Q1', text: 'AI', status: 'open' }],
      conflicts: [],
    };
    const result = applyRegisterSubmission(ledger, submission, mockSources);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toContain('非逐字原文');
    expect(result.accepted).toHaveLength(0);
    expect(ledger.rejectedCount).toBe(1);
  });

  it('空 quote 被拒绝', () => {
    const submission: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '', supports: ['Q1'] },
        { source_para: 0, quote: '   ', supports: ['Q1'] },
      ],
      questions: [{ id: 'Q1', text: 'AI', status: 'open' }],
      conflicts: [],
    };
    const result = applyRegisterSubmission(ledger, submission, mockSources);
    expect(result.rejected).toHaveLength(2);
    expect(result.rejected[0].reason).toContain('为空');
    expect(ledger.rejectedCount).toBe(2);
  });

  it('段落编号不存在被拒绝', () => {
    const submission: RegisterSubmission = {
      newEvidence: [{ source_para: 999, quote: '某个片段', supports: ['Q1'] }],
      questions: [{ id: 'Q1', text: 'AI', status: 'open' }],
      conflicts: [],
    };
    const result = applyRegisterSubmission(ledger, submission, mockSources);
    expect(result.rejected).toHaveLength(1);
    expect(result.rejected[0].reason).toContain('段落编号 [999] 不存在');
    expect(ledger.rejectedCount).toBe(1);
  });

  it('(chunkId+quote) 去重，返回 duplicates', () => {
    const submission1: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是当今科技发展的重要方向', supports: ['Q1'] },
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
        { id: 'Q2', text: 'AI 重要吗', status: 'open' },
      ],
      conflicts: [],
    };
    const result2 = applyRegisterSubmission(ledger, submission2, mockSources);
    expect(result2.duplicates).toHaveLength(1);
    expect(result2.duplicates[0].id).toBe(1);
    expect(result2.accepted).toHaveLength(0);
    expect(ledger.evidence).toHaveLength(1);
  });

  it('rejectedCount 累计校验失败次数', () => {
    const submission: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '', supports: ['Q1'] },
        { source_para: 999, quote: 'x', supports: ['Q1'] },
        { source_para: 0, quote: '改写过的内容', supports: ['Q1'] },
      ],
      questions: [{ id: 'Q1', text: 'AI', status: 'open' }],
      conflicts: [],
    };
    applyRegisterSubmission(ledger, submission, mockSources);
    expect(ledger.rejectedCount).toBe(3);
  });

  it('questions 整表替换+超 4 条截断', () => {
    const submission: RegisterSubmission = {
      newEvidence: [],
      questions: [
        { id: 'Q1', text: '第一个问题', status: 'open' },
        { id: 'Q2', text: '第二个问题', status: 'open' },
        { id: 'Q3', text: '第三个问题', status: 'open' },
        { id: 'Q4', text: '第四个问题', status: 'open' },
        { id: 'Q5', text: '第五个问题', status: 'open' },
        { id: 'Q6', text: '第六个问题', status: 'open' },
      ],
      conflicts: [],
    };
    applyRegisterSubmission(ledger, submission, mockSources);
    expect(ledger.questions).toHaveLength(4);
    expect(ledger.questions.map(q => q.id)).toEqual(['Q1', 'Q2', 'Q3', 'Q4']);
  });

  it('非法 status 落 open', () => {
    const submission: RegisterSubmission = {
      newEvidence: [],
      questions: [{ id: 'Q1', text: 'Q1', status: 'invalid_status' as any }],
      conflicts: [],
    };
    applyRegisterSubmission(ledger, submission, mockSources);
    expect(ledger.questions[0].status).toBe('open');
  });

  it('questions 去重（id 重复时只取第一条）', () => {
    const submission: RegisterSubmission = {
      newEvidence: [],
      questions: [
        { id: 'Q1', text: '第一个 Q1', status: 'open' },
        { id: 'Q1', text: '第二个 Q1 会被忽略', status: 'supported' },
      ],
      conflicts: [],
    };
    applyRegisterSubmission(ledger, submission, mockSources);
    expect(ledger.questions).toHaveLength(1);
    expect(ledger.questions[0].text).toBe('第一个 Q1');
  });

  it('supported 无证据背书时降级为 open', () => {
    const submission: RegisterSubmission = {
      newEvidence: [],
      questions: [{ id: 'Q1', text: '无支撑证据', status: 'supported' }],
      conflicts: [],
    };
    const result = applyRegisterSubmission(ledger, submission, mockSources);
    expect(ledger.questions[0].status).toBe('open');
    expect(result.demoted).toContain('Q1');
  });

  it('partial 无证据背书时降级为 open', () => {
    const submission: RegisterSubmission = {
      newEvidence: [],
      questions: [
        { id: 'Q1', text: '部分支撑', status: 'partial', missing: '缺少数据' },
      ],
      conflicts: [],
    };
    const result = applyRegisterSubmission(ledger, submission, mockSources);
    expect(ledger.questions[0].status).toBe('open');
    expect(result.demoted).toContain('Q1');
  });

  it('supported 有证据背书时不降级', () => {
    const submission1: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是当今科技发展的重要方向', supports: ['Q1'] },
      ],
      questions: [{ id: 'Q1', text: 'AI 存在吗', status: 'open' }],
      conflicts: [],
    };
    applyRegisterSubmission(ledger, submission1, mockSources);

    const submission2: RegisterSubmission = {
      newEvidence: [],
      questions: [{ id: 'Q1', text: 'AI 存在吗', status: 'supported' }],
      conflicts: [],
    };
    const result = applyRegisterSubmission(ledger, submission2, mockSources);
    expect(ledger.questions[0].status).toBe('supported');
    expect(result.demoted).toHaveLength(0);
  });

});
