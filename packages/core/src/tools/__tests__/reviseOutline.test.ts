/**
 * revise_outline：一串原语 + 一句人话说明 = 一个版本。
 *
 * 覆盖：正常提交（写入 + 投影钩子 + 出参）、note 必填、ops 形状归一与拦截、
 * 落库报错原样带回（agent 自纠错全靠这句话）、投影失败不把已写成的版本说成失败。
 */

import { describe, it, expect, vi } from 'vitest';

import { reviseOutline } from '../reviseOutline.js';
import { deps, topic } from './stubs.js';
import type { McpOutlineWriteDeps, McpToolDeps } from '../types.js';
import type { OutlineOp, OutlineSnapshot } from '../../outline/types.js';

const snapshot: OutlineSnapshot = {
  nodes: [
    {
      id: 'on_1', topicId: 't1', parentId: null, kind: 'issue', position: 0, text: '衰退的成因',
      body: null, confidence: null, attrs: {}, sourceKind: null, sourceChunkId: null,
      sourceLabel: '', canvasRegionId: null, canvasCardId: null,
    },
    {
      id: 'on_2', topicId: 't1', parentId: 'on_1', kind: 'claim', position: 0, text: '主因在需求侧',
      body: null, confidence: 'pending', attrs: {}, sourceKind: null, sourceChunkId: null,
      sourceLabel: '', canvasRegionId: null, canvasCardId: null,
    },
  ],
  links: [],
};

function writeDeps(patch: Partial<McpToolDeps & McpOutlineWriteDeps> = {}) {
  return {
    ...deps({ listTopics: async () => [topic({ id: 't1', name: '衰退研究' })] }),
    writeOutline: vi.fn(async () => ({ seq: 3, snapshot })),
    projectOutline: vi.fn(async () => {}),
    ...patch,
  } as McpToolDeps & McpOutlineWriteDeps;
}

const ops: OutlineOp[] = [{ op: 'add', parent_id: null, text: '衰退的成因' }];

describe('revise_outline', () => {
  it('提交一批 → 落库、触发画布投影、回版本号与修订后的规模', async () => {
    const d = writeDeps();
    const result = await reviseOutline({ topic_id: 't1', note: '起个头', ops }, d) as {
      version: number; applied_ops: number; note: string; topic: string;
      counts: { issues: number; claims: number }; confirmation: string;
    };

    expect(d.writeOutline).toHaveBeenCalledWith('t1', ops, '起个头');
    expect(d.projectOutline).toHaveBeenCalledWith('t1');
    expect(result).toMatchObject({ version: 3, applied_ops: 1, note: '起个头', topic: '衰退研究' });
    expect(result.counts).toMatchObject({ issues: 1, claims: 1 });
    expect(result.confirmation).toContain('第 3 版');
  });

  it('note 是必填的人话说明，缺了就不写库', async () => {
    const d = writeDeps();
    await expect(reviseOutline({ topic_id: 't1', ops }, d)).rejects.toThrow(/note/);
    await expect(reviseOutline({ topic_id: 't1', note: '  ', ops }, d)).rejects.toThrow(/版本历史/);
    expect(d.writeOutline).not.toHaveBeenCalled();
  });

  it('ops 形状不对 → 当场拦下并说清是第几条、八个原语是哪些', async () => {
    const d = writeDeps();
    await expect(reviseOutline({ topic_id: 't1', note: 'x', ops: [] }, d)).rejects.toThrow(/非空/);
    await expect(reviseOutline({ topic_id: 't1', note: 'x', ops: ['add'] }, d))
      .rejects.toThrow('第 1 条操作不是对象');
    await expect(reviseOutline({ topic_id: 't1', note: 'x', ops: [{ op: 'rename' }] }, d))
      .rejects.toThrow(/第 1 条操作的 op 是「rename」/);
    expect(d.writeOutline).not.toHaveBeenCalled();
  });

  it('模型把 ops 序列化成字符串也认，认不出来才报错', async () => {
    const d = writeDeps();
    await reviseOutline({ topic_id: 't1', note: '起个头', ops: JSON.stringify(ops) }, d);
    expect(d.writeOutline).toHaveBeenCalledWith('t1', ops, '起个头');

    await expect(reviseOutline({ topic_id: 't1', note: 'x', ops: '加个议题' }, d))
      .rejects.toThrow(/不是合法的 JSON/);
  });

  it('落库校验失败 → 中文原因原样回给模型，并说清一条都没生效', async () => {
    const d = writeDeps({
      writeOutline: vi.fn(async () => {
        throw new Error('第 2 条操作（move）：只能在同一层内移动：观点挪到那个位置会变成议题');
      }),
    });

    await expect(reviseOutline({ topic_id: 't1', note: 'x', ops }, d))
      .rejects.toThrow(/只能在同一层内移动/);
    await expect(reviseOutline({ topic_id: 't1', note: 'x', ops }, d))
      .rejects.toThrow(/一条都没落库/);
    expect(d.projectOutline).not.toHaveBeenCalled();
  });

  it('投影失败不算这一版失败：内容已经在库里，只是画布没跟上', async () => {
    const d = writeDeps({ projectOutline: vi.fn(async () => { throw new Error('画布挂了'); }) });
    const result = await reviseOutline({ topic_id: 't1', note: '起个头', ops }, d) as {
      version: number; projection_warning: string;
    };
    expect(result.version).toBe(3);
    expect(result.projection_warning).toContain('画布挂了');
  });

  it('topic_id 抄错 → 报错且不写库', async () => {
    const d = writeDeps();
    await expect(reviseOutline({ topic_id: 'zzz', note: 'x', ops }, d)).rejects.toThrow(/browse_library/);
    await expect(reviseOutline({ note: 'x', ops }, d)).rejects.toThrow('缺少 topic_id 参数');
    expect(d.writeOutline).not.toHaveBeenCalled();
  });
});
