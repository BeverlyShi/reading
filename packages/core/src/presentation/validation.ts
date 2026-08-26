import { PRESENT_OUTLINE_REQUEST_SCHEMA } from './schemas.js';
import type {
  ClaimPresentationPlan,
  ComponentDescriptor,
  JsonObject,
  JsonSchema,
  PresentOutlineRequest,
  PresentationPlan,
  StylePresetDescriptor,
  TemplateDescriptor,
} from './types.js';

export interface PresentationValidationIssue {
  path: string;
  code: string;
  message: string;
}

export interface PresentationValidationResult<T> {
  valid: boolean;
  value?: T;
  issues: PresentationValidationIssue[];
}

type SchemaNode = {
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  oneOf?: SchemaNode[];
  properties?: Record<string, SchemaNode>;
  required?: string[];
  additionalProperties?: boolean;
  items?: SchemaNode;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  minItems?: number;
  maxItems?: number;
  'x-json-value'?: boolean;
};

function issue(path: string, code: string, message: string): PresentationValidationIssue {
  return { path, code, message };
}

function valueType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number' && Number.isInteger(value)) return 'integer';
  return typeof value;
}

function matchesType(value: unknown, expected: string): boolean {
  if (expected === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (expected === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (expected === 'object') return typeof value === 'object' && value !== null && !Array.isArray(value);
  if (expected === 'array') return Array.isArray(value);
  if (expected === 'null') return value === null;
  return typeof value === expected;
}

function isJsonValue(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value === 'string' || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (typeof value !== 'object') return false;
  return Object.values(value as Record<string, unknown>).every(isJsonValue);
}

function equalJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function matchesDiscriminator(value: unknown, schema: SchemaNode): boolean {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  for (const key of ['type', 'resolution']) {
    const discriminator = schema.properties?.[key];
    if (!discriminator || !Object.prototype.hasOwnProperty.call(record, key)) continue;
    if (discriminator.const !== undefined) return equalJson(record[key], discriminator.const);
    if (discriminator.enum) {
      return discriminator.enum.some(candidate => equalJson(record[key], candidate));
    }
  }
  return false;
}

function validateNode(value: unknown, schema: SchemaNode, path: string): PresentationValidationIssue[] {
  if (schema.oneOf) {
    const alternatives = schema.oneOf.map(option => validateNode(value, option, path));
    const matches = alternatives.filter(candidate => candidate.length === 0);
    if (matches.length === 1) return [];

    const discriminatedIndex = schema.oneOf.findIndex(option => matchesDiscriminator(value, option));
    const closest = discriminatedIndex >= 0
      ? alternatives[discriminatedIndex]
      : alternatives.reduce<PresentationValidationIssue[] | undefined>(
          (best, candidate) => (!best || candidate.length < best.length ? candidate : best),
          undefined,
        );
    return [
      issue(path, 'one_of', '必须且只能匹配一种允许的结构'),
      ...(closest ?? []),
    ];
  }

  if (schema.const !== undefined && !equalJson(value, schema.const)) {
    return [issue(path, 'const', `必须等于 ${JSON.stringify(schema.const)}`)];
  }

  if (schema.enum && !schema.enum.some(candidate => equalJson(value, candidate))) {
    return [issue(path, 'enum', `必须是 ${schema.enum.map(String).join('、')} 之一`)];
  }

  if (schema.type) {
    const expected = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!expected.some(type => matchesType(value, type))) {
      return [issue(path, 'type', `必须是 ${expected.join(' 或 ')}，实际是 ${valueType(value)}`)];
    }
  }

  if (schema['x-json-value'] && !isJsonValue(value)) {
    return [issue(path, 'json_value', '必须是可序列化的 JSON 值')];
  }

  const issues: PresentationValidationIssue[] = [];

  if (typeof value === 'string' && schema.minLength !== undefined && value.length < schema.minLength) {
    issues.push(issue(path, 'min_length', `长度不能小于 ${schema.minLength}`));
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      issues.push(issue(path, 'minimum', `不能小于 ${schema.minimum}`));
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      issues.push(issue(path, 'maximum', `不能大于 ${schema.maximum}`));
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      issues.push(issue(path, 'min_items', `至少需要 ${schema.minItems} 项`));
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      issues.push(issue(path, 'max_items', `最多允许 ${schema.maxItems} 项`));
    }
    if (schema.items) {
      value.forEach((item, index) => {
        issues.push(...validateNode(item, schema.items as SchemaNode, `${path}[${index}]`));
      });
    }
  }

  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!Object.prototype.hasOwnProperty.call(record, key)) {
        issues.push(issue(`${path}.${key}`, 'required', '缺少必填字段'));
      }
    }

    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      if (Object.prototype.hasOwnProperty.call(record, key)) {
        issues.push(...validateNode(record[key], child, `${path}.${key}`));
      }
    }

    if (schema.additionalProperties === false) {
      const known = new Set(Object.keys(schema.properties ?? {}));
      for (const key of Object.keys(record)) {
        if (!known.has(key)) {
          issues.push(issue(`${path}.${key}`, 'additional_property', '不允许此字段'));
        }
      }
    }
  }

  return issues;
}

export function validatePresentationStructure(
  value: unknown,
  schema: JsonSchema,
): PresentationValidationIssue[] {
  return validateNode(value, schema as SchemaNode, '$');
}

function hasFeature(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value as Record<string, unknown>).length > 0;
  return true;
}

export function validateTemplateConstraints(
  template: TemplateDescriptor,
  claims: ClaimPresentationPlan[],
  path = '$.claims',
): PresentationValidationIssue[] {
  const problems: PresentationValidationIssue[] = [];
  if (template.constraints.min_claims !== undefined
    && claims.length < template.constraints.min_claims) {
    problems.push(issue(
      path, 'template_min_claims',
      `模板 ${template.id} 至少需要 ${template.constraints.min_claims} 个观点`,
    ));
  }
  if (template.constraints.max_claims !== undefined
    && claims.length > template.constraints.max_claims) {
    problems.push(issue(
      path, 'template_max_claims',
      `模板 ${template.id} 最多允许 ${template.constraints.max_claims} 个观点`,
    ));
  }
  for (const feature of template.constraints.required_features ?? []) {
    const matched = claims.filter(claim => hasFeature(claim.slot_data[feature.key])).length;
    const coverage = claims.length ? matched / claims.length : 0;
    if (coverage < feature.min_coverage) {
      problems.push(issue(
        path,
        'template_feature_coverage',
        `模板 ${template.id} 要求 ${feature.key} 覆盖率至少为 ${feature.min_coverage}，当前为 ${coverage}`,
      ));
    }
  }
  return problems;
}

/**
 * 方案里引用的样式预设必须在 Catalog 里精确到版本地存在。
 * 缺省（字段不出现）与显式 null 都不算引用，直接放行——那是「不表态」和「清除」。
 */
export function validateStylePresetRefs(
  plan: PresentationPlan,
  stylePresets: StylePresetDescriptor[],
  path = '$.plan',
): PresentationValidationIssue[] {
  const known = new Set(stylePresets.map(preset => `${preset.id}:${preset.version}`));
  const problems: PresentationValidationIssue[] = [];
  const check = (ref: PresentationPlan['canvas_style'], refPath: string) => {
    if (!ref) return;
    if (!known.has(`${ref.id}:${ref.version}`)) {
      problems.push(issue(
        refPath, 'unknown_style_preset',
        `样式预设不存在或版本不匹配：${ref.id}`,
      ));
    }
  };
  check(plan.canvas_style, `${path}.canvas_style`);
  plan.issues.forEach((issuePlan, index) => {
    check(issuePlan.style, `${path}.issues[${index}].style`);
  });
  return problems;
}

function componentCollection(data: JsonObject): { items: unknown[]; pathPart: string } | null {
  if (Object.prototype.hasOwnProperty.call(data, 'items')) {
    return Array.isArray(data.items) ? { items: data.items, pathPart: 'items' } : null;
  }
  const arrays = Object.entries(data).filter(([, value]) => Array.isArray(value));
  return arrays.length === 1
    ? { items: arrays[0][1] as unknown[], pathPart: arrays[0][0] } : null;
}

function containsFiniteNumber(value: unknown): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.some(containsFiniteNumber);
  if (typeof value === 'object' && value !== null) {
    return Object.values(value as Record<string, unknown>).some(containsFiniteNumber);
  }
  return false;
}

function collectUnits(value: unknown, units: Set<string>): void {
  if (Array.isArray(value)) {
    value.forEach(item => collectUnits(item, units));
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'unit' && typeof child === 'string' && child.trim()) units.add(child.trim());
    collectUnits(child, units);
  }
}

export function validateComponentConstraints(
  component: ComponentDescriptor,
  data: JsonObject,
  path = '$.data',
): PresentationValidationIssue[] {
  const problems: PresentationValidationIssue[] = [];
  const { min_items: minItems, max_items: maxItems } = component.constraints;
  if (minItems !== undefined || maxItems !== undefined) {
    const collection = componentCollection(data);
    if (!collection) {
      problems.push(issue(
        path,
        'component_items_undetermined',
        `组件 ${component.id} 声明了数量约束，但无法从 data.items 或唯一顶层数组确定集合`,
      ));
    } else {
      const collectionPath = `${path}.${collection.pathPart}`;
      if (minItems !== undefined && collection.items.length < minItems) {
        problems.push(issue(
          collectionPath, 'component_min_items',
          `组件 ${component.id} 至少需要 ${minItems} 项`,
        ));
      }
      if (maxItems !== undefined && collection.items.length > maxItems) {
        problems.push(issue(
          collectionPath, 'component_max_items',
          `组件 ${component.id} 最多允许 ${maxItems} 项`,
        ));
      }
    }
  }
  if (component.constraints.requires_numeric_values && !containsFiniteNumber(data)) {
    problems.push(issue(
      path, 'component_numeric_values',
      `组件 ${component.id} 至少需要一个有限数值`,
    ));
  }
  if (component.constraints.requires_comparable_units) {
    const units = new Set<string>();
    collectUnits(data, units);
    if (units.size === 0) {
      problems.push(issue(
        path, 'component_units_missing',
        `组件 ${component.id} 至少需要一个非空 unit`,
      ));
    } else if (units.size > 1) {
      problems.push(issue(
        path, 'component_units_mismatch',
        `组件 ${component.id} 的 unit 必须一致，当前包含 ${[...units].join('、')}`,
      ));
    }
  }
  return problems;
}

function validateTableWidths(request: unknown): PresentationValidationIssue[] {
  if (typeof request !== 'object' || request === null) return [];
  const plan = (request as Record<string, unknown>).plan;
  if (typeof plan !== 'object' || plan === null) return [];
  const issues = (plan as Record<string, unknown>).issues;
  if (!Array.isArray(issues)) return [];

  const problems: PresentationValidationIssue[] = [];
  issues.forEach((issuePlan, issueIndex) => {
    const claims = (issuePlan as Record<string, unknown>)?.claims;
    if (!Array.isArray(claims)) return;
    claims.forEach((claim, claimIndex) => {
      const blocks = (claim as Record<string, unknown>)?.blocks;
      if (!Array.isArray(blocks)) return;
      blocks.forEach((block, blockIndex) => {
        if (typeof block !== 'object' || block === null) return;
        const record = block as Record<string, unknown>;
        if (record.type !== 'table' || !Array.isArray(record.columns) || !Array.isArray(record.rows)) return;
        const columns = record.columns;
        record.rows.forEach((row, rowIndex) => {
          const cells = (row as Record<string, unknown>)?.cells;
          if (Array.isArray(cells) && cells.length !== columns.length) {
            problems.push(
              issue(
                `$.plan.issues[${issueIndex}].claims[${claimIndex}].blocks[${blockIndex}].rows[${rowIndex}].cells`,
                'table_width',
                `单元格数量必须等于列数 ${columns.length}`,
              ),
            );
          }
        });
      });
    });
  });
  return problems;
}

export function validatePresentOutlineRequest(
  value: unknown,
): PresentationValidationResult<PresentOutlineRequest> {
  const issues = validatePresentationStructure(value, PRESENT_OUTLINE_REQUEST_SCHEMA);
  if (issues.length === 0) {
    const request = value as PresentOutlineRequest;
    if (request.topic_id !== request.plan.topic_id) {
      issues.push(issue('$.plan.topic_id', 'topic_mismatch', '必须与 $.topic_id 一致'));
    }
    issues.push(...validateTableWidths(value));
  }

  return issues.length === 0
    ? { valid: true, value: value as PresentOutlineRequest, issues: [] }
    : { valid: false, issues };
}
