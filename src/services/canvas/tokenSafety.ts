/**
 * canvas/tokenSafety.ts — 注进沙箱 iframe 的 CSS 变量值的统一闸门（画布资产 V2.1 · 批 1）
 *
 * token 的值最后落在沙箱文档的 `<style>:root{…}</style>` 里，一个 `</style>` 或一个 `;`
 * 就能从变量值里逃出去改写整份样式表，所以进门先过白名单：名字必须是 `--foo` 的形状，
 * 值只准出现颜色 / 数字 / 单位 / 函数 / 字体族这些写法。`url(` 再单独拦一道——远程资源是
 * 禁网 CSP 之外的另一条腿，别让它从变量值里溜进来。
 *
 * 名字只校验形状、不校验是否在 CANVAS_TOKEN_NAMES 里：值安全才是这里要守的线，名字用不用
 * 得上由消费方的 CSS 说了算（样式预设本来也只会写白名单里的那几个名字）。
 *
 * 皮肤文档（templateEngine.buildSkinDoc）与组件文档（componentManifest.buildComponentSrcdoc）
 * 共用这一份口径：改规则只改这里。
 */

/**
 * 模板皮肤 / 组件能用的 token 白名单——皮肤里只准用这些名字（见 templateSamples 的写法）。
 * 前半是配色，后半是画布资产 V2.1 加的设计 token（字体 / 字号 / 密度 / 圆角 / 阴影 / 边框宽），
 * 默认值即卡片与区域当前的渲染口径，样式预设只覆盖这些变量的值，不改结构。
 *
 * 名单住在这里而不是画布组件里：样式预设的解析（services/presentation/styleResolver）也要用它，
 * 而 services 不该反过来依赖 components。
 */
export const CANVAS_TOKEN_NAMES = [
  '--canvas-bg', '--canvas-bd', '--canvas-dot', '--canvas-node', '--canvas-node-bd',
  '--canvas-title', '--canvas-sum', '--canvas-edge', '--canvas-handle',
  '--canvas-accent', '--canvas-accent-title', '--canvas-accent-tint', '--canvas-accent-soft',
  '--canvas-body', '--canvas-chip-bg', '--canvas-chip-tx', '--canvas-rule', '--canvas-th',
  '--canvas-font-body', '--canvas-font-title',
  '--canvas-fs-title', '--canvas-fs-sum', '--canvas-fs-body', '--canvas-fs-chip',
  '--canvas-lh-body', '--canvas-fw-title',
  '--canvas-pad-card', '--canvas-pad-block', '--canvas-gap',
  '--canvas-radius-card', '--canvas-radius-chip',
  '--canvas-shadow-card', '--canvas-bw',
] as const;

const TOKEN_NAME_SET: ReadonlySet<string> = new Set(CANVAS_TOKEN_NAMES);

/** 变量名：只认 `--` 开头的 CSS 自定义属性。 */
const TOKEN_NAME = /^--[a-zA-Z0-9-]+$/;

/**
 * 值白名单：颜色 / 数字 / 百分号 / 函数（阴影里的 rgba）/ 字体族（引号与逗号）够用，
 * 够不着 `<` `>` `;` `{` `}` `@` `\` 这些能闭合标签或另起一条声明的字符。
 */
const SAFE_TOKEN_VALUE = /^[#a-zA-Z0-9(),.%'"/\s-]+$/;

/** 单个值能不能进沙箱：非字符串、空串、带 `url(` 的一律不能。 */
export function isSafeCanvasTokenValue(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.toLowerCase().includes('url(')) return false;
  return SAFE_TOKEN_VALUE.test(trimmed);
}

/** 过一遍闸门：名字不合形状、值不安全的整条丢掉，留下的值 trim 过。 */
export function sanitizeCanvasTokens(tokens: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(tokens ?? {})) {
    if (!TOKEN_NAME.test(name) || !isSafeCanvasTokenValue(value)) continue;
    out[name] = value.trim();
  }
  return out;
}

/**
 * 比 sanitize 更严的一道：样式预设是 AI 写的，名字也得落在白名单里——
 * 预设只准覆盖画布已经定义好的那几个变量，不准往文档里塞新变量。
 */
export function pickCanvasTokens(tokens: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(sanitizeCanvasTokens(tokens))) {
    if (TOKEN_NAME_SET.has(name)) out[name] = value;
  }
  return out;
}

/** 拼成 `:root{}` 里的那串声明；一条都没留下就是空串（调用方据此决定要不要写 style）。 */
export function canvasTokenDecls(tokens: Record<string, string>): string {
  return Object.entries(sanitizeCanvasTokens(tokens))
    .map(([name, value]) => `${name}:${value};`)
    .join('');
}
