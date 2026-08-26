import { PRESENTATION_SCHEMA_VERSION } from './schemas.js';
import type {
  CardBlockType,
  CardContentCapabilities,
  ComponentDescriptor,
  ExcludedComponentNote,
  JsonSchema,
  PresentationCatalog,
  StylePresetDescriptor,
  TemplateDescriptor,
} from './types.js';

const emptyObjectSchema: JsonSchema = {
  type: 'object',
  properties: {},
  additionalProperties: false,
};

const generalParamsSchema: JsonSchema = {
  type: 'object',
  properties: {
    direction: { type: 'string', enum: ['horizontal', 'vertical'] },
    density: { type: 'string', enum: ['compact', 'comfortable'] },
  },
  additionalProperties: false,
};

export const BUILTIN_TEMPLATE_DESCRIPTORS: TemplateDescriptor[] = [
  {
    id: 'general',
    version: 1,
    name: '通用布局',
    origin: 'builtin',
    description: '以均衡卡片网格呈现没有可靠顺序或坐标关系的观点。',
    intents: ['general'],
    use_when: ['观点之间主要是并列关系', '缺少足够数据支撑更专门的模板'],
    avoid_when: ['存在明确且完整的时间、流程、层级或坐标关系'],
    constraints: { min_claims: 1 },
    params_schema: generalParamsSchema,
    slot_data_schema: emptyObjectSchema,
    fallback_template_id: null,
  },
  {
    id: 'chronology',
    version: 1,
    name: '时间线',
    origin: 'builtin',
    description: '按可靠的时间值排列事件或阶段。',
    intents: ['chronology'],
    use_when: ['每个观点都有可比较的时间值', '阅读顺序需要体现先后演变'],
    avoid_when: ['只有叙述顺序但没有可靠时间信息', '大多数观点缺少时间值'],
    constraints: {
      min_claims: 2,
      required_features: [{ key: 'time_value', min_coverage: 1 }],
    },
    params_schema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['horizontal', 'vertical'] },
        axis_label: { type: 'string' },
      },
      required: ['direction'],
      additionalProperties: false,
    },
    slot_data_schema: {
      type: 'object',
      properties: {
        time_value: { type: 'string', minLength: 1 },
        time_label: { type: 'string' },
      },
      required: ['time_value'],
      additionalProperties: false,
    },
    fallback_template_id: 'general',
  },
  {
    id: 'comparison',
    version: 1,
    name: '对照布局',
    origin: 'builtin',
    description: '让不同对象或立场按共同维度并排对照。',
    intents: ['comparison'],
    use_when: ['观点可以归入至少两个明确的对照组', '各组使用相同的比较维度'],
    avoid_when: ['观点只是普通并列', '各观点的衡量维度不一致'],
    constraints: {
      min_claims: 2,
      required_features: [{ key: 'comparison_group', min_coverage: 1 }],
    },
    params_schema: {
      type: 'object',
      properties: {
        axis_label: { type: 'string' },
      },
      additionalProperties: false,
    },
    slot_data_schema: {
      type: 'object',
      properties: {
        comparison_group: { type: 'string', minLength: 1 },
        order: { type: 'number' },
      },
      required: ['comparison_group'],
      additionalProperties: false,
    },
    fallback_template_id: 'general',
  },
  {
    id: 'hierarchy',
    version: 1,
    name: '层级布局',
    origin: 'builtin',
    description: '按上下级、包含或依赖关系组织观点。',
    intents: ['hierarchy'],
    use_when: ['观点之间存在清晰的父子或包含关系', '层级深度能够从材料中可靠判断'],
    avoid_when: ['关系是时间先后而非上下级', '父子关系需要主观猜测'],
    constraints: {
      min_claims: 2,
      required_features: [{ key: 'depth', min_coverage: 1 }],
    },
    params_schema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['top_down', 'left_right'] },
      },
      required: ['direction'],
      additionalProperties: false,
    },
    slot_data_schema: {
      type: 'object',
      properties: {
        depth: { type: 'integer', minimum: 0 },
        parent_claim_id: {
          oneOf: [{ type: 'string', minLength: 1 }, { type: 'null' }],
        },
        order: { type: 'number' },
      },
      required: ['depth', 'parent_claim_id'],
      additionalProperties: false,
    },
    fallback_template_id: 'general',
  },
  {
    id: 'matrix',
    version: 1,
    name: '二维矩阵',
    origin: 'builtin',
    description: '依据两个共同量化维度把观点放入二维矩阵。',
    intents: ['matrix'],
    use_when: ['所有观点都有相同定义、相同量纲的两个坐标值'],
    avoid_when: ['坐标只是主观高低判断', '任一坐标轴含义不统一'],
    constraints: {
      min_claims: 2,
      required_features: [
        { key: 'x', min_coverage: 1 },
        { key: 'y', min_coverage: 1 },
      ],
    },
    params_schema: {
      type: 'object',
      properties: {
        x_axis_label: { type: 'string', minLength: 1 },
        y_axis_label: { type: 'string', minLength: 1 },
      },
      required: ['x_axis_label', 'y_axis_label'],
      additionalProperties: false,
    },
    slot_data_schema: {
      type: 'object',
      properties: {
        x: { type: 'number', minimum: 0, maximum: 1 },
        y: { type: 'number', minimum: 0, maximum: 1 },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
    fallback_template_id: 'general',
  },
  {
    id: 'process',
    version: 1,
    name: '流程布局',
    origin: 'builtin',
    description: '按操作、机制或因果步骤呈现有方向的流程。',
    intents: ['process'],
    use_when: ['观点构成明确的步骤或阶段', '改变顺序会改变流程含义'],
    avoid_when: ['只有历史时间先后而没有流程关系', '步骤缺失导致链路无法成立'],
    constraints: {
      min_claims: 2,
      required_features: [{ key: 'step', min_coverage: 1 }],
    },
    params_schema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['horizontal', 'vertical'] },
      },
      required: ['direction'],
      additionalProperties: false,
    },
    slot_data_schema: {
      type: 'object',
      properties: {
        step: { type: 'integer', minimum: 0 },
        phase_label: { type: 'string' },
      },
      required: ['step'],
      additionalProperties: false,
    },
    fallback_template_id: 'general',
  },
  {
    id: 'spatial',
    version: 1,
    name: '空间布局',
    origin: 'builtin',
    description: '按真实或约定空间中的相对位置排列观点。',
    intents: ['spatial'],
    use_when: ['位置关系本身承载含义', '每个观点都有可靠的二维位置'],
    avoid_when: ['坐标仅用于美化排版', '材料没有提供可解释的位置关系'],
    constraints: {
      min_claims: 2,
      required_features: [
        { key: 'x', min_coverage: 1 },
        { key: 'y', min_coverage: 1 },
      ],
    },
    params_schema: {
      type: 'object',
      properties: {
        coordinate_label: { type: 'string' },
      },
      additionalProperties: false,
    },
    slot_data_schema: {
      type: 'object',
      properties: {
        x: { type: 'number', minimum: 0, maximum: 1 },
        y: { type: 'number', minimum: 0, maximum: 1 },
        location_label: { type: 'string' },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
    fallback_template_id: 'general',
  },
];

const cardBlockDefinitions: Array<
  [type: CardBlockType, label: string, aiInsertable: boolean, requiresExistingAsset: boolean]
> = [
  ['paragraph', '正文', true, false],
  ['heading2', '二级标题', true, false],
  ['heading3', '三级标题', true, false],
  ['bullet_list', '无序列表', true, false],
  ['ordered_list', '有序列表', true, false],
  ['task_list', '待办清单', true, false],
  ['blockquote', '引用', true, false],
  ['table', '表格', true, false],
  ['divider', '分割线', true, false],
  ['component', '组件', true, false],
  ['image', '图片', false, true],
  ['audio', '音频', false, true],
  ['video', '视频', false, true],
];

export const BUILTIN_CARD_CONTENT_CAPABILITIES: CardContentCapabilities = {
  supported_blocks: cardBlockDefinitions.map(
    ([type, label, ai_insertable, requires_existing_asset]) => ({
      type,
      label,
      ai_insertable,
      requires_existing_asset,
    }),
  ),
  constraints: {
    heading_levels: [2, 3],
    nested_task_list: false,
    interactive_components: false,
  },
};

export interface StylePresetRow {
  id: string;
  version: number;
  name: string;
  description: string;
  tokens_json: string;
  origin: string;
}

/** canvas_style_presets 的一行 → Catalog 描述符；两侧（app / 无头）共用同一套解析。 */
export function stylePresetDescriptorFromRow(row: StylePresetRow): StylePresetDescriptor {
  let tokens: Record<string, string> = {};
  try {
    const parsed = JSON.parse(row.tokens_json) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      tokens = Object.fromEntries(
        Object.entries(parsed as Record<string, unknown>)
          .filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
      );
    }
  } catch {
    tokens = {};
  }
  return {
    id: row.id,
    version: Number(row.version),
    name: row.name,
    origin: row.origin === 'builtin' ? 'builtin' : 'user',
    description: row.description ?? '',
    tokens,
  };
}

export interface UserTemplateRow {
  id: string;
  name: string;
  version: number;
  origin: string;
}

/**
 * canvas_templates 的一行 → Catalog 描述符。
 *
 * 模板源码里只有 `name / slotModel / params / region / initialSlots` 这些**渲染**用的声明，
 * 没有一个字段说得清「什么时候该选它」——那些得求值整段代码才拿得到，而且求值本身就是
 * 在跑用户代码，无头侧不做。所以描述符一律给保守缺省：intents / use_when / avoid_when 全空、
 * 不声明任何槽位数据要求、fallback 回内置通用布局。用户模板因此只会在被明确点名时用到，
 * 不参与 AI 的自动挑选。补齐选择依据要等模板 Manifest 格式落地（V2.2 后续打磨）。
 */
export function userTemplateDescriptorFromRow(row: UserTemplateRow): TemplateDescriptor {
  const name = row.name?.trim() || row.id;
  return {
    id: row.id,
    version: Number(row.version) || 1,
    name,
    origin: row.origin === 'builtin' ? 'builtin' : 'user',
    description: name,
    intents: [],
    use_when: [],
    avoid_when: [],
    constraints: {},
    params_schema: emptyObjectSchema,
    slot_data_schema: emptyObjectSchema,
    fallback_template_id: 'general',
  };
}

function cloneCatalogData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map(key =>
    `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
}

/** 资产顺序不影响版本；任何可见描述或 Schema 变化都会得到新的正整数版本。 */
export function computePresentationCatalogVersion(
  templates: TemplateDescriptor[],
  components: ComponentDescriptor[],
  stylePresets: StylePresetDescriptor[] = [],
): number {
  const normalized = {
    templates: [...templates].sort((a, b) => `${a.id}:${a.version}`.localeCompare(`${b.id}:${b.version}`)),
    components: [...components].sort((a, b) => `${a.id}:${a.version}`.localeCompare(`${b.id}:${b.version}`)),
    style_presets: [...stylePresets].sort((a, b) => `${a.id}:${a.version}`.localeCompare(`${b.id}:${b.version}`)),
  };
  const input = canonical(normalized);
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return ((hash >>> 0) & 0x7fffffff) || 1;
}

export const PRESENTATION_CATALOG_VERSION = computePresentationCatalogVersion(
  BUILTIN_TEMPLATE_DESCRIPTORS,
  [],
);

export function buildPresentationCatalog(
  components: ComponentDescriptor[] = [],
  excludedComponents: ExcludedComponentNote[] = [],
  stylePresets: StylePresetDescriptor[] = [],
  userTemplates: TemplateDescriptor[] = [],
): PresentationCatalog {
  const templates = cloneCatalogData([...BUILTIN_TEMPLATE_DESCRIPTORS, ...userTemplates]);
  const normalizedComponents = cloneCatalogData(components);
  const normalizedStylePresets = cloneCatalogData(stylePresets);
  const cardCapabilities = cloneCatalogData(BUILTIN_CARD_CONTENT_CAPABILITIES);
  return {
    schema_version: PRESENTATION_SCHEMA_VERSION,
    catalog_version: computePresentationCatalogVersion(
      templates,
      normalizedComponents,
      normalizedStylePresets,
    ),
    templates,
    components: normalizedComponents,
    style_presets: normalizedStylePresets,
    card_capabilities: cardCapabilities,
    ...(excludedComponents.length
      ? { excluded_components: cloneCatalogData(excludedComponents) } : {}),
  };
}
