/**
 * wikiBlockStyles — 容器块的样式（wiki 编辑器 · 批 2a）
 *
 * 阅读态（WikiMarkdown）与编辑态（wikiEditorExtensions 的 NodeView）共用同一份，
 * 两边各留一份迟早会漂。结构由 remarkWikiBlocks / wikiContainer 节点产出，这里只管画。
 */

/** card / note / excerpt 三种块各自的外观 */
export const BLOCK_CLASS: Record<string, string> = {
  card: 'rounded-xl border border-border bg-card px-3.5 py-3 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
  note: 'my-3 rounded-r-lg border-l-2 border-primary/60 bg-muted/40 px-3.5 py-2.5 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
  excerpt: 'my-3 border-l-2 border-border pl-3.5 font-serif italic text-foreground/75 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0',
};

/** grid 列数 → 列类。窄屏（<640px）一律退化单列，720px 正文里两三列并排已经很挤 */
export const GRID_COLS: Record<string, string> = {
  '1': 'grid-cols-1',
  '2': 'grid-cols-1 sm:grid-cols-2',
  '3': 'grid-cols-1 sm:grid-cols-3',
  '4': 'grid-cols-1 sm:grid-cols-4',
};

/** grid 外层类：列数取不到或超范围时退回 2 列（与 remarkWikiBlocks 的 clamp 同口径） */
export function gridClass(cols: string | null | undefined): string {
  return `my-3 grid gap-3 ${GRID_COLS[cols ?? '2'] ?? GRID_COLS['2']}`;
}
