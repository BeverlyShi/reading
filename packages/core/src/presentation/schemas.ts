import type { JsonSchema } from './types.js';

export const PRESENTATION_SCHEMA_VERSION = 1;

const nonEmptyString = { type: 'string', minLength: 1 } as const;
const version = { type: 'integer', minimum: 1 } as const;
const outlineNodeIds = {
  type: 'array',
  minItems: 1,
  items: nonEmptyString,
} as const;
const jsonObject = { type: 'object' } as const;
const jsonValue = {
  type: ['null', 'boolean', 'number', 'string', 'array', 'object'],
  'x-json-value': true,
} as const;

function objectSchema(
  properties: Record<string, unknown>,
  required: string[],
): JsonSchema {
  return {
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  };
}

function assetRef(kind: 'template' | 'component' | 'style_preset'): JsonSchema {
  return objectSchema(
    {
      kind: { const: kind },
      id: nonEmptyString,
      version,
    },
    ['kind', 'id', 'version'],
  );
}

/** 样式引用三态：缺省（字段不出现）= 不表态；null = 清除该级样式；对象 = 换成这个预设。 */
const stylePresetRefOrNull: JsonSchema = {
  oneOf: [assetRef('style_preset'), { type: 'null' }],
};

const textBlockProperties = {
  key: nonEmptyString,
  text: { type: 'string' },
  outline_node_ids: outlineNodeIds,
};

const paragraphBlock = objectSchema(
  { ...textBlockProperties, type: { const: 'paragraph' } },
  ['key', 'type', 'text', 'outline_node_ids'],
);

const headingBlock = objectSchema(
  {
    ...textBlockProperties,
    type: { enum: ['heading2', 'heading3'] },
  },
  ['key', 'type', 'text', 'outline_node_ids'],
);

const regularListBlock = objectSchema(
  {
    key: nonEmptyString,
    type: { enum: ['bullet_list', 'ordered_list'] },
    outline_node_ids: outlineNodeIds,
    items: {
      type: 'array',
      items: objectSchema(
        {
          text: { type: 'string' },
          outline_node_ids: outlineNodeIds,
        },
        ['text', 'outline_node_ids'],
      ),
    },
  },
  ['key', 'type', 'outline_node_ids', 'items'],
);

const taskListBlock = objectSchema(
  {
    key: nonEmptyString,
    type: { const: 'task_list' },
    outline_node_ids: outlineNodeIds,
    items: {
      type: 'array',
      items: objectSchema(
        {
          text: { type: 'string' },
          checked: { type: 'boolean' },
          outline_node_ids: outlineNodeIds,
        },
        ['text', 'outline_node_ids'],
      ),
    },
  },
  ['key', 'type', 'outline_node_ids', 'items'],
);

const blockquoteBlock = objectSchema(
  {
    ...textBlockProperties,
    type: { const: 'blockquote' },
    source_label: { type: 'string' },
    source_chunk_id: {
      oneOf: [{ type: 'string', minLength: 1 }, { type: 'null' }],
    },
  },
  ['key', 'type', 'text', 'outline_node_ids', 'source_label', 'source_chunk_id'],
);

const tableBlock = objectSchema(
  {
    key: nonEmptyString,
    type: { const: 'table' },
    outline_node_ids: outlineNodeIds,
    columns: {
      type: 'array',
      minItems: 1,
      items: { type: 'string' },
    },
    rows: {
      type: 'array',
      items: objectSchema(
        {
          cells: { type: 'array', items: { type: 'string' } },
          outline_node_ids: outlineNodeIds,
        },
        ['cells', 'outline_node_ids'],
      ),
    },
  },
  ['key', 'type', 'outline_node_ids', 'columns', 'rows'],
);

const dividerBlock = objectSchema(
  {
    key: nonEmptyString,
    type: { const: 'divider' },
    outline_node_ids: { type: 'array', maxItems: 0 },
  },
  ['key', 'type', 'outline_node_ids'],
);

const componentBlock = objectSchema(
  {
    key: nonEmptyString,
    type: { const: 'component' },
    outline_node_ids: outlineNodeIds,
    component: assetRef('component'),
    data: jsonObject,
    reason: nonEmptyString,
  },
  ['key', 'type', 'outline_node_ids', 'component', 'data', 'reason'],
);

export const CARD_BLOCK_PLAN_SCHEMA: JsonSchema = {
  oneOf: [
    paragraphBlock,
    headingBlock,
    regularListBlock,
    taskListBlock,
    blockquoteBlock,
    tableBlock,
    dividerBlock,
    componentBlock,
  ],
};

const claimPlan = objectSchema(
  {
    claim_id: nonEmptyString,
    slot_data: jsonObject,
    blocks: {
      type: 'array',
      items: CARD_BLOCK_PLAN_SCHEMA,
    },
  },
  ['claim_id', 'slot_data', 'blocks'],
);

const issuePlan = objectSchema(
  {
    issue_id: nonEmptyString,
    template: objectSchema(
      {
        asset: assetRef('template'),
        params: jsonObject,
        reason: nonEmptyString,
        confidence: { type: 'number', minimum: 0, maximum: 1 },
      },
      ['asset', 'params', 'reason', 'confidence'],
    ),
    claims: { type: 'array', items: claimPlan },
    style: stylePresetRefOrNull,
  },
  ['issue_id', 'template', 'claims'],
);

export const PRESENTATION_PLAN_SCHEMA: JsonSchema = objectSchema(
  {
    schema_version: { const: PRESENTATION_SCHEMA_VERSION },
    plan_id: nonEmptyString,
    topic_id: nonEmptyString,
    outline_version: version,
    base_presentation_version: {
      oneOf: [{ type: 'integer', minimum: 0 }, { type: 'null' }],
    },
    catalog_version: version,
    canvas_style: stylePresetRefOrNull,
    issues: { type: 'array', items: issuePlan },
  },
  [
    'schema_version',
    'plan_id',
    'topic_id',
    'outline_version',
    'base_presentation_version',
    'catalog_version',
    'issues',
  ],
);

const targetedOverwrite = objectSchema(
  {
    target_path: nonEmptyString,
    reason: nonEmptyString,
  },
  ['target_path', 'reason'],
);

const acceptedResolution = objectSchema(
  {
    conflict_id: nonEmptyString,
    resolution: { enum: ['keep_user', 'accept_ai'] },
  },
  ['conflict_id', 'resolution'],
);

const manualMergeResolution = objectSchema(
  {
    conflict_id: nonEmptyString,
    resolution: { const: 'manual_merge' },
    merged_value: jsonValue,
  },
  ['conflict_id', 'resolution', 'merged_value'],
);

export const PRESENTATION_APPLY_POLICY_SCHEMA: JsonSchema = objectSchema(
  {
    preauthorized_overwrites: {
      type: 'array',
      items: targetedOverwrite,
    },
    conflict_resolutions: {
      type: 'array',
      items: {
        oneOf: [acceptedResolution, manualMergeResolution],
      },
    },
  },
  ['preauthorized_overwrites', 'conflict_resolutions'],
);

export const PRESENT_OUTLINE_REQUEST_SCHEMA: JsonSchema = objectSchema(
  {
    schema_version: { const: PRESENTATION_SCHEMA_VERSION },
    topic_id: nonEmptyString,
    note: nonEmptyString,
    plan: PRESENTATION_PLAN_SCHEMA,
    policy: PRESENTATION_APPLY_POLICY_SCHEMA,
  },
  ['schema_version', 'topic_id', 'note', 'plan', 'policy'],
);
