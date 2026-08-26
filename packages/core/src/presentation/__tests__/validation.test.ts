import { describe, expect, it } from 'vitest';
import {
  CARD_BLOCK_PLAN_SCHEMA,
  PRESENTATION_APPLY_POLICY_SCHEMA,
  PRESENTATION_PLAN_SCHEMA,
  PRESENT_OUTLINE_REQUEST_SCHEMA,
} from '../schemas.js';
import {
  validateComponentConstraints,
  validatePresentationStructure,
  validatePresentOutlineRequest,
  validateStylePresetRefs,
  validateTemplateConstraints,
} from '../validation.js';
import type {
  ClaimPresentationPlan,
  ComponentDescriptor,
  JsonObject,
  PresentationPlan,
  TemplateDescriptor,
} from '../types.js';

function block(type: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    key: `${type}-1`,
    type,
    outline_node_ids: ['material-1'],
    ...extra,
  };
}

function request(blocks: Record<string, unknown>[] = []): Record<string, unknown> {
  return {
    schema_version: 1,
    topic_id: 'topic-1',
    note: '将大纲呈现到画布',
    plan: {
      schema_version: 1,
      plan_id: 'plan-1',
      topic_id: 'topic-1',
      outline_version: 2,
      base_presentation_version: null,
      catalog_version: 1,
      issues: [
        {
          issue_id: 'issue-1',
          template: {
            asset: { kind: 'template', id: 'general', version: 1 },
            params: {},
            reason: '通用关系',
            confidence: 0.8,
          },
          claims: [{ claim_id: 'claim-1', slot_data: {}, blocks }],
        },
      ],
    },
    policy: {
      preauthorized_overwrites: [],
      conflict_resolutions: [],
    },
  };
}

describe('presentation schemas', () => {
  it('完整展开请求、Plan 和 Policy，而不是空 object 占位', () => {
    expect(PRESENT_OUTLINE_REQUEST_SCHEMA).toMatchObject({
      required: ['schema_version', 'topic_id', 'note', 'plan', 'policy'],
      properties: {
        plan: { required: expect.arrayContaining(['plan_id', 'issues']) },
        policy: {
          required: ['preauthorized_overwrites', 'conflict_resolutions'],
        },
      },
    });
    expect(PRESENTATION_PLAN_SCHEMA).toHaveProperty('properties.issues.items.properties.claims');
    expect(PRESENTATION_APPLY_POLICY_SCHEMA).toHaveProperty(
      'properties.conflict_resolutions.items.oneOf',
    );
  });

  it.each([
    block('paragraph', { text: '正文' }),
    block('heading2', { text: '二级标题' }),
    block('heading3', { text: '三级标题' }),
    block('bullet_list', { items: [{ text: '一点', outline_node_ids: ['material-1'] }] }),
    block('ordered_list', { items: [{ text: '第一步', outline_node_ids: ['material-1'] }] }),
    block('task_list', {
      items: [{ text: '待办', checked: false, outline_node_ids: ['material-1'] }],
    }),
    block('blockquote', { text: '引文', source_label: '来源', source_chunk_id: null }),
    block('table', {
      columns: ['维度'],
      rows: [{ cells: ['值'], outline_node_ids: ['material-1'] }],
    }),
    { key: 'divider-1', type: 'divider', outline_node_ids: [] },
    block('component', {
      component: { kind: 'component', id: 'metric', version: 1 },
      data: { value: 42 },
      reason: '突出指标',
    }),
  ])('接受 CardBlock 联合中的合法变体 %#', candidate => {
    expect(validatePresentationStructure(candidate, CARD_BLOCK_PLAN_SCHEMA)).toEqual([]);
  });
});

describe('template constraints', () => {
  const template: TemplateDescriptor = {
    id: 'test', version: 1, name: '测试', origin: 'builtin', description: '测试',
    intents: ['general'], use_when: [], avoid_when: [],
    constraints: {
      min_claims: 2,
      max_claims: 3,
      required_features: [{ key: 'time_value', min_coverage: 0.5 }],
    },
    params_schema: { type: 'object' }, slot_data_schema: { type: 'object' },
    fallback_template_id: null,
  };
  const claim = (id: string, slot_data: Record<string, string>): ClaimPresentationPlan => ({
    claim_id: id, slot_data, blocks: [],
  });

  it('校验 min/max_claims 与 required_features 覆盖率', () => {
    expect(validateTemplateConstraints(template, [claim('a', {})])).toEqual(
      expect.arrayContaining([expect.objectContaining({ code: 'template_min_claims' })]),
    );
    expect(validateTemplateConstraints(template, [
      claim('a', {}), claim('b', {}), claim('c', {}), claim('d', {}),
    ])).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'template_max_claims' }),
      expect.objectContaining({ code: 'template_feature_coverage' }),
    ]));
    expect(validateTemplateConstraints(template, [
      claim('a', { time_value: '2024' }), claim('b', {}),
    ])).toEqual([]);
  });
});

describe('component constraints', () => {
  const component = (constraints: ComponentDescriptor['constraints']): ComponentDescriptor => ({
    id: 'test-component', version: 1, name: '测试组件', origin: 'builtin',
    description: '测试', accepted_material_kinds: [], use_when: [], avoid_when: [],
    input_schema: { type: 'object' }, constraints, examples: [], fallback_renderer: 'paragraph',
  });

  it('min/max 优先使用 items，没有 items 时只接受唯一顶层数组', () => {
    expect(validateComponentConstraints(
      component({ min_items: 2 }), { items: [1], other: [1, 2, 3] }, '$.data',
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'component_min_items', path: '$.data.items' }),
    ]));
    expect(validateComponentConstraints(
      component({ min_items: 2, max_items: 3 }), { values: [1, 2] }, '$.data',
    )).toEqual([]);
    expect(validateComponentConstraints(
      component({ max_items: 1 }), { values: [1, 2] }, '$.data',
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'component_max_items', path: '$.data.values' }),
    ]));
  });

  it('声明数量约束但无法唯一确定集合时明确拒绝', () => {
    const cases: JsonObject[] = [
      { value: 1 },
      { a: [], b: [] },
      { items: '不是数组', values: [] },
    ];
    for (const data of cases) {
      expect(validateComponentConstraints(component({ min_items: 1 }), data, '$.data'))
        .toEqual(expect.arrayContaining([
          expect.objectContaining({ code: 'component_items_undetermined', path: '$.data' }),
        ]));
    }
  });

  it('递归要求至少一个有限 number', () => {
    expect(validateComponentConstraints(
      component({ requires_numeric_values: true }), { nested: { value: 3 } }, '$.data',
    )).toEqual([]);
    expect(validateComponentConstraints(
      component({ requires_numeric_values: true }), { nested: { value: '3' } }, '$.data',
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'component_numeric_values' }),
    ]));
  });

  it('可比单位至少出现一次且递归结构中只能有一种', () => {
    expect(validateComponentConstraints(
      component({ requires_comparable_units: true }),
      { items: [{ unit: 'kg' }, { nested: { unit: 'kg' } }] }, '$.data',
    )).toEqual([]);
    expect(validateComponentConstraints(
      component({ requires_comparable_units: true }), { items: [{ value: 1 }] }, '$.data',
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'component_units_missing' }),
    ]));
    expect(validateComponentConstraints(
      component({ requires_comparable_units: true }),
      { items: [{ unit: 'kg' }, { unit: 'lb' }] }, '$.data',
    )).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'component_units_mismatch' }),
    ]));
  });
});

describe('validatePresentOutlineRequest', () => {
  it('接受完整合法请求并返回类型化值', () => {
    const input = request([block('paragraph', { text: '正文' })]);
    const result = validatePresentOutlineRequest(input);
    expect(result.valid).toBe(true);
    expect(result.value?.plan.plan_id).toBe('plan-1');
  });

  it.each([
    ['版本', '$.schema_version', (input: Record<string, unknown>) => { input.schema_version = 2; }],
    ['必填', '$.note', (input: Record<string, unknown>) => { delete input.note; }],
    ['枚举', '$.plan.issues[0].claims[0].blocks[0].type', (input: Record<string, unknown>) => {
      const plan = input.plan as { issues: Array<{ claims: Array<{ blocks: unknown[] }> }> };
      plan.issues[0].claims[0].blocks = [block('image')];
    }],
    ['范围', '$.plan.issues[0].template.confidence', (input: Record<string, unknown>) => {
      const plan = input.plan as { issues: Array<{ template: { confidence: number } }> };
      plan.issues[0].template.confidence = 1.1;
    }],
  ])('拒绝无效%s并返回 JSON path', (_name, path, mutate) => {
    const input = request([block('paragraph', { text: '正文' })]);
    mutate(input);
    const result = validatePresentOutlineRequest(input);
    expect(result.valid).toBe(false);
    expect(result.issues.some(problem => problem.path === path)).toBe(true);
  });

  it('manual_merge 必须有 merged_value，其他裁定禁止携带', () => {
    const missing = request();
    (missing.policy as { conflict_resolutions: unknown[] }).conflict_resolutions = [
      { conflict_id: 'conflict-1', resolution: 'manual_merge' },
    ];
    expect(validatePresentOutlineRequest(missing).issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: '$.policy.conflict_resolutions[0].merged_value' }),
      ]),
    );

    const extra = request();
    (extra.policy as { conflict_resolutions: unknown[] }).conflict_resolutions = [
      { conflict_id: 'conflict-1', resolution: 'accept_ai', merged_value: '多余' },
    ];
    expect(validatePresentOutlineRequest(extra).issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: '$.policy.conflict_resolutions[0].merged_value' }),
      ]),
    );

    const valid = request();
    (valid.policy as { conflict_resolutions: unknown[] }).conflict_resolutions = [
      { conflict_id: 'conflict-1', resolution: 'manual_merge', merged_value: null },
    ];
    expect(validatePresentOutlineRequest(valid).valid).toBe(true);
  });

  it('表格行宽与列数不一致时返回精确路径', () => {
    const input = request([
      block('table', {
        columns: ['优点', '缺点'],
        rows: [{ cells: ['只有一格'], outline_node_ids: ['material-1'] }],
      }),
    ]);
    expect(validatePresentOutlineRequest(input).issues).toEqual([
      expect.objectContaining({
        path: '$.plan.issues[0].claims[0].blocks[0].rows[0].cells',
        code: 'table_width',
      }),
    ]);
  });
});

describe('style preset refs', () => {
  const styled = (
    canvasStyle: unknown,
    issueStyle: unknown,
  ): Record<string, unknown> => {
    const input = request([block('paragraph', { text: '正文' })]);
    const plan = input.plan as Record<string, unknown>;
    if (canvasStyle !== undefined) plan.canvas_style = canvasStyle;
    if (issueStyle !== undefined) {
      (plan.issues as Array<Record<string, unknown>>)[0].style = issueStyle;
    }
    return input;
  };
  const ref = { kind: 'style_preset', id: 'warm', version: 1 };

  it.each([
    ['缺省', undefined, undefined],
    ['显式 null', null, null],
    ['具体引用', ref, ref],
  ])('画布级与区域级样式的%s都是合法结构', (_name, canvasStyle, issueStyle) => {
    expect(validatePresentOutlineRequest(styled(canvasStyle, issueStyle)).valid).toBe(true);
  });

  it('样式引用必须带 kind/id/version，写错种类会被结构校验挡下', () => {
    const result = validatePresentOutlineRequest(styled({ kind: 'template', id: 'warm', version: 1 }, undefined));
    expect(result.valid).toBe(false);
    expect(result.issues.some(problem => problem.path === '$.plan.canvas_style')).toBe(true);
  });

  it('引用 Catalog 里没有的预设或版本会被逐条点名，缺省与 null 放行', () => {
    const plan = (input: Record<string, unknown>) => input.plan as PresentationPlan;
    const catalog = [{
      id: 'warm', version: 1, name: '暖调', origin: 'user' as const,
      description: '偏暖', tokens: {},
    }];
    expect(validateStylePresetRefs(plan(styled(ref, ref)), catalog)).toEqual([]);
    expect(validateStylePresetRefs(plan(styled(null, undefined)), catalog)).toEqual([]);
    expect(validateStylePresetRefs(
      plan(styled({ ...ref, version: 2 }, { ...ref, id: 'cold' })),
      catalog,
    )).toEqual([
      expect.objectContaining({ path: '$.plan.canvas_style', code: 'unknown_style_preset' }),
      expect.objectContaining({ path: '$.plan.issues[0].style', code: 'unknown_style_preset' }),
    ]);
  });
});
