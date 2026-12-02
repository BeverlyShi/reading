/**
 * 主题文件树的开合：每个主题各记各的（2026-11-04 起），默认展开，只有用户在这个主题里主动收起过才记成收起。
 * 本机记一份「收起过的主题」列表（rel），再展开就从列表里去掉。老版本所有主题共用的 `wiki.topicTreeShown` 不再读。
 * 主题改名后 rel 变了，按新主题算（回到默认展开）。
 */
const TREE_COLLAPSED_KEY = 'wiki.topicTreeCollapsed';
function readCollapsedTrees(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(TREE_COLLAPSED_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((rel): rel is string => typeof rel === 'string') : [];
  } catch { return []; }
}
export function readTreeOpen(rel: string): boolean {
  return !readCollapsedTrees().includes(rel);
}
export function writeTreeOpen(rel: string, open: boolean) {
  const rest = readCollapsedTrees().filter(item => item !== rel);
  try { localStorage.setItem(TREE_COLLAPSED_KEY, JSON.stringify(open ? rest : [...rest, rel])); } catch { /* 存不下就只在这次会话里生效 */ }
}

/**
 * 文件树宽度（2026-12-02 起树右边那条缝能拖，见 usePanelResize）：所有主题共用一个宽度，记在本机。
 * 264 = 托盘 248 + 左右各 8；拖动范围 220–400，再窄吸附成收起（宽 0）。
 */
export const TREE_DEFAULT_WIDTH = 264;
export const TREE_MIN_WIDTH = 220;
export const TREE_MAX_WIDTH = 400;
const TREE_WIDTH_KEY = 'wiki.topicTreeWidth';
export function readTreeWidth(): number {
  try {
    const value = Number(localStorage.getItem(TREE_WIDTH_KEY));
    return value > 0 ? Math.round(Math.min(Math.max(value, TREE_MIN_WIDTH), TREE_MAX_WIDTH)) : TREE_DEFAULT_WIDTH;
  } catch { return TREE_DEFAULT_WIDTH; }
}
export function writeTreeWidth(width: number) {
  try { localStorage.setItem(TREE_WIDTH_KEY, String(width)); } catch { /* 存不下就只记这一程 */ }
}
