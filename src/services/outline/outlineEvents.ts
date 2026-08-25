/**
 * outline/outlineEvents.ts — 「某个主题的大纲刚被改过」这一声招呼（大纲页 · 批 4）
 *
 * 大纲页读的是库，改大纲的是 MCP 那条链路（revise_outline），两边没有共享 store。V1 不做
 * 实时订阅，只在写完时广播一个窗口事件：大纲页正开着同一个主题就自己重读一遍，没开着的话
 * 这声招呼落地无声。页面另有手动刷新按钮兜底，漏掉一次不影响正确性。
 */

const EVENT = 'outline:changed';

export function emitOutlineChanged(topicId: string): void {
  window.dispatchEvent(new CustomEvent<string>(EVENT, { detail: topicId }));
}

/** 订阅，返回退订函数（给 useEffect 直接当清理用）。 */
export function onOutlineChanged(handler: (topicId: string) => void): () => void {
  const listener = (e: Event) => handler((e as CustomEvent<string>).detail);
  window.addEventListener(EVENT, listener);
  return () => window.removeEventListener(EVENT, listener);
}
