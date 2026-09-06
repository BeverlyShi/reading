/**
 * search/tokens.ts — 检索链路的文本截断工具。
 *
 * 原在内置 agent 的 token 估算底座里。agent 退役后只有这一个函数
 * 还有生产消费方（摘录预算、contextNote 截断），故单独落在检索侧。
 */

/**
 * 按 Unicode 码点截断，绝不切开 UTF-16 代理对。
 *
 * 为什么需要它：`text.slice(0, n)` 按 UTF-16 码元切，落点正好在代理对中间时会留下一个孤立的
 * 高位代理（U+D800~U+DBFF）。这种半个字符会被 JSON 序列化成 \uD83D 之类的孤儿转义、被下游
 * 渲染成替换符，更糟的是按归一化子串比对引文时，截断出的引文与原文对不上。凡是
 * 「截断后还要拿去比对/展示」的文本，都必须走这里而不是裸 slice。
 *
 * max<=0 返回空串；max 大于文本码点数时原样返回。
 */
export function sliceByCodePoints(text: string, max: number): string {
  if (max <= 0) return '';
  let index = 0;
  let count = 0;
  while (index < text.length && count < max) {
    const code = text.codePointAt(index)!;
    index += code > 0xffff ? 2 : 1;
    count += 1;
  }
  return text.slice(0, index);
}
