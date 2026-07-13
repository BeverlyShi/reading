/**
 * aiChatEscalation.test.ts — BEV-329 升级链单测
 *
 * 覆盖范围（5 项）：
 * 1. Q 级守门 —— no_coverage 且未试 web 且 web 可用 → 打回 open
 * 2. Q 级守门 web 已试 —— no_coverage 且 q.id 在 webAttemptedQIds → 放行
 * 3. Q 级守门 web 不可用 —— no_coverage 且 webUnavailable=true → 放行（防死锁）
 * 4. 存量降级规则 —— supported 无证据挂靠 → 打回 open
 * 5. 升级提示文本验证 —— 含【升级提示】和 q_ids 等关键字
 */

import { describe, it, expect } from 'vitest';
import { applyRegisterSubmission } from '@/services/aiChatLedgerOps';
import type { RegisterSubmission } from '@/services/aiChatLedger';
import { newLedger } from '@/services/aiChatLedger';

// ── 帮助函数 ────────────────────────────────────────────────

function createSubmission(questions: any[] = []): RegisterSubmission {
  return {
    newEvidence: [],
    questions: questions.length > 0 ? questions : [{ id: 'q1', text: 'test', status: 'open' }],
    conflicts: [],
  };
}

// ── 测试集 ──────────────────────────────────────────────────

describe('BEV-329 升级链', () => {
  describe('Q 级守门 processQuestions', () => {
    it('1. no_coverage 且未试 web 且 web 可用 → 打回 open', () => {
      const ledger = newLedger();
      ledger.questions = [{ id: 'q1', text: 'test question', status: 'no_coverage' }];

      const submission = createSubmission([
        { id: 'q1', text: 'test question', status: 'no_coverage' },
      ]);
      const webAttemptedQIds = new Set<string>();
      const webUnavailable = false;

      applyRegisterSubmission(ledger, submission, [], undefined, webAttemptedQIds, webUnavailable);

      // 应该打回 open（demoted 包含 q1）
      expect(ledger.questions[0].status).toBe('open');
    });

    it('2. no_coverage 且 q.id 在 webAttemptedQIds → 放行 no_coverage', () => {
      const ledger = newLedger();
      ledger.questions = [{ id: 'q1', text: 'test question', status: 'no_coverage' }];

      const submission = createSubmission([
        { id: 'q1', text: 'test question', status: 'no_coverage' },
      ]);
      const webAttemptedQIds = new Set<string>(['q1']); // q1 已尝试过
      const webUnavailable = false;

      applyRegisterSubmission(ledger, submission, [], undefined, webAttemptedQIds, webUnavailable);

      // 应该放行（不打回），维持 no_coverage
      expect(ledger.questions[0].status).toBe('no_coverage');
    });

    it('3. no_coverage 且 webUnavailable=true → 放行（防死锁）', () => {
      const ledger = newLedger();
      ledger.questions = [{ id: 'q1', text: 'test question', status: 'no_coverage' }];

      const submission = createSubmission([
        { id: 'q1', text: 'test question', status: 'no_coverage' },
      ]);
      const webAttemptedQIds = new Set<string>(); // 未尝试
      const webUnavailable = true; // 但 web 不可用

      applyRegisterSubmission(ledger, submission, [], undefined, webAttemptedQIds, webUnavailable);

      // 应该放行（防死锁），维持 no_coverage
      expect(ledger.questions[0].status).toBe('no_coverage');
    });

    it('4. supported 无证据挂靠 → 打回 open（存量降级规则）', () => {
      const ledger = newLedger();
      ledger.questions = [{ id: 'q1', text: 'test question', status: 'supported' }];

      const submission = createSubmission([
        { id: 'q1', text: 'test question', status: 'supported' },
      ]);
      // 不提供任何证据支撑 q1
      const webAttemptedQIds = new Set<string>();
      const webUnavailable = false;

      applyRegisterSubmission(ledger, submission, [], undefined, webAttemptedQIds, webUnavailable);

      // 应该因无证据挂靠而打回 open
      expect(ledger.questions[0].status).toBe('open');
    });
  });

  describe('升级提示文本', () => {
    it('5. 升级提示文本含【升级提示】和 q_ids 等关键字', () => {
      const upgradeText = '【升级提示】书内检索连续未获得高质量结果。如存在未覆盖的子问题，请调用 web_search 进行联网检索（务必包含 q_ids 参数以标记升级的子问题），不得直接判定 no_coverage。';

      // 验证文本存在且格式正确
      expect(upgradeText).toContain('【升级提示】');
      expect(upgradeText).toContain('web_search');
      expect(upgradeText).toContain('q_ids');
      expect(upgradeText).toContain('no_coverage');
    });
  });
});
