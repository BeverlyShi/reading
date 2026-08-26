import type {
  ComponentDescriptor,
  JsonObject,
  JsonValue,
  MaterialKind,
  StandardBlockType,
} from './types.js';

export interface PresentationComponentField {
  key: string;
  label: string;
  default: string;
}

export interface PresentationComponentManifest {
  name: string;
  height: number;
  fields: PresentationComponentField[];
  description?: string;
  acceptedMaterialKinds?: MaterialKind[];
  useWhen?: string[];
  avoidWhen?: string[];
  inputSchema?: JsonObject;
  constraints?: ComponentDescriptor['constraints'];
  examples?: ComponentDescriptor['examples'];
  fallbackRenderer?: StandardBlockType;
}

export type ParsePresentationComponentResult =
  | { ok: true; manifest: PresentationComponentManifest; body: string }
  | { ok: false; error: string };

export const DEFAULT_PRESENTATION_COMPONENT_HEIGHT = 160;

const HEADER_RE = /<!--\s*@component([\s\S]*?)-->/;
const MATERIAL_KINDS: MaterialKind[] = [
  'explanation', 'quote', 'definition', 'metric', 'comparison', 'process',
  'timeline_event', 'example', 'action_items',
];
const FALLBACK_RENDERERS: StandardBlockType[] = [
  'paragraph', 'heading2', 'heading3', 'bullet_list', 'ordered_list', 'task_list',
  'blockquote', 'table', 'divider',
];

export function normalizePresentationComponentFields(input: unknown): PresentationComponentField[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const field = item as Record<string, unknown>;
    if (typeof field.key !== 'string' || !field.key) return [];
    return [{
      key: field.key,
      label: field.label == null ? field.key : String(field.label),
      default: field.default == null ? '' : String(field.default),
    }];
  });
}

export function normalizePresentationJsonObject(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const result: JsonObject = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const normalized = normalizeJsonValue(item);
    if (normalized !== undefined) result[key] = normalized;
  }
  return result;
}

function normalizeJsonValue(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    return value.flatMap(item => {
      const normalized = normalizeJsonValue(item);
      return normalized === undefined ? [] : [normalized];
    });
  }
  return typeof value === 'object' ? normalizePresentationJsonObject(value) : undefined;
}

export function parsePresentationComponentSource(source: string): ParsePresentationComponentResult {
  const text = String(source ?? '');
  const match = HEADER_RE.exec(text);
  if (!match) return { ok: false, error: '没有找到说明书头：代码开头需要 <!--@component … --> 注释块。' };

  let metadata: unknown;
  try {
    metadata = JSON.parse(match[1]);
  } catch (error) {
    return {
      ok: false,
      error: `说明书 JSON 解析失败 — ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return { ok: false, error: '说明书必须是一个 JSON 对象。' };
  }

  const raw = metadata as Record<string, unknown>;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name) return { ok: false, error: '说明书缺少 name（组件名）。' };
  const body = text.slice(match.index + match[0].length);
  if (!body.trim()) return { ok: false, error: '说明书之后没有组件本体代码。' };

  const acceptedMaterialKinds = stringList(raw.accepted_material_kinds)
    .filter((kind): kind is MaterialKind => MATERIAL_KINDS.includes(kind as MaterialKind));
  const fallback = raw.fallback_renderer;
  const fallbackRenderer = typeof fallback === 'string'
    && FALLBACK_RENDERERS.includes(fallback as StandardBlockType)
    ? fallback as StandardBlockType : undefined;
  const inputSchema = normalizePresentationJsonObject(raw.input_schema);
  const constraints = normalizeConstraints(raw.constraints);
  const examples = normalizeExamples(raw.examples);
  const description = typeof raw.description === 'string' ? raw.description.trim() : '';
  const useWhen = stringList(raw.use_when);
  const avoidWhen = stringList(raw.avoid_when);

  return {
    ok: true,
    manifest: {
      name,
      height: Number(raw.height) > 0
        ? Math.round(Number(raw.height)) : DEFAULT_PRESENTATION_COMPONENT_HEIGHT,
      fields: normalizePresentationComponentFields(raw.fields),
      ...(description ? { description } : {}),
      ...(acceptedMaterialKinds.length ? { acceptedMaterialKinds } : {}),
      ...(useWhen.length ? { useWhen } : {}),
      ...(avoidWhen.length ? { avoidWhen } : {}),
      ...(Object.keys(inputSchema).length ? { inputSchema } : {}),
      ...(Object.keys(constraints).length ? { constraints } : {}),
      ...(examples.length ? { examples } : {}),
      ...(fallbackRenderer ? { fallbackRenderer } : {}),
    },
    body,
  };
}

/** 说明书不全的组件被 Catalog 丢弃时给出的统一理由，供 AI 判断为什么用不了它。 */
export const COMPONENT_EXCLUDED_REASON = '组件说明书不完整，缺少 AI 使用所需字段，当前不可用于呈现方案';

export function componentDescriptorFromManifest(
  id: string,
  manifest: PresentationComponentManifest | null | undefined,
  origin: ComponentDescriptor['origin'] = 'user',
  version = 1,
): ComponentDescriptor | null {
  if (!manifest?.description
    || !manifest.acceptedMaterialKinds?.length
    || !manifest.useWhen?.length
    || !manifest.avoidWhen?.length
    || !manifest.inputSchema
    || manifest.inputSchema.type !== 'object'
    || !manifest.examples?.length
    || !manifest.fallbackRenderer) return null;
  return {
    id,
    version: Number(version) || 1,
    name: manifest.name,
    origin,
    description: manifest.description,
    accepted_material_kinds: manifest.acceptedMaterialKinds,
    use_when: manifest.useWhen,
    avoid_when: manifest.avoidWhen,
    input_schema: manifest.inputSchema,
    constraints: manifest.constraints ?? {},
    examples: manifest.examples,
    fallback_renderer: manifest.fallbackRenderer,
  };
}

export function componentDescriptorFromSource(
  id: string,
  source: string,
  origin: ComponentDescriptor['origin'] = 'user',
  version = 1,
): ComponentDescriptor | null {
  const parsed = parsePresentationComponentSource(source);
  return parsed.ok ? componentDescriptorFromManifest(id, parsed.manifest, origin, version) : null;
}

function normalizeConstraints(value: unknown): ComponentDescriptor['constraints'] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const raw = value as Record<string, unknown>;
  return {
    ...(finiteInteger(raw.min_items) ? { min_items: raw.min_items } : {}),
    ...(finiteInteger(raw.max_items) ? { max_items: raw.max_items } : {}),
    ...(typeof raw.requires_numeric_values === 'boolean'
      ? { requires_numeric_values: raw.requires_numeric_values } : {}),
    ...(typeof raw.requires_comparable_units === 'boolean'
      ? { requires_comparable_units: raw.requires_comparable_units } : {}),
  };
}

function normalizeExamples(value: unknown): ComponentDescriptor['examples'] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [];
    const raw = item as Record<string, unknown>;
    const description = typeof raw.description === 'string' ? raw.description.trim() : '';
    if (!description || !raw.data || typeof raw.data !== 'object' || Array.isArray(raw.data)) return [];
    return [{ description, data: normalizePresentationJsonObject(raw.data) }];
  });
}

function finiteInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(item => typeof item === 'string' && item.trim() ? [item.trim()] : []);
}
