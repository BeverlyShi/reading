import { describe, expect, it } from 'vitest';

import { dateNote } from '../extensions/dateRollover.js';

describe('dateNote：跨天补报日期', () => {
  it('同一天不加；过了零点报新日期', () => {
    expect(dateNote('2026-12-08', new Date(2026, 11, 8, 23, 59), 'zh')).toBeNull();
    expect(dateNote('2026-12-08', new Date(2026, 11, 9, 0, 1), 'zh')).toBe('[对话开始后日期变了：今天已经是 2026-12-09，之后以这个日期为准。]');
    expect(dateNote('2026-12-08', new Date(2026, 11, 9, 0, 1), 'en')).toMatch(/today is now 2026-12-09/);
  });
});
