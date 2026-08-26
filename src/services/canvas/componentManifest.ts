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
import { canvasTokenDecls } from './tokenSafety';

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
 * 组件沙箱的内容安全策略：组件自带的内联 script / style 照跑，但**一根网线都不给**——
 * 远程 script、img、fetch、WebSocket 全部被拦。`sandbox="allow-scripts"` 管不了网络，
 * 这条 CSP 才是禁网那一道。图片 / 字体只放 data: URI（自包含组件本来就该内嵌）。
 *
 * meta 形式的 CSP 只在 <head> 里生效，所以 srcdoc 必须是完整文档，不能再是裸片段。
 */
const COMPONENT_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:";

/**
 * 拼沙箱文档：数据以 window.DATA 注入，组件体原样跟在后面。
 * JSON 里的 `</` 必须打断成 `<\/`——否则数据里出现 `</script>` 会把注入脚本提前闭合，
 * 后半段当场变成页面内容（不只是显示错乱，是一个注入口子）。
 *
 * tokens 是宿主此刻的 --canvas-* 取值：组件文档继承不到应用的 :root，不送进来它就只能写死
 * 颜色字号（画布资产 V2.1 · 批 1）。值过 sanitizeCanvasTokens 那道闸门——它落在 `<style>`
 * 里，一个 `</style>` 就能从变量值里闭合出标签来。一条都没留下就不写这个 style 标签。
 */
export function buildComponentSrcdoc(body: string, data: JsonObject, tokens: Record<string, string> = {}): string {
  const json = JSON.stringify(normalizePresentationJsonObject(data)).replace(/<\//g, '<\\/');
  const vars = canvasTokenDecls(tokens);
  return `<!doctype html><html><head>`
    + `<meta http-equiv="Content-Security-Policy" content="${COMPONENT_CSP}">`
    + (vars ? `<style>:root{${vars}}</style>` : '')
    + `<style>body{margin:0}</style>`
    + `<script>window.DATA = ${json};</script>`
    + `</head><body>${body}</body></html>`;
}

/**
 * 动态 `import("https://…")` 与 `importScripts` 是删全局变量删不掉的网络通道，只能在
 * 代码进门时按源码拦。判据故意做成粗的子串匹配：字符串字面量里恰好写了这两个词也一律拒，
 * 宁可误伤——组件 / 模板是自包含代码，本来就不该出现这两个词。
 */
export function hasDynamicImport(code: string): boolean {
  return code.includes('importScripts') || code.includes('import(');
}

/** 远程引用的匹配：`https://x`、`http://x`、以及协议相对的 `//x`（前面不是 `:` 或 `/`）。 */
const REMOTE_REF = /(?:https?:)?\/\/[a-zA-Z0-9.-]+(?::\d+)?[^\s"'`)<>]*/g;

/**
 * 找出组件体里的远程资源引用（禁网后这些东西加载不出来，得在库里给用户一句提示）。
 * 返回去重后的原文 URL 列表；纯文本里的 `//` 注释、`data:` 与相对路径都不算。
 */
export function findRemoteRefs(body: string): string[] {
  const found = new Set<string>();
  for (const match of body.matchAll(REMOTE_REF)) {
    const url = match[0];
    // 协议相对形式要求前一个字符不是 `:`（那是 https:// 已经匹配过的那一段）也不是 `/`（注释）
    const prev = body[(match.index ?? 0) - 1];
    if (!url.startsWith('http') && (prev === ':' || prev === '/')) continue;
    // `//domain` 至少得像个域名（有点），否则是行注释或路径
    if (!url.startsWith('http') && !/^\/\/[a-zA-Z0-9-]+\.[a-zA-Z]/.test(url)) continue;
    found.add(url);
  }
  return [...found];
}

/** 列表里的副行文案：「3 个数据字段」/「无数据字段」。 */
export function fieldsLabel(count: number): string {
  return count ? `${count} 个数据字段` : '无数据字段';
}
