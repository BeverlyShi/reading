import { describe, expect, it, vi } from 'vitest';
import { loadTurnLedger } from '../aiChatPhases/turnContext';

describe('investment coverage isolation switch', () => {
  it('does not read the persisted user ledger when persistence is disabled', async () => {
    const load = vi.fn(async () => ({
      evidence: [],
      conflicts: [],
      nextEvidenceId: 9,
    }));

    await expect(loadTurnLedger('book-1', false, load)).resolves.toEqual({
      evidence: [],
      conflicts: [],
      nextEvidenceId: 1,
    });
    expect(load).not.toHaveBeenCalled();
  });
});
