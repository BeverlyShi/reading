/**
 * research/tools/canonicalUrl.ts — 网页 URL 归一化（BEV-373）
 *
 * read_page 判重（duplicate_url）与 actionId 派生的唯一依据：同一页面无论以何种大小写
 * host、URL fragment、常见跟踪参数（utm_ 前缀、fbclid、gclid 等）或末尾斜杠出现，都必须归一到
 * 同一字符串——否则模型换一种写法就能绕过判重，白白消耗读页预算重复抓同一页。
 *
 * 纯函数，确定性：同输入恒同输出。输入不是合法 URL（构造失败）时退化为 trim 后原样返回，
 * 不抛错——调用方（research/tools/readPage.ts 的 not_readable 门禁）在更上游已经校验过
 * candidate 是否可读，这里只管归一，不做校验。
 */

const TRACKING_PARAM_PREFIXES = ['utm_'];
const TRACKING_PARAMS = new Set(['fbclid', 'gclid', 'msclkid', 'mc_cid', 'mc_eid', 'igshid']);

function isTrackingParam(key: string): boolean {
  const lower = key.toLowerCase();
  return TRACKING_PARAMS.has(lower) || TRACKING_PARAM_PREFIXES.some(prefix => lower.startsWith(prefix));
}

export function canonicalizeUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return trimmed;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return trimmed;
  }

  parsed.hash = '';
  parsed.hostname = parsed.hostname.toLowerCase();

  const keptParams: Array<[string, string]> = [];
  for (const [key, value] of parsed.searchParams.entries()) {
    if (isTrackingParam(key)) continue;
    keptParams.push([key, value]);
  }
  // 剩余 query 排序后重写：同一组参数换个顺序不该被当成不同页面
  keptParams.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  parsed.search = '';
  for (const [key, value] of keptParams) parsed.searchParams.append(key, value);

  let pathname = parsed.pathname;
  if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);
  parsed.pathname = pathname;

  return parsed.toString();
}
