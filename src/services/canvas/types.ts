/**
 * canvas/types.ts — 画布范围（scope）的类型与键（从 canvasService.ts 拆出）
 * 纯类型 + 常量，无运行时依赖，供 canvas/* 子模块与所有消费方引用。
 */
/** 落库边界只认 JSON（原在 @reading/core/presentation，那份随大纲呈现一起退役） */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

/**
 * 画布范围（BEV-157 / A-3）：一面画布锚定在「一本书」或「一个项目」。
 * book 镜头 = 单书画布；project 镜头 = 主题画布。
 */
export type ScopeKind = 'book' | 'project';
export interface CanvasScope { kind: ScopeKind; id: string }
/** scope 的稳定字符串键（并发守卫 / Map 键用），如 'book:xxx' / 'project:yyy' */
export const scopeKey = (s: CanvasScope): string => `${s.kind}:${s.id}`;

/**
 * 画布持久化边界只接受 JSON。旧数据或外部输入里的函数、undefined 等值会被丢弃，
 * 不让一个脏字段连带整个槽位 / 组件无法渲染。
 */
export function normalizeJsonObject(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const out: JsonObject = {};
  Object.entries(value as Record<string, unknown>).forEach(([key, item]) => {
    const normalized = normalizeJsonValue(item);
    if (normalized !== undefined) out[key] = normalized;
  });
  return out;
}

function normalizeJsonValue(value: unknown): JsonValue | undefined {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    return value.flatMap((item): JsonValue[] => {
      const normalized = normalizeJsonValue(item);
      return normalized === undefined ? [] : [normalized];
    });
  }
  if (typeof value === 'object') return normalizeJsonObject(value);
  return undefined;
}
