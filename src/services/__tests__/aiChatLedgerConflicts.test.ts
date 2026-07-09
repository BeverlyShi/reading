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
];

describe('aiChatLedger 冲突处理', () => {
  let ledger: LedgerState;

  beforeEach(() => {
    ledger = newLedger();
  });

  it('冲突无效 id 被丢弃', () => {
    const submission: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是当今科技发展的重要方向', supports: ['Q1'] },
        { source_para: 1, quote: '深度学习是机器学习的一个分支', supports: ['Q2'] },
      ],
      questions: [
        { id: 'Q1', text: 'AI', status: 'open' },
        { id: 'Q2', text: 'DL', status: 'open' },
      ],
      conflicts: [
        { a: 1, b: 2, note: 'valid conflict' },
        { a: 1, b: 999, note: 'invalid E id' },
        { a: 10, b: 20, note: 'both invalid' },
      ],
    };
    applyRegisterSubmission(ledger, submission, mockSources);
    expect(ledger.conflicts).toHaveLength(1);
    expect(ledger.conflicts[0]).toEqual({ a: 1, b: 2, note: 'valid conflict' });
  });

  it('冲突 a≠b 验证', () => {
    const submission: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是当今科技发展的重要方向', supports: ['Q1'] },
      ],
      questions: [{ id: 'Q1', text: 'AI', status: 'open' }],
      conflicts: [{ a: 1, b: 1, note: 'same id' }],
    };
    applyRegisterSubmission(ledger, submission, mockSources);
    expect(ledger.conflicts).toHaveLength(0);
  });

  it('冲突无序对去重', () => {
    const submission: RegisterSubmission = {
      newEvidence: [
        { source_para: 0, quote: '人工智能是当今科技发展的重要方向', supports: ['Q1'] },
        { source_para: 1, quote: '深度学习是机器学习的一个分支', supports: ['Q2'] },
      ],
      questions: [
        { id: 'Q1', text: 'AI', status: 'open' },
        { id: 'Q2', text: 'DL', status: 'open' },
      ],
      conflicts: [
        { a: 1, b: 2, note: 'conflict A' },
        { a: 2, b: 1, note: 'conflict B' },
      ],
    };
    applyRegisterSubmission(ledger, submission, mockSources);
    expect(ledger.conflicts).toHaveLength(1);
  });
});
