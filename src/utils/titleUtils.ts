/** 标题净化工具（BEV-300 problem 4、BEV-303）——防止正文污染 title。 */

export const MAX_TITLE_LEN = 120;

/**
 * 标题净化：取首行、去空白、超长截断，空则回落默认。
 * 防止正文污染 title（长导入时整篇正文被塞进 title）。
 */
export function clampTitle(raw: string | null | undefined): string {
  const firstLine = (raw ?? '').split('\n')[0].trim();
  const clamped = firstLine.length > MAX_TITLE_LEN
    ? firstLine.slice(0, MAX_TITLE_LEN).trim() + '…'
    : firstLine;
  return clamped || '未知书名'; // i18n-exception: 落库的书名兜底值，不随界面语言变
}
