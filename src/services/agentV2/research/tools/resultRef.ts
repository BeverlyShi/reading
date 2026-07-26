/**
 * research/tools/resultRef.ts — 检索结果标识（BEV-363）
 *
 * 刻意不用 protocol/refs.ts 的 `<kind>:<id>` 命名：那套 ref 指的是「应用里的资源」
 * （书、章节、消息），而这里指的是「本次检索取回的某一条结果」。两者混用会让
 * targetRefs 与 resultRef 在校验时相互串味，故用 res: 前缀独立命名——parseRef 也
 * 认不出它，正好互不干扰。
 *
 * 必须可复算：重启续跑时同一条命中要得到同一个 resultRef，证据才不会重复登记。
 */

export function bookResultRef(bookId: string, chunkId: string): string {
  return `res:book:${bookId}:${chunkId}`;
}

export function webResultRef(url: string): string {
  return `res:web:${url}`;
}
