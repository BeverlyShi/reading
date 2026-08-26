import { describe, expect, it } from 'vitest';
import {
  blockContentValue,
  blockPresentationValue,
  cardPresentationSummary,
  detectPresentationConflict,
  parsePresentationDocument,
  presentationHash,
} from '@reading/core/presentation';
import {
  countUserBlocks,
  findGeneratedBlocks,
  reconcilePresentationDocument,
  type PresentationDocNode,
} from '../presentation/cardReconciler';
import {
  snapshotToState,
  type PresentationSnapshot,
} from '../presentation/state';
import { inspectCanvasPresentationFromDb } from '../../../packages/core/src/node/deps';

describe('presentation state and card reconciliation', () => {
  it('三方比较只对用户修改或锁定值生成稳定冲突', () => {
    const aspect = {
      locked: 0,
      last_ai_hash: presentationHash('AI 旧值'),
      last_ai_value_json: JSON.stringify('AI 旧值'),
    };
    expect(detectPresentationConflict({
      planId: 'plan', targetPath: 'cards.claim.title', kind: 'content',
      currentValue: 'AI 旧值', proposedValue: 'AI 新值', aspect, existing: true,
    })).toBeNull();
    const input = {
      planId: 'plan', targetPath: 'cards.claim.title', kind: 'content' as const,
      currentValue: '用户值', proposedValue: 'AI 新值', aspect, existing: true,
    };
    expect(detectPresentationConflict(input)?.conflict_id)
      .toBe(detectPresentationConflict(input)?.conflict_id);
    expect(detectPresentationConflict({
      ...input,
      currentValue: 'AI 旧值',
      aspect: { ...aspect, locked: 1 },
    })?.conflict_kind).toBe('locked');
  });

  it('重建生成块时保留自由块；生成块缺失可由状态层识别为 suppressed', () => {
    const generated = (id: string, text: string): PresentationDocNode => ({
      type: 'paragraph',
      attrs: { presentationBlockId: id, presentationBlockKey: 'main' },
      content: [{ type: 'text', text }],
    });
    const user: PresentationDocNode = {
      type: 'paragraph', content: [{ type: 'text', text: '用户自由内容' }],
    };
    const reconciled = reconcilePresentationDocument(
      { type: 'doc', content: [generated('block-1', '旧值'), user] },
      [generated('block-1', '新值')],
    );
    expect(countUserBlocks(reconciled)).toBe(1);
    expect(JSON.stringify(reconciled)).toContain('用户自由内容');
    expect(JSON.stringify(reconciled)).toContain('新值');

    const suppressed = reconcilePresentationDocument(reconciled, []);
    expect(findGeneratedBlocks(suppressed).has('block-1')).toBe(false);
    expect(countUserBlocks(suppressed)).toBe(1);
  });

  it('保留夹在两个生成块之间的用户块位置', () => {
    const generated = (id: string, text: string): PresentationDocNode => ({
      type: 'paragraph', attrs: { presentationBlockId: id },
      content: [{ type: 'text', text }],
    });
    const user: PresentationDocNode = {
      type: 'paragraph', content: [{ type: 'text', text: '用户锚点' }],
    };
    const result = reconcilePresentationDocument(
      { type: 'doc', content: [generated('a', '旧 A'), user, generated('b', '旧 B')] },
      [generated('a', '新 A'), generated('b', '新 B')],
    );
    expect(result.content.map(node => node.content?.[0]?.text)).toEqual(['新 A', '用户锚点', '新 B']);
  });

  it('重复 presentationBlockId 只接管首项，其余降级为用户块保留', () => {
    const generated = (text: string): PresentationDocNode => ({
      type: 'paragraph',
      attrs: {
        presentationBlockId: 'duplicate',
        presentationBlockKey: 'main',
        outlineNodeIds: ['claim'],
      },
      content: [{ type: 'text', text }],
    });
    const result = reconcilePresentationDocument(
      { type: 'doc', content: [generated('首项'), generated('重复项内容')] },
      [generated('AI 新值')],
    );
    expect(result.content.map(node => node.content?.[0]?.text)).toEqual(['AI 新值', '重复项内容']);
    expect(result.content[1].attrs?.presentationBlockId).toBeUndefined();
    expect(countUserBlocks(result)).toBe(1);
  });

  it('同一 fixture 在 App / Node 把空占位、自由块与 component_data 逐字归一化一致', async () => {
    const docJson = JSON.stringify({
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: '  ' }] },
        {
          type: 'compBlock',
          attrs: {
            presentationBlockId: 'block-1',
            presentationBlockKey: 'metric',
            outlineNodeIds: ['material-1'],
            presentationComponentId: 'metric-card',
            presentationComponentVersion: 1,
            compName: '指标卡', height: 160, fields: [], body: '<div></div>',
            data: { value: 2 },
          },
        },
        {
          type: 'paragraph',
          attrs: {
            presentationBlockId: 'block-2',
            presentationBlockKey: 'explanation',
            outlineNodeIds: ['material-2'],
          },
          content: [{ type: 'text', text: 'AI 正文' }],
        },
        { type: 'paragraph', content: [{ type: 'text', text: '用户自由块' }] },
      ],
    });
    const node = parsePresentationDocument(docJson).content[1];
    const snapshot: PresentationSnapshot = {
      topicId: 'topic-1', outlineVersion: 2, presentation: null, projectId: 'project-1',
      regions: [],
      cards: [{
        id: 'card-1', x: 0, y: 0, title: '观点', doc_json: docJson, collapsed: 0,
        created_at: 1, updated_at: 1,
      }],
      bindings: [
        {
          topic_id: 'topic-1', entity_type: 'card', entity_id: 'card-1', parent_entity_id: 'region-1',
          outline_node_ids_json: '["claim-1"]', plan_block_key: null, content_mode: null,
          style_ref_json: null, last_outline_version: 2, created_at: 1, updated_at: 1,
        },
        {
          topic_id: 'topic-1', entity_type: 'block', entity_id: 'block-1', parent_entity_id: 'card-1',
          outline_node_ids_json: '["material-1"]', plan_block_key: 'metric', content_mode: 'auto',
          style_ref_json: null, last_outline_version: 2, created_at: 1, updated_at: 1,
        },
        {
          topic_id: 'topic-1', entity_type: 'block', entity_id: 'block-2', parent_entity_id: 'card-1',
          outline_node_ids_json: '["material-2"]', plan_block_key: 'explanation', content_mode: 'auto',
          style_ref_json: null, last_outline_version: 2, created_at: 1, updated_at: 1,
        },
      ],
      aspects: [
        {
          entity_type: 'card', entity_id: 'card-1', aspect: 'presentation', locked: 0,
          last_ai_hash: presentationHash(cardPresentationSummary(docJson)),
          last_ai_value_json: null, updated_at: 1,
        },
        {
          entity_type: 'block', entity_id: 'block-1', aspect: 'content', locked: 0,
          last_ai_hash: presentationHash(blockContentValue(node)), last_ai_value_json: null, updated_at: 1,
        },
        {
          entity_type: 'block', entity_id: 'block-1', aspect: 'presentation', locked: 0,
          last_ai_hash: presentationHash(blockPresentationValue(node)), last_ai_value_json: null, updated_at: 1,
        },
        {
          entity_type: 'block', entity_id: 'block-1', aspect: 'component_data', locked: 1,
          last_ai_hash: presentationHash({ value: 1 }), last_ai_value_json: '{"value":1}', updated_at: 1,
        },
      ],
      documents: new Map([['card-1', parsePresentationDocument(docJson)]]),
    };

    const state = snapshotToState(snapshot);
    expect(state.cards[0]).toMatchObject({ user_block_count: 1, generated_block_count: 2 });
    expect(state.cards[0].presentation_state.user_modified).toBe(false);
    expect(state.blocks[0].content_state.user_modified).toBe(false);
    expect(state.blocks[0].presentation_state.user_modified).toBe(false);
    expect(state.blocks[0].component_data_state).toMatchObject({ user_modified: true, locked: true });
    expect(state.blocks.find(block => block.block_id === 'block-2')?.component_data_state).toBeNull();

    const db = {
      select: async <T,>(sql: string): Promise<T> => {
        if (sql.includes('FROM outline_versions')) return [{ seq: 2 }] as T;
        if (sql.includes('FROM canvas_presentations')) return [] as T;
        if (sql.includes('FROM projects')) return [{ id: 'project-1' }] as T;
        if (sql.includes('FROM canvas_presentation_bindings')) return snapshot.bindings as T;
        if (sql.includes("entity_type = 'canvas'")) return [] as T;
        if (sql.includes('FROM canvas_presentation_aspects')) return snapshot.aspects as T;
        if (sql.includes('FROM canvas_style_presets')) return [] as T;
        if (sql.includes('FROM canvas_components')) return [] as T;
        if (sql.includes('FROM canvas_templates')) return [] as T;
        if (sql.includes('FROM canvas_regions')) return [] as T;
        if (sql.includes('FROM canvas_cards')) return snapshot.cards as T;
        throw new Error(`未覆盖 SQL：${sql}`);
      },
      execute: async () => ({ rowsAffected: 0 }),
    };
    const nodeState = (await inspectCanvasPresentationFromDb(
      db as Parameters<typeof inspectCanvasPresentationFromDb>[0],
      'topic-1',
    )).state;
    expect(nodeState).toEqual(state);
  });
});
