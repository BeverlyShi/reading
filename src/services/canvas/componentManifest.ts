/**
 * canvas/componentManifest.ts — 组件代码契约（画布交互重构 · 批 2）。
 *
 * 用户从 coding agent 拿到的一段代码长这样：
 *
 *   <!--@component
 *   {"name":"旅行行程","height":220,"fields":[{"key":"date","label":"日期","default":"…"}]}
 *   -->
 *   <style>…</style><div>…</div><script>var d = window.DATA || {}; …</script>
 *
 * 头部 JSON 是**说明书**（叫什么、多高、要哪些数据），之后整段是自包含的组件体。
 * 本模块只做三件纯计算：解析说明书、取字段默认值、拼沙箱文档。不碰库、不碰 DOM——
 * 组件库面板、卡片内的组件方块、以及测试，用的都是这里的同一份口径。
 *
 * 解析失败一律返回 { ok: false, error }（中文原话直接给用户看），不抛异常：
 * 「粘错了一段代码」是家常便饭，不该走异常通道。
 */
import {
  DEFAULT_PRESENTATION_COMPONENT_HEIGHT,
  normalizePresentationComponentFields,
  normalizePresentationJsonObject,
  parsePresentationComponentSource,
  type JsonObject,
  type PresentationComponentField,
  type PresentationComponentManifest,
} from '@reading/core/presentation';

/** 说明书声明的一个数据字段：插入组件时按它弹表单，值经 window.DATA 注入沙箱。 */
export type ComponentField = PresentationComponentField;
export type ComponentManifest = PresentationComponentManifest;

export type ParseComponentResult =
  | { ok: true; manifest: ComponentManifest; body: string }
  | { ok: false; error: string };

/** 说明书没声明高度时的兜底：约等于三四行内容，够看出组件长什么样。 */
export const DEFAULT_COMPONENT_HEIGHT = DEFAULT_PRESENTATION_COMPONENT_HEIGHT;

/**
 * 解析一段组件代码 → 说明书 + 组件体。
 * 容错口径与 demo 一致：能回落的（height / fields / label / default）就回落，
 * 缺了就没法用的（说明书头、name、组件体）才报错。
 */
export function parseComponent(source: string): ParseComponentResult {
  return parsePresentationComponentSource(source);
}

/** fields 不是数组 → 当没声明；单项没有 key 就整项丢掉（没有 key 就没法注入数据，留着是坑）。 */
export function normalizeFields(input: unknown): ComponentField[] {
  return normalizePresentationComponentFields(input);
}

/** 字段默认值 → 一份初始数据（插入时表单的预填值，也是库里预览用的值）。 */
export function defaultsOf(fields: ComponentField[]): Record<string, string> {
  const data: Record<string, string> = {};
  for (const f of fields) data[f.key] = f.default;
  return data;
}

/**
 * 拼沙箱文档：数据以 window.DATA 注入，组件体原样跟在后面。
 * JSON 里的 `</` 必须打断成 `<\/`——否则数据里出现 `</script>` 会把注入脚本提前闭合，
 * 后半段当场变成页面内容（不只是显示错乱，是一个注入口子）。
 */
export function buildComponentSrcdoc(body: string, data: JsonObject): string {
  const json = JSON.stringify(normalizePresentationJsonObject(data)).replace(/<\//g, '<\\/');
  return `<style>body{margin:0}</style><script>window.DATA = ${json};</script>${body}`;
}

/** 列表里的副行文案：「3 个数据字段」/「无数据字段」。 */
export function fieldsLabel(count: number): string {
  return count ? `${count} 个数据字段` : '无数据字段';
}
