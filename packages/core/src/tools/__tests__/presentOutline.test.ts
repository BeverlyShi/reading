import { describe, expect, it, vi } from 'vitest';
import type { PresentationApplyResult, PresentOutlineRequest } from '../../presentation/index.js';
import { presentOutline } from '../presentOutline.js';

const request: PresentOutlineRequest = {
  schema_version: 1,
  topic_id: 't1',
  note: '首次呈现',
  plan: {
    schema_version: 1, plan_id: 'plan1', topic_id: 't1', outline_version: 1,
    base_presentation_version: null, catalog_version: 1, issues: [],
  },
  policy: { preauthorized_overwrites: [], conflict_resolutions: [] },
};

function result(status: PresentationApplyResult['status']): PresentationApplyResult {
  return {
    schema_version: 1, plan_id: 'plan1', topic_id: 't1', outline_version: 1,
    presentation_version: null, status, conflicts: [], created: [], updated: [], preserved: [],
    removed: [], skipped: [], errors: [], warnings: [],
  };
}

describe('present_outline', () => {
  it('结构错误才抛工具错误，后端没有被调用', async () => {
    const applyOutlinePresentation = vi.fn();
    await expect(presentOutline({ topic_id: 't1' }, { applyOutlinePresentation }))
      .rejects.toThrow(/请求结构不合法/);
    expect(applyOutlinePresentation).not.toHaveBeenCalled();
  });

  it.each(['applied', 'needs_decision', 'rejected'] as const)(
    '%s 是正常结构结果',
    async status => {
      const applyOutlinePresentation = vi.fn().mockResolvedValue(result(status));
      await expect(presentOutline({ ...request }, { applyOutlinePresentation }))
        .resolves.toMatchObject({ status });
      expect(applyOutlinePresentation).toHaveBeenCalledWith(request);
    },
  );
});
