import { describe, expect, it, vi } from 'vitest';
import { inspectCanvasPresentation } from '../inspectCanvasPresentation.js';
import { deps, topic } from './stubs.js';

const outline = {
  snapshot: {
    nodes: [{
      id: 'issue1', topicId: 't1', parentId: null, kind: 'issue' as const, position: 0,
      text: '注意力', body: null, attrs: {}, sourceKind: null, sourceChunkId: null,
      sourceLabel: '', canvasRegionId: null, canvasCardId: null,
    }],
    links: [],
  },
  latestVersion: { seq: 2, note: '更新', author: 'agent', createdAt: 1 },
};

describe('inspect_canvas_presentation', () => {
  it('校验主题与大纲后调用只读状态端口', async () => {
    const baseInspect = deps().inspectCanvasPresentation;
    const inspect = vi.fn(async (topicId: string) => {
      const value = await baseInspect(topicId);
      return {
        ...value,
        state: {
          ...value.state,
          blocks: [{
            block_id: 'block-1', card_id: 'card-1', plan_block_key: 'metric',
            outline_node_ids: ['material-1'], block_type: 'component' as const,
            component: { kind: 'component' as const, id: 'metric', version: 1 },
            content_mode: 'auto' as const,
            content_state: { user_modified: false, locked: false, current_hash: 'content', last_ai_hash: 'content' },
            presentation_state: { user_modified: false, locked: false, current_hash: 'presentation', last_ai_hash: 'presentation' },
            component_data_state: { user_modified: true, locked: true, current_hash: 'data-new', last_ai_hash: 'data-old' },
            last_generated_hash: 'content', last_outline_version: 2,
          }],
        },
      };
    });
    const result = await inspectCanvasPresentation({ topic_id: 't1' }, deps({
      listTopics: async () => [topic({ id: 't1' })],
      readOutline: async () => outline,
      inspectCanvasPresentation: inspect,
    }));
    expect(inspect).toHaveBeenCalledWith('t1');
    expect(result.state.is_empty).toBe(true);
    expect(result.state.blocks[0].component_data_state).toMatchObject({
      user_modified: true, locked: true,
    });
  });

  it('主题不存在时不把状态猜成空画布', async () => {
    await expect(inspectCanvasPresentation({ topic_id: 'missing' }, deps()))
      .rejects.toThrow(/browse_library/);
  });

  it('主题还没有大纲时照样返回画布真实状态，只加 outline_missing 标记', async () => {
    const result = await inspectCanvasPresentation({ topic_id: 't1' }, deps({
      listTopics: async () => [topic({ id: 't1' })],
    }));
    expect(result).toMatchObject({ outline_missing: true });
    expect(result.note).toMatch(/revise_outline/);
  });

  it('无大纲但画布上有卡片时，卡片数量照常可见', async () => {
    const baseInspect = deps().inspectCanvasPresentation;
    const result = await inspectCanvasPresentation({ topic_id: 't1' }, deps({
      listTopics: async () => [topic({ id: 't1' })],
      inspectCanvasPresentation: async topicId => {
        const value = await baseInspect(topicId);
        return {
          ...value,
          state: {
            ...value.state,
            is_empty: false,
            unmanaged_summary: { free_regions: 0, free_cards: 9, user_blocks: 12 },
          },
        };
      },
    }));
    expect(result.outline_missing).toBe(true);
    expect(result.state.unmanaged_summary.free_cards).toBe(9);
    expect(result.state.is_empty).toBe(false);
  });

  it('底层读取失败时给人话错误', async () => {
    await expect(inspectCanvasPresentation({ topic_id: 't1' }, deps({
      listTopics: async () => [topic({ id: 't1' })],
      readOutline: async () => outline,
      inspectCanvasPresentation: async () => { throw new Error('数据库锁住了'); },
    }))).rejects.toThrow(/不能把它猜成空画布.*数据库锁住了/);
  });
});
