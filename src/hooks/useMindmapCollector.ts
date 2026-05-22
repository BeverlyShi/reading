/**
 * useMindmapCollector.ts — 已废弃
 *
 * 原来的翻页触发增量生成逻辑已被 useBookImportPipeline 替代。
 * 保留此文件避免残余 import 语句报错，内容为空 stub。
 */

// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function useMindmapCollector(
  _location: unknown,
  _getBook: unknown,
  _book: unknown,
): { manualSync: () => void } {
  return { manualSync: () => {} };
}
